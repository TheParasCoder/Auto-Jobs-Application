// The one way the extension talks to the API, typed from the contracts route table.
// - bearer token from chrome.storage.session; never cookies (`credentials: 'omit'`), always a timeout;
// - 401 `session_expired` -> refresh once -> retry once with the SAME Idempotency-Key;
// - refresh is single-flight across every extension context through a Web Lock, because refresh tokens
//   rotate: two contexts presenting the same token would look like token theft to the server;
// - a revoked session (or a refresh the server refuses) clears the stored session, which signs out
//   every open context through the storage change event.
import type { ErrorCode, RouteRequest, RouteResponse } from '@jaa/contracts';
import { buildPath, ROUTE_META, type RouteId, type RouteMeta } from '@jaa/contracts/route-meta';
import { API_ORIGIN } from './config';
import {
  applyRefresh,
  clearSession,
  readSession,
  writeSession,
  type SessionEndReason,
  type StoredSession,
} from './session-store';

export type { RouteId, RouteMeta } from '@jaa/contracts/route-meta';

export const REFRESH_LOCK_NAME = 'jaa-token-refresh';
export const DEFAULT_TIMEOUT_MS = 20_000;
export const AUTH_TIMEOUT_MS = 15_000;
export const UPLOAD_TIMEOUT_MS = 120_000;
/** Refresh ahead of time when the access token has less than this left. */
const REFRESH_SKEW_MS = 30_000;
/**
 * A new token that seems to live shorter than this is not refreshed ahead of time at all. Either the
 * server really issues such tokens, or (the usual reason) this machine's clock runs far ahead; in
 * both cases refreshing early would mean refreshing before almost every request.
 */
const MIN_AHEAD_LIFETIME_MS = 120_000;

/**
 * When to refresh a token that was just received, on this machine's clock. The lifetime is measured
 * against the server's own clock (the `Date` header of the answer) when that is readable, so the
 * difference between the two clocks drops out; without it the local clock has to do.
 */
export function refreshAheadTime(
  accessExpiresAt: string,
  receivedAt: number,
  dateHeader: string | null,
): number | null {
  const serverNow = dateHeader === null ? Number.NaN : Date.parse(dateHeader);
  const lifetime = Date.parse(accessExpiresAt) - (Number.isFinite(serverNow) ? serverNow : receivedAt);
  if (!Number.isFinite(lifetime) || lifetime < MIN_AHEAD_LIFETIME_MS) return null;
  return receivedAt + lifetime - REFRESH_SKEW_MS;
}

/** True when the access token should be replaced before it is used. */
function refreshIsDue(session: StoredSession, at: number): boolean {
  if (session.accessRefreshAt === null) return false;
  // A session straight from sign-in has no note yet: compare its expiry with the local clock.
  return at >= (session.accessRefreshAt ?? Date.parse(session.accessExpiresAt) - REFRESH_SKEW_MS);
}

export type ApiErrorKind = 'api' | 'network' | 'timeout' | 'aborted';

/** Codes produced on the client; every other code is an `ErrorCode` sent by the server. */
export type ClientErrorCode = 'network_error' | 'timeout' | 'aborted' | 'invalid_response';
export type ApiErrorCode = ErrorCode | ClientErrorCode;

interface ApiErrorInit {
  code: ApiErrorCode;
  message: string;
  status: number;
  kind: ApiErrorKind;
  details?: Record<string, unknown> | undefined;
  requestId?: string | undefined;
}

export class ApiError extends Error {
  /** A server `ErrorCode` (kind 'api') or a `ClientErrorCode`. */
  readonly code: ApiErrorCode;
  /** HTTP status; 0 when no response arrived. */
  readonly status: number;
  readonly kind: ApiErrorKind;
  readonly details: Record<string, unknown> | undefined;
  readonly requestId: string | undefined;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.code = init.code;
    this.status = init.status;
    this.kind = init.kind;
    this.details = init.details;
    this.requestId = init.requestId;
  }
}

export function isApiError(error: unknown, code?: ApiErrorCode): error is ApiError {
  return error instanceof ApiError && (code === undefined || error.code === code);
}

