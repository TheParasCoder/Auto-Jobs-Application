// What the three read-only feed adapters share: one HTTP client per provider, the mapping from
// transport outcomes to `DiscoverResult`, and per-item validation that keeps the rest of a board
// when one posting is malformed.
import { MAX_ID_LENGTH } from '@jaa/contracts';
import type { Posting } from '@jaa/contracts';
import type { Clock } from '@jaa/platform';
import * as z from 'zod';

import { createEndpointClients } from '../http/endpoint-clients';
import { createProviderHttp } from '../http/provider-http';
import type { ProviderHttp, ProviderHttpOutcome } from '../http/provider-http';
import type { BackoffPolicy } from '../http/backoff';
import type { Sleep } from '../http/sleep';
import type { RateLimit } from '../http/token-bucket';
import type {
  BoardRef,
  DiscoverErrorCode,
  DiscoverResult,
  ProviderAdapter,
  ProviderContext,
  ProviderEnvironment,
} from '../types';
import { isValidBoardToken, resolveFeedEndpoint } from './board';
import type { FeedEndpoint } from './board';
import type { FeedProviderId } from './route';

export interface FeedHttpTuning {
  timeoutMs: number;
  maxBytes: number;
  rateLimit: RateLimit;
  maxConcurrent: number;
  retries: number;
  backoff: BackoffPolicy;
}

/**
 * None of the three providers documents a limit for listing requests, so these are deliberately
 * gentle: one request at a time per provider, 2 per second after a burst of 4, 20 s per request,
 * 16 MiB per response (a 3 MB Ashby board was measured), two retries with pauses of at most 8 s.
 */
export const FEED_HTTP_DEFAULTS: FeedHttpTuning = {
  timeoutMs: 20_000,
  maxBytes: 16 * 1_048_576,
  rateLimit: { perSecond: 2, burst: 4 },
  maxConcurrent: 1,
  retries: 2,
  backoff: { baseMs: 500, maxMs: 8_000 },
};

/**
 * Changes whenever the mapping from a provider item to a `Posting` changes (any of the four
 * adapters). A stored ETag makes the provider answer 304, which keeps the postings of the mapping
 * that stored it: whoever stores the ETag should store this number beside it and send the ETag only
 * while the two still agree.
 */
export const FEED_MAPPING_VERSION = 2;

export interface FeedAdapterOptions {
  http?: Partial<FeedHttpTuning>;
  /**
   * Time source of the rate limiter and of `Retry-After` dates. Default: the system clock. The
   * clock of a call (`ctx.clock`) is read for durations and time limits only and never decides
   * whether or how long the adapter waits.
   */
  clock?: Clock;
  /** How a pause is waited. Default: a real timer, whatever the clocks are. Tests pass their own. */
  sleep?: Sleep;
  /** Jitter source in [0, 1). */
  random?: () => number;
  userAgent?: string;
  /**
   * In the `test` environment an adapter without a fixture address refuses to discover (`blocked` /
   * `real_network_disabled_in_test`) instead of calling the real provider. Set this for a test that
   * is meant to reach the real hosts. It has no effect in any other environment.
   */
  allowLiveHostsInTest?: boolean;
}

export type DiscoverError = Extract<DiscoverResult, { status: 'error' }>;

export function discoverError(
  code: DiscoverErrorCode,
  detail: string,
  retryAfterSeconds: number | null = null,
): DiscoverError {
  return { status: 'error', code, retryAfterSeconds, detail };
}

/** The `DiscoverResult` for a request that did not produce a usable 200. Details are codes, never URLs or bodies. */
export function discoverErrorFromOutcome(
  outcome: Exclude<ProviderHttpOutcome, { kind: 'ok' } | { kind: 'not_modified' }>,
): DiscoverError {
  if (outcome.kind === 'http_error') {
    const { status, retryAfterSeconds } = outcome;
    const detail = `http_${status}`;
    if (status === 404 || status === 410) return discoverError('not_found', detail);
    if (status === 429) return discoverError('rate_limited', detail, retryAfterSeconds);
    // The provider refuses us (or answered with a redirect we will not follow): an operator must look.
    if (status === 401 || status === 403 || (status >= 300 && status < 400 && status !== 304)) {
      return discoverError('blocked', detail);
    }
    if (status === 304) return discoverError('invalid_response', 'unexpected_304');
    return discoverError('upstream_error', detail, retryAfterSeconds);
  }
  switch (outcome.code) {
    case 'timeout':
      return discoverError('timeout', 'timeout');
    case 'aborted':
      return discoverError('timeout', 'aborted');
    case 'too_large':
      return discoverError('invalid_response', 'response_too_large');
    case 'invalid_response':
      return discoverError('invalid_response', outcome.detail);
    case 'redirect':
      return discoverError('blocked', 'redirect_refused');
    case 'blocked':
      return discoverError('blocked', outcome.detail);
    case 'network':
    case 'invalid_request':
      return discoverError('upstream_error', outcome.detail);
  }
}

