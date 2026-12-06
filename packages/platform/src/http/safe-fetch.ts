// The only way server code makes outbound HTTP requests. Callers pass a fixed host allowlist; nothing
// in a request (a posting, a CV, a provider response, a redirect) can widen it.
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction, Socket } from 'node:net';
import { PassThrough, pipeline } from 'node:stream';
import type { Duplex } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import {
  isLoopbackAddress,
  isLoopbackHostName,
  isPrivateHostName,
  isPrivateNetworkAddress,
  isRestrictedPortalHost,
  normaliseHostName,
} from './hosts';

export const SAFE_FETCH_ERROR_CODES = [
  'invalid_url',
  'scheme_not_allowed',
  'credentials_in_url',
  'ip_literal_not_allowed',
  'private_host_not_allowed',
  'host_not_allowed',
  'private_address_not_allowed',
  'method_not_allowed',
  'header_not_allowed',
  'invalid_options',
  'too_many_redirects',
  'invalid_redirect',
  'timeout',
  'aborted',
  'response_too_large',
  'unsupported_encoding',
  'network_error',
  'invalid_json',
] as const;
export type SafeFetchErrorCode = (typeof SAFE_FETCH_ERROR_CODES)[number];

/** Finer detail for a code that covers more than one rule. */
export type SafeFetchErrorReason = 'restricted_host';

/** Messages never contain the URL: it may carry a query string. Log `code` and the host you asked for. */
export class SafeFetchError extends Error {
  readonly code: SafeFetchErrorCode;
  /**
   * `restricted_host` on a `host_not_allowed` error: the host is one of the link-only portals that no
   * allowlist can open (00-overview section 4 rule 6).
   */
  readonly reason?: SafeFetchErrorReason;
  /**
   * Set on every error `safeFetch` rejects with. `false`: no connection was established, so no byte
   * of the request (or of an earlier redirect hop) left this process. `true`: a connection was
   * established and the request may have arrived. Undefined on errors raised elsewhere (`json()`,
   * `assertSafeUrl`).
   */
  requestWritten?: boolean;

  constructor(
    code: SafeFetchErrorCode,
    message: string,
    options?: { cause?: unknown; reason?: SafeFetchErrorReason },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SafeFetchError';
    this.code = code;
    if (options?.reason !== undefined) this.reason = options.reason;
  }
}

export function isSafeFetchError(value: unknown): value is SafeFetchError {
  return value instanceof SafeFetchError;
}

export const SAFE_FETCH_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type SafeFetchMethod = (typeof SAFE_FETCH_METHODS)[number];

/** Request headers a caller may set. Cookie, Host, Content-Length and hop-by-hop headers are never accepted. */
export const SAFE_FETCH_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'idempotency-key',
  'if-modified-since',
  'if-none-match',
  'user-agent',
  'x-api-key',
] as const;

/** Never carried to another origin by a redirect. */
const ORIGIN_BOUND_HEADERS: ReadonlySet<string> = new Set(['authorization', 'x-api-key', 'idempotency-key']);

export const SAFE_FETCH_DEFAULTS = {
  timeoutMs: 10_000,
  maxResponseBytes: 1_048_576,
  maxRedirects: 3,
  userAgent: 'JobApplicationAssistant/1.0',
} as const;

export interface SafeFetchOptions {
  /**
   * Exact host names the request and every redirect hop may reach: `boards-api.example.com` (default
   * port of the scheme only) or `host:port`. No wildcards. A loopback entry without a port matches any port.
   */
  allowedHosts: readonly string[];
  method?: SafeFetchMethod;
  headers?: Readonly<Record<string, string>>;
  body?: string | Uint8Array;
  /** Total time for the whole exchange including redirects and the body. Default 10 s. */
  timeoutMs?: number;
  /** Cap on the decoded response body, enforced while streaming. Default 1 MiB. */
  maxResponseBytes?: number;
  /** Redirect hops to follow (0 = any redirect is an error). Default 3. */
  maxRedirects?: number;
  /**
   * Development and tests only: permits `http:` and address literals for loopback hosts
   * (`localhost`, 127.0.0.0/8, `::1`). The host must still be in `allowedHosts`.
   */
  allowLoopbackHttp?: boolean;
  /**
   * Staging only: exact origins of services inside the deployment's own private network, such as
   * `http://fixtures:8790` (also accepted: `host:port`, which covers both schemes). For a URL whose
   * origin is listed AND whose host is a private name (single label, or a suffix such as `.internal`),
   * plain http is permitted and the name may resolve to a private network address (10/8, 172.16/12,
   * 192.168/16, loopback, fc00::/7). Nothing else changes: the host must still be in `allowedHosts`,
   * address literals and public names over http stay refused, and every redirect hop is matched
   * against this list by its own origin, so the allowance cannot spread.
   * Pass `config.fixtures.trustedInternalOrigins`; it is empty in production.
   */
  trustedInternalOrigins?: readonly string[];
  /** Same meaning as `trustedInternalOrigins`; both lists are combined. */
  trustedFixtureOrigins?: readonly string[];
  signal?: AbortSignal;
}

