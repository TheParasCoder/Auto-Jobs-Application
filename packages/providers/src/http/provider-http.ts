// The one HTTP client adapters use. It sits on the platform's hardened fetch (fixed host allowlist,
// timeout, size cap) and adds what a polite API consumer needs: a rate limit, bounded concurrency,
// conditional requests and bounded retries. It never throws for anything a request can do: every
// result is a typed outcome.
import { isSafeFetchError, safeFetch, systemClock } from '@jaa/platform';
import type { Clock, SafeFetchErrorCode, SafeFetchMethod } from '@jaa/platform';

import { backoffDelayMs, parseRetryAfter } from './backoff';
import type { BackoffPolicy } from './backoff';
import { Semaphore } from './semaphore';
import { timerSleep } from './sleep';
import type { Sleep } from './sleep';
import { TokenBucket } from './token-bucket';
import type { RateLimit } from './token-bucket';

export interface ProviderHttpOptions {
  /** Exact `host` or `host:port` entries. Nothing in a request or a response can widen this list. */
  allowHosts: readonly string[];
  /** Development and tests only: lets a loopback fixture server be reached over http. */
  allowLoopbackHttp: boolean;
  /**
   * Staging fixtures only: exact origins inside the deployment's own private network, such as
   * `http://fixtures:8790`, handed to the hardened fetch unchanged. It honours an entry only for a
   * private host name that is also in `allowHosts`. Leave it out (or empty) for a real provider.
   */
  trustedInternalOrigins?: readonly string[];
  /** Total time for one attempt, including the body. */
  timeoutMs: number;
  /** Cap on the decoded response body. */
  maxBytes: number;
  rateLimit: RateLimit;
  maxConcurrent: number;
  /** Extra attempts after the first for GET / HEAD on 429, 5xx and connection failures. */
  retries: number;
  /** Time source of the rate limiter and of `Retry-After` dates. Default: the system clock. */
  clock?: Clock;
  /**
   * How a pause is waited. Default: a real timer (`timerSleep`), whatever `clock` is, so that the
   * rate limit and the retry pauses can never be switched off by accident. Tests pass their own.
   */
  sleep?: Sleep;
  /** Jitter source in [0, 1). Default `Math.random`. */
  random?: () => number;
  backoff?: Partial<BackoffPolicy>;
  userAgent?: string;
}

export interface ProviderHttpRequest {
  url: string;
  method?: SafeFetchMethod;
  /** Only the platform's request-header allowlist is accepted. */
  headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array;
  /** Validator of the copy the caller already holds; sent as `If-None-Match`. */
  etag?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
  /**
   * Overrides the client's `retries`. Methods other than GET and HEAD are never retried unless this
   * is set: a write that may have arrived must not be sent twice by the transport.
   */
  retries?: number;
  signal?: AbortSignal;
}

export type ProviderHttpJson = { ok: true; value: unknown } | { ok: false };

interface ResponsePart {
  status: number;
  /** Lower-case names. */
  headers: Readonly<Record<string, string>>;
  bytes: Uint8Array;
  /** Media type without parameters, lower case; null when the header is missing. */
  contentType: string | null;
  /** Requests sent, including the retries. */
  attempts: number;
  text(): string;
  /** Never throws. Validate `value` with Zod. */
  json(): ProviderHttpJson;
}

export const PROVIDER_HTTP_FAILURE_CODES = [
  'timeout',
  'aborted',
  'too_large',
  'redirect',
  'blocked',
  'network',
  'invalid_request',
  'invalid_response',
] as const;
export type ProviderHttpFailureCode = (typeof PROVIDER_HTTP_FAILURE_CODES)[number];

export type ProviderHttpOutcome =
  /** A 2xx answer. */
  | ({ kind: 'ok'; etag: string | null } & ResponsePart)
  /** 304 to a request that carried `etag`. */
  | { kind: 'not_modified'; etag: string | null; attempts: number }
  /** Any other status, after the retries were used up. */
  | ({ kind: 'http_error'; retryAfterSeconds: number | null } & ResponsePart)
  | {
      kind: 'failed';
      code: ProviderHttpFailureCode;
      /**
       * false = certainly nothing left this process (no connection was ever established for any
       * attempt); true = the request may have reached the server.
       */
      sent: boolean;
      /** A code-like reason; never the URL. */
      detail: string;
      attempts: number;
    };

export interface ProviderHttp {
  request(request: ProviderHttpRequest): Promise<ProviderHttpOutcome>;
  /** GET with the client defaults. */
  get(
    url: string,
    options?: Omit<ProviderHttpRequest, 'url' | 'method' | 'body'>,
  ): Promise<ProviderHttpOutcome>;
}