/** True when the request never got an answer (offline, DNS, timeout): the data may be loadable later. */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.kind === 'network' || error.kind === 'timeout');
}

/** Codes after which the session is over and the user must sign in again. */
const SESSION_OVER_CODES: readonly string[] = [
  'session_revoked',
  'refresh_reuse_detected',
  'unauthenticated',
];

const endReasonFor = (code: string): SessionEndReason =>
  code === 'session_revoked' || code === 'refresh_reuse_detected' ? 'revoked' : 'expired';

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /**
   * For routes that require an Idempotency-Key: pass the key of an earlier attempt to retry that same
   * operation (`newIdempotencyKey()` creates one). Without it every call gets a fresh key, which is
   * still reused for the automatic retry after a token refresh.
   */
  idempotencyKey?: string;
}

export type QueryValue = string | number | boolean | null | undefined | readonly (string | number)[];

/** The untyped shape of a request; `call` narrows it per route with the contracts types. */
export interface RouteInput {
  params?: Readonly<Record<string, string | number>> | undefined;
  query?: Readonly<Record<string, QueryValue>> | undefined;
  /** JSON value, or FormData for a multipart route. */
  body?: unknown;
}

export interface DownloadedFile {
  blob: Blob;
  filename: string | null;
  contentType: string | null;
}

type KindOf<K extends RouteId> = (typeof ROUTE_META)[K]['kind'];
export type MultipartRouteId = { [K in RouteId]: KindOf<K> extends 'multipart' ? K : never }[RouteId];
export type DownloadRouteId = { [K in RouteId]: KindOf<K> extends 'download' ? K : never }[RouteId];
export type JsonRouteId = Exclude<RouteId, MultipartRouteId | DownloadRouteId>;

/** `{ params, query, body }` of a route (each only where the route has it) plus the request options. */
export type CallInput<K extends RouteId> = RouteRequest<K> & RequestOptions;

/** The input argument is optional exactly when the route needs no params and no body. */
export type CallArgs<K extends RouteId> =
  Record<never, never> extends RouteRequest<K> ? [input?: CallInput<K>] : [input: CallInput<K>];

export interface ApiClient {
  /**
   * Calls a JSON route by its id in the contracts route table:
   * `api.call('searchStart', { body })`, `api.call('resumeGet', { params: { resumeId } })`, `api.call('me')`.
   * Resolves with the response body (undefined for 204 routes); rejects with `ApiError`.
   */
  call<K extends JsonRouteId>(route: K, ...args: CallArgs<K>): Promise<RouteResponse<K>>;
  /** A multipart route: the FormData carries the single `file` part. */
  upload<K extends MultipartRouteId>(
    route: K,
    form: FormData,
    ...args: CallArgs<K>
  ): Promise<RouteResponse<K>>;
  /** A download route: resolves with the bytes and the file name from Content-Disposition. */
  download<K extends DownloadRouteId>(route: K, ...args: CallArgs<K>): Promise<DownloadedFile>;
  /** The same machinery for a route description that is not in the table. Prefer `call`. */
  request(route: RouteMeta, input?: RouteInput & RequestOptions): Promise<unknown>;
}

export interface ApiClientDeps {
  fetch?: typeof fetch;
  now?: () => number;
  origin?: string;
  randomUUID?: () => string;
}

/** 36 url-safe characters, inside the 16-128 the API accepts. */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function buildUrl(origin: string, route: RouteMeta, input: RouteInput): string {
  // buildPath percent-encodes every value, so an id can never add a path segment or a query.
  const url = new URL(buildPath(route.path, input.params ?? {}), origin);
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'object') for (const item of value) url.searchParams.append(key, String(item));
    else url.searchParams.set(key, String(value));
  }
  return url.href;
}

function errorFromResponse(status: number, text: string, requestIdHeader: string | null): ApiError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const envelope = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined;
  if (envelope !== undefined && typeof envelope.code === 'string' && typeof envelope.message === 'string') {
    return new ApiError({
      code: envelope.code as ErrorCode,
      message: envelope.message,
      status,
      kind: 'api',
      details: isRecord(envelope.details) ? envelope.details : undefined,
      requestId: typeof envelope.requestId === 'string' ? envelope.requestId : (requestIdHeader ?? undefined),
    });
  }
  // Not our envelope (a proxy error page, for example): never show its text.
  return new ApiError({
    code: status === 401 ? 'unauthenticated' : status >= 500 ? 'service_unavailable' : 'invalid_response',
    message:
      status >= 500
        ? 'The service is not available right now. Try again in a moment.'
        : 'The request could not be completed.',
    status,
    kind: 'api',
    requestId: requestIdHeader ?? undefined,
  });
}