export interface SafeFetchResponse {
  readonly status: number;
  /** Lower-case names; repeated headers joined with ", "; Set-Cookie is dropped. */
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Uint8Array;
  /** Number of redirects that were followed. */
  readonly redirects: number;
  readonly ok: boolean;
  text(): string;
  /** Parses the body as JSON; throws SafeFetchError `invalid_json`. Validate the result with Zod. */
  json(): unknown;
}

interface Policy {
  hosts: readonly AllowedHost[];
  allowLoopbackHttp: boolean;
  trusted: readonly TrustedOrigin[];
}

interface AllowedHost {
  host: string;
  port: string | null;
}

interface TrustedOrigin {
  /** null = either scheme (a `host:port` entry). */
  protocol: 'http:' | 'https:' | null;
  host: string;
  /** null = the default port of the request's scheme. */
  port: string | null;
}

// IPv4 ranges a public API can never legitimately resolve to.
const FORBIDDEN_V4 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) {
  FORBIDDEN_V4.addSubnet(network, prefix, 'ipv4');
}

// IPv6 is an allowlist: only global unicast (2000::/3) is public, minus the blocks inside it that
// are protocol assignments (Teredo, ORCHID, ...), documentation space or 6to4 (which embeds an IPv4
// address, so it could name a private one). Everything else - loopback, IPv4-compatible, NAT64,
// site-local, unique-local, link-local, discard-only, multicast - is outside 2000::/3.
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');
const RESERVED_V6 = new BlockList();
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const) {
  RESERVED_V6.addSubnet(network, prefix, 'ipv6');
}
const V4_MAPPED = new BlockList();
V4_MAPPED.addSubnet('::ffff:0:0', 96, 'ipv6');

function isForbiddenAddress(address: string): boolean {
  try {
    const version = isIP(address);
    if (version === 4) return FORBIDDEN_V4.check(address, 'ipv4');
    if (version !== 6) return true;
    // An IPv4-mapped address (::ffff:a.b.c.d) is judged by the IPv4 address it carries.
    if (V4_MAPPED.check(address, 'ipv6')) return FORBIDDEN_V4.check(address, 'ipv6');
    return !GLOBAL_V6.check(address, 'ipv6') || RESERVED_V6.check(address, 'ipv6');
  } catch {
    return true;
  }
}

/** true for a globally routable IPv4/IPv6 address; false for private, loopback, link-local and reserved ranges. */
export function isPublicAddress(address: string): boolean {
  return !isForbiddenAddress(address);
}

function parseAllowedHosts(entries: readonly string[]): AllowedHost[] {
  return entries.map((entry) => {
    const text = entry.trim().toLowerCase();
    let url: URL | null = null;
    if (text !== '' && !/[/@?#*\s\\]/.test(text)) {
      try {
        url = new URL(`http://${text}`);
      } catch {
        url = null;
      }
    }
    if (!url || url.hostname === '') {
      throw new SafeFetchError('invalid_options', 'allowedHosts entries must be "host" or "host:port".');
    }
    // The URL parser drops an explicit ":80" for http, so read the port from the entry text.
    const port = /:(\d{1,5})$/.exec(text.replace(/^\[[^\]]*\]/, ''))?.[1] ?? null;
    return { host: normaliseHostName(url.hostname), port };
  });
}

function defaultPort(protocol: string): string {
  return protocol === 'https:' ? '443' : '80';
}