export const PROVIDER_HTTP_DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 500, maxMs: 8_000 };
export const MAX_PROVIDER_HTTP_RETRIES = 6;
/** The longest total time the hardened fetch accepts for one attempt. */
export const PROVIDER_HTTP_MAX_TIMEOUT_MS = 120_000;

const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
const MAX_ETAG_LENGTH = 256;
// entity-tag = [ "W/" ] DQUOTE *etagc DQUOTE (RFC 9110 section 8.8.3)
const ETAG_PATTERN = /^(?:W\/)?"[!#-~]*"$/;

// `sent` here is only the fallback for an error that does not say whether a connection existed
// (`requestWritten`); it errs on the side of "may have been sent".
const FAILURES: Record<SafeFetchErrorCode, { code: ProviderHttpFailureCode; sent: boolean }> = {
  invalid_url: { code: 'blocked', sent: false },
  scheme_not_allowed: { code: 'blocked', sent: false },
  credentials_in_url: { code: 'blocked', sent: false },
  ip_literal_not_allowed: { code: 'blocked', sent: false },
  private_host_not_allowed: { code: 'blocked', sent: false },
  host_not_allowed: { code: 'blocked', sent: false },
  private_address_not_allowed: { code: 'blocked', sent: false },
  method_not_allowed: { code: 'invalid_request', sent: false },
  header_not_allowed: { code: 'invalid_request', sent: false },
  invalid_options: { code: 'invalid_request', sent: false },
  too_many_redirects: { code: 'redirect', sent: true },
  invalid_redirect: { code: 'redirect', sent: true },
  timeout: { code: 'timeout', sent: true },
  aborted: { code: 'aborted', sent: true },
  response_too_large: { code: 'too_large', sent: true },
  unsupported_encoding: { code: 'invalid_response', sent: true },
  network_error: { code: 'network', sent: true },
  invalid_json: { code: 'invalid_response', sent: true },
};

const ERRNO_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

/** The system error name behind a connection failure, for the detail text only. It decides nothing. */
function errnoOf(error: unknown): string | null {
  const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
  return typeof cause?.code === 'string' && ERRNO_PATTERN.test(cause.code) ? cause.code : null;
}

/** A usable entity tag, or null. Anything else is dropped instead of being sent or stored. */
export function normalizeEtag(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const etag = value.trim();
  return etag.length <= MAX_ETAG_LENGTH && ETAG_PATTERN.test(etag) ? etag : null;
}

function responsePart(
  status: number,
  headers: Readonly<Record<string, string>>,
  bytes: Uint8Array,
  attempts: number,
): ResponsePart {
  const text = (): string => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  const mediaType = headers['content-type']?.split(';')[0]?.trim().toLowerCase();
  return {
    status,
    headers,
    bytes,
    contentType: mediaType === undefined || mediaType === '' ? null : mediaType,
    attempts,
    text,
    json(): ProviderHttpJson {
      try {
        return { ok: true, value: JSON.parse(text()) as unknown };
      } catch {
        return { ok: false };
      }
    },
  };
}