function filenameFrom(disposition: string | null): string | null {
  if (disposition === null) return null;
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  if (encoded !== undefined) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return null;
    }
  }
  return /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? null;
}

interface Answer {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  blob: Blob | null;
}

export function createApiClient(deps: ApiClientDeps = {}): ApiClient {
  const now = deps.now ?? (() => Date.now());
  const origin = deps.origin ?? API_ORIGIN;
  const randomUUID = deps.randomUUID ?? newIdempotencyKey;
  const doFetch: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));

  async function send(
    route: RouteMeta,
    input: RouteInput & RequestOptions,
    accessToken: string | null,
    idempotencyKey: string | undefined,
  ): Promise<Answer> {
    const headers = new Headers({ Accept: 'application/json' });
    if (accessToken !== null) headers.set('Authorization', `Bearer ${accessToken}`);
    if (idempotencyKey !== undefined) headers.set('Idempotency-Key', idempotencyKey);
    let body: BodyInit | undefined;
    if (input.body instanceof FormData) {
      body = input.body; // the browser sets the multipart boundary itself
    } else if (input.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(input.body);
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeoutMs = input.timeoutMs ?? (route.kind === 'json' ? DEFAULT_TIMEOUT_MS : UPLOAD_TIMEOUT_MS);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => controller.abort();
    if (input.signal?.aborted === true) controller.abort();
    else input.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const response = await doFetch(buildUrl(origin, route, input), {
        method: route.method,
        headers,
        ...(body === undefined ? {} : { body }),
        // Bearer tokens only: the API origin's cookies must never ride along.
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
      // The body is read inside the timeout too.
      const wantsBlob = response.ok && route.kind === 'download';
      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        text: wantsBlob ? '' : await response.text(),
        blob: wantsBlob ? await response.blob() : null,
      };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (timedOut) {
        throw new ApiError({
          code: 'timeout',
          message: 'The server took too long to answer. Try again.',
          status: 0,
          kind: 'timeout',
        });
      }
      if (input.signal?.aborted === true) {
        throw new ApiError({
          code: 'aborted',
          message: 'The request was cancelled.',
          status: 0,
          kind: 'aborted',
        });
      }
      throw new ApiError({
        code: 'network_error',
        message: 'Could not reach the server. Check your connection and try again.',
        status: 0,
        kind: 'network',
      });
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    }
  }

  const failure = (answer: Answer): ApiError =>
    errorFromResponse(answer.status, answer.text, answer.headers.get('X-Request-Id'));

  const signedOut = (): ApiError =>
    new ApiError({ code: 'unauthenticated', message: 'Sign in to continue.', status: 401, kind: 'api' });

  const notUnderstood = (answer: Answer): ApiError =>
    new ApiError({
      code: 'invalid_response',
      message: 'The server sent an answer this version does not understand.',
      status: answer.status,
      kind: 'api',
      requestId: answer.headers.get('X-Request-Id') ?? undefined,
    });

  /** Ends the session unless another context already replaced it with a newer one. */
  async function endSession(usedAccessToken: string, reason: SessionEndReason): Promise<void> {
    const current = await readSession();
    if (current === null || current.accessToken === usedAccessToken) await clearSession(reason);
  }

  /**
   * Single flight: whoever gets the lock first refreshes; everyone queued behind it finds a new access
   * token in storage and uses that instead of presenting the already rotated refresh token.
   */
  function refreshSession(usedAccessToken: string): Promise<StoredSession> {
    return navigator.locks.request(REFRESH_LOCK_NAME, { mode: 'exclusive' }, async () => {
      const current = await readSession();
      if (current === null) throw signedOut();
      if (current.accessToken !== usedAccessToken) return current;

      const answer = await send(
        ROUTE_META.authRefresh,
        { body: { refreshToken: current.refreshToken }, timeoutMs: AUTH_TIMEOUT_MS },
        null,
        undefined,
      );
      // The answer took a network round trip. If the session was ended meanwhile (sign-out, account
      // deletion, or a new sign-in), this answer is about a session that no longer exists: it must
      // neither bring revoked tokens back nor overwrite why the session ended.
      const stillCurrent = async (): Promise<boolean> =>
        (await readSession())?.refreshToken === current.refreshToken;

      if (!answer.ok) {
        const error = failure(answer);
        // The server refused the refresh token: the session is over. Server trouble (5xx, 429) is not
        // a verdict on the session, so it stays and the user can retry.
        if (
          error.status >= 400 &&
          error.status < 500 &&
          error.status !== 429 &&
          error.status !== 408 &&
          (await stillCurrent())
        ) {
          await clearSession(endReasonFor(error.code));
        }
        throw error;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(answer.text);
      } catch {
        parsed = undefined;
      }
      const refreshed = applyRefresh(current, parsed);
      if (refreshed === null) throw notUnderstood(answer);
      const next: StoredSession = {
        ...refreshed,
        accessRefreshAt: refreshAheadTime(refreshed.accessExpiresAt, now(), answer.headers.get('Date')),
      };
      if (!(await stillCurrent())) throw signedOut();
      await writeSession(next);
      return next;
    });
  }

  async function execute(route: RouteMeta, input: RouteInput & RequestOptions): Promise<Answer> {
    const idempotencyKey =
      route.idempotencyKey === 'required' ? (input.idempotencyKey ?? randomUUID()) : undefined;

    if (route.auth === 'none') {
      const answer = await send(route, input, null, idempotencyKey);
      if (!answer.ok) throw failure(answer);
      return answer;
    }

    let session = await readSession();
    if (session === null) throw signedOut();
    if (refreshIsDue(session, now())) session = await refreshSession(session.accessToken);

    let answer = await send(route, input, session.accessToken, idempotencyKey);
    if (answer.status === 401 && failure(answer).code === 'session_expired') {
      session = await refreshSession(session.accessToken);
      // Exactly one retry, with the same idempotency key: the server replays instead of repeating.
      answer = await send(route, input, session.accessToken, idempotencyKey);
      if (answer.status === 401) {
        const error = failure(answer);
        await endSession(session.accessToken, endReasonFor(error.code));
        throw error;
      }
    }
    if (!answer.ok) {
      const error = failure(answer);
      if (error.status === 401 && SESSION_OVER_CODES.includes(error.code)) {
        await endSession(session.accessToken, endReasonFor(error.code));
      }
      throw error;
    }
    return answer;
  }

  async function requestJson(route: RouteMeta, input: RouteInput & RequestOptions = {}): Promise<unknown> {
    const answer = await execute(route, input);
    if (answer.status === 204 || answer.text === '') return undefined;
    try {
      return JSON.parse(answer.text) as unknown;
    } catch {
      throw notUnderstood(answer);
    }
  }

  return {
    async call<K extends JsonRouteId>(route: K, ...args: CallArgs<K>): Promise<RouteResponse<K>> {
      return (await requestJson(
        ROUTE_META[route],
        args[0] as RouteInput & RequestOptions,
      )) as RouteResponse<K>;
    },

    async upload<K extends MultipartRouteId>(
      route: K,
      form: FormData,
      ...args: CallArgs<K>
    ): Promise<RouteResponse<K>> {
      const input = { ...(args[0] as RouteInput & RequestOptions), body: form };
      return (await requestJson(ROUTE_META[route], input)) as RouteResponse<K>;
    },

    async download<K extends DownloadRouteId>(route: K, ...args: CallArgs<K>): Promise<DownloadedFile> {
      const answer = await execute(ROUTE_META[route], (args[0] ?? {}) as RouteInput & RequestOptions);
      return {
        blob: answer.blob ?? new Blob([answer.text]),
        filename: filenameFrom(answer.headers.get('Content-Disposition')),
        contentType: answer.headers.get('Content-Type'),
      };
    },

    request: requestJson,
  };
}

/** The client every screen uses. */
export const api: ApiClient = createApiClient();