/** The JSON document of a 200 answer, or the error to return. Error bodies are never parsed (Ashby's are plain text). */
export function readJsonListing(
  outcome: Extract<ProviderHttpOutcome, { kind: 'ok' }>,
): { ok: true; value: unknown } | { ok: false; error: DiscoverError } {
  if (outcome.status !== 200) {
    return { ok: false, error: discoverError('invalid_response', `http_${outcome.status}`) };
  }
  const type = outcome.contentType;
  if (type === null || !(type === 'application/json' || type.endsWith('+json'))) {
    return { ok: false, error: discoverError('invalid_response', 'not_json') };
  }
  const parsed = outcome.json();
  if (!parsed.ok) return { ok: false, error: discoverError('invalid_response', 'invalid_json') };
  return parsed;
}

export interface Collected {
  postings: Posting[];
  /** Items that failed validation or could not be represented safely. */
  skipped: number;
  /** The ids of skipped items, where one could be read from the raw item. Filled by `collectPostings`. */
  skippedIds?: string[];
}

const RAW_ID_PATTERN = /^[\x20-\x7e]+$/;

/**
 * The id of a raw listing item, read without trusting its shape: a printable string or a whole
 * number under `id`, as the adapters turn it into `sourceJobId`. Null when there is none.
 */
export function rawItemId(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const id = (raw as Record<string, unknown>)['id'];
  if (typeof id === 'number') return Number.isSafeInteger(id) && id > 0 ? String(id) : null;
  if (typeof id !== 'string') return null;
  const text = id.trim();
  return text !== '' && text.length <= MAX_ID_LENGTH && RAW_ID_PATTERN.test(text) ? text : null;
}

/**
 * Validates every item on its own and maps the valid ones. `map` returns a posting, `'excluded'`
 * for an item that is valid but not a public vacancy (not counted), or null for one that cannot be
 * used (counted as skipped). A repeated id keeps its first occurrence. A skipped item is counted
 * and, when `idOf` can read its id from the raw item, named in `skippedIds`: it is still listed by
 * the provider, so it must not look removed.
 */
export function collectPostings<Item>(
  items: readonly unknown[],
  schema: z.ZodType<Item>,
  map: (item: Item) => Posting | 'excluded' | null,
  into: Collected = { postings: [], skipped: 0 },
  seen: Set<string> = new Set(into.postings.map((posting) => posting.sourceJobId)),
  idOf: (raw: unknown) => string | null = rawItemId,
): Collected {
  const skip = (raw: unknown): void => {
    into.skipped += 1;
    const id = idOf(raw);
    if (id !== null) (into.skippedIds ??= []).push(id);
  };
  for (const raw of items) {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      skip(raw);
      continue;
    }
    const posting = map(parsed.data);
    if (posting === 'excluded') continue;
    if (posting === null) {
      skip(raw);
      continue;
    }
    if (seen.has(posting.sourceJobId)) continue;
    seen.add(posting.sourceJobId);
    into.postings.push(posting);
  }
  return into;
}

/**
 * The `DiscoverResult` of a listing that was read to its end. Every adapter finishes with this, so
 * the rules for rejected items are the same everywhere:
 * - items were rejected and none was usable: `invalid_response` / `all_items_rejected`. That is a
 *   parse that failed (a provider changed a format), not an empty board; reported as `ok` it would
 *   make every posting of the board look removed;
 * - some items were rejected: `ok` without the validator (a later 304 must not pin a listing that
 *   was read badly) and with the ids of the rejected items, so the caller can leave them alone.
 */
export function listingResult(collected: Collected, etag: string | null): DiscoverResult {
  const { postings, skipped } = collected;
  if (skipped > 0 && postings.length === 0) return discoverError('invalid_response', 'all_items_rejected');
  const kept = new Set(postings.map((posting) => posting.sourceJobId));
  const skippedIds = [...new Set(collected.skippedIds ?? [])].filter((id) => !kept.has(id));
  return { status: 'ok', postings, etag: skipped > 0 ? null : etag, skipped, skippedIds };
}