function intInRange(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/**
 * Builds a client for one provider. Throws RangeError for unusable options (a programming error);
 * `request` itself never rejects.
 */
export function createProviderHttp(options: ProviderHttpOptions): ProviderHttp {
  const clock = options.clock ?? systemClock;
  // Never derived from the clock: a clock that is not the system clock object must not make the
  // pauses virtual. Whoever wants virtual pauses (a test) says so with `sleep`.
  const sleep = options.sleep ?? timerSleep;
  const random = options.random ?? Math.random;
  const backoff: BackoffPolicy = { ...PROVIDER_HTTP_DEFAULT_BACKOFF, ...options.backoff };
  if (!(backoff.baseMs >= 0) || !(backoff.maxMs >= backoff.baseMs) || !Number.isFinite(backoff.maxMs)) {
    throw new RangeError('backoff needs 0 <= baseMs <= maxMs');
  }
  const defaultRetries = intInRange(options.retries, 0, MAX_PROVIDER_HTTP_RETRIES, 'retries');
  // The limits of the hardened fetch: a value outside them would fail every single request.
  intInRange(options.timeoutMs, 1, PROVIDER_HTTP_MAX_TIMEOUT_MS, 'timeoutMs');
  intInRange(options.maxBytes, 1, 64 * 1_048_576, 'maxBytes');
  const allowHosts = [...options.allowHosts];
  if (allowHosts.length === 0) throw new RangeError('allowHosts must not be empty');
  const trustedInternalOrigins = [...(options.trustedInternalOrigins ?? [])];
  const bucket = new TokenBucket({ ...options.rateLimit }, clock, sleep);
  const slots = new Semaphore(options.maxConcurrent);

  async function request(input: ProviderHttpRequest): Promise<ProviderHttpOutcome> {
    const method = input.method ?? 'GET';
    const idempotent = method === 'GET' || method === 'HEAD';
    const retries = Math.min(
      Math.max(0, Math.trunc(input.retries ?? (idempotent ? defaultRetries : 0))),
      MAX_PROVIDER_HTTP_RETRIES,
    );
    const etag = normalizeEtag(input.etag);
    const headers: Record<string, string> = { ...input.headers };
    if (options.userAgent !== undefined && headers['user-agent'] === undefined) {
      headers['user-agent'] = options.userAgent;
    }
    if (etag !== null) headers['if-none-match'] = etag;
    const { signal } = input;
    let attempts = 0;
    // True once any attempt of this call had a connection: from then on the request may have arrived.
    let written = false;
    const aborted = (): ProviderHttpOutcome => ({
      kind: 'failed',
      code: 'aborted',
      // Aborted while waiting for a slot, a token or a retry pause: the pending attempt was never sent.
      sent: written,
      detail: 'aborted',
      attempts,
    });

    if (!(await slots.acquire(signal))) return aborted();
    try {
      for (let retryIndex = 0; ; retryIndex += 1) {
        // Every attempt, retries included, spends a token: a failing provider is never hit faster.
        if (!(await bucket.take(signal))) return aborted();
        attempts += 1;
        let pauseMs: number;
        try {
          const response = await safeFetch(input.url, {
            allowedHosts: allowHosts,
            allowLoopbackHttp: options.allowLoopbackHttp,
            ...(trustedInternalOrigins.length > 0 ? { trustedInternalOrigins } : {}),
            method,
            headers,
            ...(input.body !== undefined ? { body: input.body } : {}),
            timeoutMs: input.timeoutMs ?? options.timeoutMs,
            maxResponseBytes: input.maxBytes ?? options.maxBytes,
            // A redirect could leave the allowlisted API path; it is reported, never followed.
            maxRedirects: 0,
            ...(signal !== undefined ? { signal } : {}),
          });
          written = true;
          const { status } = response;
          if (status === 304 && etag !== null) {
            return { kind: 'not_modified', etag: normalizeEtag(response.headers['etag']) ?? etag, attempts };
          }
          const part = responsePart(status, response.headers, response.bytes, attempts);
          if (status >= 200 && status < 300) {
            return { kind: 'ok', etag: normalizeEtag(response.headers['etag']), ...part };
          }
          const retryAfterSeconds = parseRetryAfter(response.headers['retry-after'], clock.now());
          const giveUp: ProviderHttpOutcome = { kind: 'http_error', retryAfterSeconds, ...part };
          if (!RETRYABLE_STATUSES.has(status) || retryIndex >= retries) return giveUp;
          pauseMs = backoffDelayMs(retryIndex, backoff, random);
          if (retryAfterSeconds !== null) {
            // The server named a time. Waiting less would be rude; waiting longer than our bound is
            // the scheduler's job, so the caller gets the outcome with `retryAfterSeconds`.
            if (retryAfterSeconds * 1000 > backoff.maxMs) return giveUp;
            pauseMs = Math.max(pauseMs, retryAfterSeconds * 1000);
          }
        } catch (error) {
          if (!isSafeFetchError(error)) {
            return { kind: 'failed', code: 'network', sent: true, detail: 'unexpected_error', attempts };
          }
          const mapped = FAILURES[error.code];
          // What the transport observed, not what an error name suggests: `requestWritten` is false
          // only when no connection was established (refused URL, DNS failure, refused connection,
          // unfinished TLS handshake, a timeout or an abort before the connection). An error that
          // does not carry the fact falls back to the cautious table above.
          if (error.requestWritten ?? mapped.sent) written = true;
          const errno = error.code === 'network_error' ? errnoOf(error) : null;
          const failure: ProviderHttpOutcome = {
            kind: 'failed',
            code: mapped.code,
            sent: written,
            detail: errno === null ? error.code : `${error.code}:${errno}`,
            attempts,
          };
          if (mapped.code !== 'network' || retryIndex >= retries) return failure;
          pauseMs = backoffDelayMs(retryIndex, backoff, random);
        }
        await sleep(pauseMs, signal);
        if (signal?.aborted === true) return aborted();
      }
    } finally {
      slots.release();
    }
  }

  return {
    request,
    get: (url, getOptions) => request({ ...getOptions, url, method: 'GET' }),
  };
}