function parseTrustedOrigins(entries: readonly string[]): TrustedOrigin[] {
  const invalid = (): SafeFetchError =>
    new SafeFetchError(
      'invalid_options',
      'trustedInternalOrigins entries must be an origin such as "http://host:port", or "host:port".',
    );
  return entries.map((entry) => {
    const text = entry.trim().toLowerCase();
    if (!text.includes('://')) {
      let host: AllowedHost | undefined;
      try {
        host = parseAllowedHosts([text])[0];
      } catch {
        throw invalid();
      }
      if (!host) throw invalid();
      return { protocol: null, host: host.host, port: host.port };
    }
    let url: URL | null = null;
    if (!/[@?#*\s\\]/.test(text)) {
      try {
        url = new URL(text);
      } catch {
        url = null;
      }
    }
    if (
      !url ||
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.hostname === '' ||
      url.pathname !== '/' ||
      text.endsWith('/')
    ) {
      throw invalid();
    }
    return { protocol: url.protocol, host: normaliseHostName(url.hostname), port: effectivePort(url) };
  });
}

function buildPolicy(
  options: Pick<
    SafeFetchOptions,
    'allowedHosts' | 'allowLoopbackHttp' | 'trustedInternalOrigins' | 'trustedFixtureOrigins'
  >,
): Policy {
  return {
    hosts: parseAllowedHosts(options.allowedHosts),
    allowLoopbackHttp: options.allowLoopbackHttp === true,
    trusted: parseTrustedOrigins([
      ...(options.trustedInternalOrigins ?? []),
      ...(options.trustedFixtureOrigins ?? []),
    ]),
  };
}

/** The URL's origin is a trusted internal origin and its host is a private name (never an address literal). */
function isTrustedInternal(url: URL, host: string, policy: Policy): boolean {
  if (isIP(host) !== 0 || !isPrivateHostName(host)) return false;
  const port = effectivePort(url);
  return policy.trusted.some(
    (entry) =>
      entry.host === host &&
      (entry.protocol === null || entry.protocol === url.protocol) &&
      (entry.port ?? defaultPort(url.protocol)) === port,
  );
}

function effectivePort(url: URL): string {
  return url.port !== '' ? url.port : defaultPort(url.protocol);
}

/**
 * Applies every URL rule and returns the parsed URL. Exported so callers can pre-check a configured
 * endpoint at start-up with exactly the rules a request will meet.
 */
export function assertSafeUrl(
  input: string | URL,
  options: Pick<
    SafeFetchOptions,
    'allowedHosts' | 'allowLoopbackHttp' | 'trustedInternalOrigins' | 'trustedFixtureOrigins'
  >,
): URL {
  return checkUrl(input, buildPolicy(options));
}

function checkUrl(input: string | URL, policy: Policy): URL {
  let url: URL;
  if (typeof input === 'string') {
    // The URL parser silently strips tabs and newlines and turns "\" into "/": refuse instead of guessing.
    // eslint-disable-next-line no-control-regex
    if (input.length > 4096 || /[\u0000- \u007f\\]/.test(input)) {
      throw new SafeFetchError('invalid_url', 'The URL is not valid.');
    }
    try {
      url = new URL(input);
    } catch (cause) {
      throw new SafeFetchError('invalid_url', 'The URL is not valid.', { cause });
    }
  } else {
    url = new URL(input.href);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new SafeFetchError('scheme_not_allowed', 'Only https URLs can be requested.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new SafeFetchError('credentials_in_url', 'URLs with embedded credentials are refused.');
  }
  const host = normaliseHostName(url.hostname);
  // An empty label ("host..", "a..b") has no legitimate use and would be classified as another name.
  if (host === '' || url.hostname.includes('..')) {
    throw new SafeFetchError('invalid_url', 'The URL is not valid.');
  }
  // Before the allowlist, so no caller's list (or a configured fixture address) can open these.
  if (isRestrictedPortalHost(host)) {
    throw new SafeFetchError('host_not_allowed', 'This host may never be requested.', {
      reason: 'restricted_host',
    });
  }
  const loopbackAllowed = policy.allowLoopbackHttp && isLoopbackHostName(host);
  const internalAllowed = isTrustedInternal(url, host, policy);
  if (url.protocol === 'http:' && !loopbackAllowed && !internalAllowed) {
    throw new SafeFetchError('scheme_not_allowed', 'Only https URLs can be requested.');
  }
  // The URL parser has already normalised decimal, octal and hexadecimal IPv4 spellings to dotted form.
  if (isIP(host) !== 0) {
    if (!loopbackAllowed) {
      throw new SafeFetchError('ip_literal_not_allowed', 'Address literals cannot be requested.');
    }
  } else if (isPrivateHostName(host) && !loopbackAllowed && !internalAllowed) {
    throw new SafeFetchError('private_host_not_allowed', 'Private host names cannot be requested.');
  }
  const port = effectivePort(url);
  const allowed = policy.hosts.some((entry) => {
    if (entry.host !== host) return false;
    if (entry.port !== null) return entry.port === port;
    return loopbackAllowed || url.port === '';
  });
  if (!allowed) throw new SafeFetchError('host_not_allowed', 'The host is not in the allowlist.');
  return url;
}

/**
 * DNS resolution that refuses private and reserved addresses, so an allowlisted name cannot be
 * pointed at an internal service. The socket connects to the address checked here.
 * Exported for tests only (the resolver is injectable); not part of the package API.
 */
export function guardedLookup(
  policy: { allowLoopbackHttp: boolean; allowInternal?: boolean },
  state: { blocked: boolean },
  resolve: typeof dnsLookup = dnsLookup,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
      if (error) return callback(error, []);
      const permitted = (address: string): boolean =>
        !isForbiddenAddress(address) ||
        (policy.allowLoopbackHttp && isLoopbackAddress(address)) ||
        (policy.allowInternal === true && isPrivateNetworkAddress(address));
      const first = addresses[0];
      if (!first || !addresses.every((entry) => permitted(entry.address))) {
        state.blocked = true;
        const refusal: NodeJS.ErrnoException = new Error('address refused');
        refusal.code = 'EJAAPRIVATE';
        return callback(refusal, []);
      }
      if (options.all === true) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  };
}

function normaliseHeaders(headers: Readonly<Record<string, string>> | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const [rawName, value] of Object.entries(headers ?? {})) {
    const name = rawName.toLowerCase();
    if (!(SAFE_FETCH_REQUEST_HEADERS as readonly string[]).includes(name)) {
      throw new SafeFetchError('header_not_allowed', 'A request header is not in the allowlist.');
    }
    // eslint-disable-next-line no-control-regex
    if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new SafeFetchError('header_not_allowed', 'A request header value is not valid.');
    }
    out.set(name, value);
  }
  return out;
}