export interface FeedRun {
  ctx: ProviderContext;
  board: BoardRef;
  http: ProviderHttp;
  /** Origin (or fixture prefix) for this board's region. No trailing slash. */
  baseUrl: string;
  /** The validated board identifier, ready to be used as one path segment. */
  boardSegment: string;
  /** The board's stored validator, to be sent with the request that decides `not_modified`. */
  etag: string | null;
}

export interface FeedSpec {
  id: FeedProviderId;
  displayName: string;
  /** Fixed https origins of the provider's listing API; `default` serves a board without a region. */
  origins: { default: string; eu?: string };
  /**
   * Fetches the COMPLETE listing and maps it. Must not return a partial listing as `ok`, and should
   * build its `ok` answer with `listingResult`.
   */
  list(run: FeedRun): Promise<DiscoverResult>;
}

/**
 * Builds a discover-only adapter. The adapter owns one HTTP client per endpoint for its whole life:
 * the rate limit and the concurrency bound are per provider, across all boards and all calls,
 * whatever context a call brings. Throws RangeError at once for unusable tuning.
 */
export function createFeedAdapter(spec: FeedSpec, options: FeedAdapterOptions = {}): ProviderAdapter {
  const tuning: FeedHttpTuning = { ...FEED_HTTP_DEFAULTS, ...options.http };
  const realHosts = Object.values(spec.origins).map((origin) => new URL(origin).host);

  const endpointFor = (environment: ProviderEnvironment, region: BoardRef['region']): FeedEndpoint =>
    resolveFeedEndpoint(environment, spec.id, {
      origin: (region === 'eu' ? spec.origins.eu : undefined) ?? spec.origins.default,
      hosts: realHosts,
    });

  const clientFor = createEndpointClients((access) =>
    createProviderHttp({
      allowHosts: access.hosts,
      allowLoopbackHttp: access.allowLoopbackHttp,
      trustedInternalOrigins: access.trustedInternalOrigins,
      timeoutMs: tuning.timeoutMs,
      maxBytes: tuning.maxBytes,
      rateLimit: tuning.rateLimit,
      maxConcurrent: tuning.maxConcurrent,
      retries: tuning.retries,
      backoff: tuning.backoff,
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
      ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
      ...(options.random !== undefined ? { random: options.random } : {}),
      ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
    }),
  );

  return {
    id: spec.id,
    displayName: spec.displayName,
    capabilities: ['discover'],
    hosts(environment) {
      return [
        ...new Set([endpointFor(environment, null).hosts, endpointFor(environment, 'eu').hosts].flat()),
      ];
    },
    async discover(ctx, board) {
      // Throws in production with fixture feeds configured: that is a deployment error, not a board error.
      const endpoint = endpointFor(ctx.environment, board.region);
      const log = ctx.logger.child({ provider: spec.id, boardId: board.id });
      if (board.provider !== spec.id) {
        return discoverError('blocked', 'wrong_provider');
      }
      if (!isValidBoardToken(board.tenant)) {
        log.warn('feed discover refused', { reason: 'invalid_board_token' });
        return discoverError('blocked', 'invalid_board_token');
      }
      // A test that did not configure the fixtures must not reach (and depend on) a real provider.
      if (ctx.environment.env === 'test' && !endpoint.fixture && options.allowLiveHostsInTest !== true) {
        log.warn('feed discover refused', { reason: 'real_network_disabled_in_test' });
        return discoverError('blocked', 'real_network_disabled_in_test');
      }
      const startedAt = ctx.clock.now().getTime();
      const result = await spec.list({
        ctx,
        board,
        http: clientFor(endpoint),
        baseUrl: endpoint.baseUrl,
        boardSegment: encodeURIComponent(board.tenant),
        etag: board.etag,
      });
      const durationMs = ctx.clock.now().getTime() - startedAt;
      if (result.status === 'ok') {
        log.info('feed discover ok', {
          postings: result.postings.length,
          skipped: result.skipped,
          durationMs,
        });
      } else if (result.status === 'not_modified') {
        log.info('feed discover not modified', { durationMs });
      } else {
        log.warn('feed discover failed', { code: result.code, detail: result.detail, durationMs });
      }
      return result;
    },
  };
}

/** Shared envelope: `{ jobs: [...] }` with items validated one by one later. */
export const JobsEnvelopeSchema = z.object({ jobs: z.array(z.unknown()) });