function intOption(value: number | undefined, fallback: number, min: number, max: number, name: string) {
  const picked = value ?? fallback;
  if (!Number.isInteger(picked) || picked < min || picked > max) {
    throw new SafeFetchError('invalid_options', `${name} must be an integer from ${min} to ${max}.`);
  }
  return picked;
}

function abortError(signal: AbortSignal): SafeFetchError {
  return signal.reason instanceof SafeFetchError
    ? signal.reason
    : new SafeFetchError('aborted', 'The request was aborted.');
}

/** What is known about the exchange so far; read when an error is reported. */
interface Progress {
  /** A connection was established for this call (any hop), so request bytes may have left. */
  written: boolean;
}

function sendOnce(
  url: URL,
  method: SafeFetchMethod,
  headers: ReadonlyMap<string, string>,
  body: Buffer | undefined,
  policy: Policy,
  signal: AbortSignal,
  progress: Progress,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const state = { blocked: false };
    const outgoing: Record<string, string | number> = Object.fromEntries(headers);
    outgoing['accept-encoding'] = 'gzip, br';
    if (body !== undefined) outgoing['content-length'] = body.length;
    const secure = url.protocol === 'https:';
    const send = secure ? httpsRequest : httpRequest;
    // agent: false = one connection per request: no pooled socket outlives the call, and no cookie
    // jar or cache exists at this level at all.
    const request = send(url, {
      method,
      headers: outgoing,
      agent: false,
      signal,
      lookup: guardedLookup(
        {
          allowLoopbackHttp: policy.allowLoopbackHttp,
          allowInternal: isTrustedInternal(url, normaliseHostName(url.hostname), policy),
        },
        state,
      ),
    });
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const fail = (error: SafeFetchError): void => {
      settle(() => {
        request.destroy();
        reject(error);
      });
    };
    // Rejecting here, instead of waiting for Node to report the abort as an 'error', matters when
    // the request is already closed (see 'upgrade' and 'close' below): then no 'error' ever comes.
    function onAbort(): void {
      fail(abortError(signal));
    }
    signal.addEventListener('abort', onAbort, { once: true });
    request.once('socket', (socket: Socket) => {
      // Until the connection (and for https the TLS handshake) is complete nothing of the request
      // can have been written. When in doubt the answer is "written".
      if (!socket.connecting && !secure) progress.written = true;
      socket.once(secure ? 'secureConnect' : 'connect', () => {
        progress.written = true;
      });
    });
    request.once('response', (response) => {
      settle(() => resolve(response));
    });
    // A "101 Switching Protocols" answer never becomes a 'response'. Without this listener Node
    // destroys the socket and emits only 'close', which used to leave the promise pending forever.
    request.once('upgrade', (_response, socket) => {
      socket.destroy();
      fail(new SafeFetchError('network_error', 'The server tried to switch protocols.'));
    });
    request.on('error', (cause) => {
      if (state.blocked) {
        fail(new SafeFetchError('private_address_not_allowed', 'The host resolves to a private address.'));
      } else if (signal.aborted) {
        fail(abortError(signal));
      } else {
        fail(new SafeFetchError('network_error', 'The request failed.', { cause }));
      }
    });
    // Last resort: whatever ended the request, the caller gets an answer. A no-op once settled.
    request.once('close', () => {
      fail(new SafeFetchError('network_error', 'The connection closed without a response.'));
    });
    request.end(body);
  });
}

function decoderFor(response: IncomingMessage, hasBody: boolean): Duplex {
  const header = response.headers['content-encoding'];
  const encoding = (Array.isArray(header) ? header.join(',') : (header ?? '')).trim().toLowerCase();
  if (!hasBody || encoding === '' || encoding === 'identity') return new PassThrough();
  if (encoding === 'gzip' || encoding === 'x-gzip') return createGunzip();
  if (encoding === 'deflate') return createInflate();
  if (encoding === 'br') return createBrotliDecompress();
  throw new SafeFetchError('unsupported_encoding', 'The response uses an unsupported content encoding.');
}

function readBody(
  response: IncomingMessage,
  hasBody: boolean,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new SafeFetchError('response_too_large', 'The response is larger than allowed.');
    const declared = Number(response.headers['content-length']);
    let decoder: Duplex;
    try {
      // A declared length is only a hint (it counts encoded bytes); the streaming count below is the rule.
      if (hasBody && Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
      decoder = decoderFor(response, hasBody);
    } catch (error) {
      response.destroy();
      reject(error instanceof Error ? error : new Error('response rejected'));
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let failure: SafeFetchError | null = null;
    decoder.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        failure ??= tooLarge();
        // Stop reading from the network immediately; do not wait for the rest of the body.
        response.destroy();
        decoder.destroy();
        return;
      }
      chunks.push(chunk);
    });
    pipeline(response, decoder, (cause) => {
      if (failure) reject(failure);
      else if (signal.aborted) reject(abortError(signal));
      else if (cause)
        reject(new SafeFetchError('network_error', 'The response could not be read.', { cause }));
      else resolve(Buffer.concat(chunks));
    });
  });
}

function responseHeaders(response: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(response.headers)) {
    if (value === undefined || name === 'set-cookie') continue;
    out[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/**
 * Hardened outbound request: https only, fixed host allowlist re-checked on every redirect hop,
 * private addresses refused at DNS resolution, total timeout, streamed size cap, no cookies.
 * Resolves for every HTTP status (check `status` / `ok`); rejects with SafeFetchError otherwise.
 */
export async function safeFetch(input: string | URL, options: SafeFetchOptions): Promise<SafeFetchResponse> {
  const progress: Progress = { written: false };
  try {
    return await exchange(input, options, progress);
  } catch (error) {
    if (error instanceof SafeFetchError && error.requestWritten === undefined) {
      error.requestWritten = progress.written;
    }
    throw error;
  }
}

async function exchange(
  input: string | URL,
  options: SafeFetchOptions,
  progress: Progress,
): Promise<SafeFetchResponse> {
  const policy = buildPolicy(options);
  let method: SafeFetchMethod = options.method ?? 'GET';
  if (!(SAFE_FETCH_METHODS as readonly string[]).includes(method)) {
    throw new SafeFetchError('method_not_allowed', 'The HTTP method is not allowed.');
  }
  const headers = normaliseHeaders(options.headers);
  if (!headers.has('user-agent')) headers.set('user-agent', SAFE_FETCH_DEFAULTS.userAgent);
  let body = options.body === undefined ? undefined : Buffer.from(options.body);
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new SafeFetchError('invalid_options', 'GET and HEAD requests cannot carry a body.');
  }
  const timeoutMs = intOption(options.timeoutMs, SAFE_FETCH_DEFAULTS.timeoutMs, 1, 120_000, 'timeoutMs');
  const maxBytes = intOption(
    options.maxResponseBytes,
    SAFE_FETCH_DEFAULTS.maxResponseBytes,
    1,
    64 * 1_048_576,
    'maxResponseBytes',
  );
  const maxRedirects = intOption(
    options.maxRedirects,
    SAFE_FETCH_DEFAULTS.maxRedirects,
    0,
    10,
    'maxRedirects',
  );
  let url = checkUrl(input, policy);

  const controller = new AbortController();
  const onOuterAbort = (): void =>
    controller.abort(new SafeFetchError('aborted', 'The request was aborted.'));
  if (options.signal?.aborted) onOuterAbort();
  options.signal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => {
    controller.abort(new SafeFetchError('timeout', 'The request timed out.'));
  }, timeoutMs);

  try {
    for (let redirects = 0; ; redirects += 1) {
      if (controller.signal.aborted) throw abortError(controller.signal);
      const response = await sendOnce(url, method, headers, body, policy, controller.signal, progress);
      const status = response.statusCode ?? 0;
      const location = response.headers.location;
      if (REDIRECT_STATUSES.has(status) && location !== undefined) {
        response.destroy();
        if (redirects >= maxRedirects) {
          throw new SafeFetchError('too_many_redirects', 'The request was redirected too many times.');
        }
        let target: URL;
        try {
          target = new URL(location, url);
        } catch (cause) {
          throw new SafeFetchError('invalid_redirect', 'The redirect target is not a valid URL.', { cause });
        }
        // The same allowlist and URL rules apply to every hop.
        const next = checkUrl(target, policy);
        if (url.protocol === 'https:' && next.protocol !== 'https:') {
          throw new SafeFetchError('invalid_redirect', 'A redirect may not downgrade from https.');
        }
        if (status === 303 ? method !== 'HEAD' : (status === 301 || status === 302) && method === 'POST') {
          method = 'GET';
          body = undefined;
          headers.delete('content-type');
        }
        if (next.origin !== url.origin) {
          // A write that is still a write after the redirect (307, 308, or a PUT/PATCH/DELETE on
          // 301/302) would hand its body and its Idempotency-Key to another origin.
          if (method !== 'GET' && method !== 'HEAD') {
            throw new SafeFetchError('invalid_redirect', 'A write may not be redirected to another origin.');
          }
          for (const name of ORIGIN_BOUND_HEADERS) headers.delete(name);
        }
        url = next;
        continue;
      }
      const hasBody = method !== 'HEAD' && status !== 204 && status !== 304;
      const bytes = await readBody(response, hasBody, maxBytes, controller.signal);
      return buildResponse(status, responseHeaders(response), bytes, redirects);
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onOuterAbort);
  }
}

function buildResponse(
  status: number,
  headers: Record<string, string>,
  bytes: Buffer,
  redirects: number,
): SafeFetchResponse {
  const text = (): string => bytes.toString('utf8');
  return {
    status,
    headers,
    bytes,
    redirects,
    ok: status >= 200 && status < 300,
    text,
    json(): unknown {
      try {
        return JSON.parse(text()) as unknown;
      } catch (cause) {
        throw new SafeFetchError('invalid_json', 'The response is not valid JSON.', { cause });
      }
    },
  };
}
