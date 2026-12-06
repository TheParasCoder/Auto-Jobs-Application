import { createHash } from 'node:crypto';
import { STATUS_CODES } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { FEED_BOARDS, feedPostingId } from './boards';
import type { FeedPosting, FeedProvider } from './boards';

export interface FeedRequestLogEntry {
  readonly method: string;
  /** Path as received, without the query string. */
  readonly path: string;
}

export interface FailBoardOptions {
  /** Sent as `Retry-After` (useful with 429 and 503). */
  readonly retryAfterSeconds?: number;
}

export interface FeedControl {
  /** Every request for this board answers `status` (a provider-shaped error body) until `healBoard` or `restore`. */
  failBoard(provider: FeedProvider, tenant: string, status: number, options?: FailBoardOptions): void;
  /** Removes a failure, including the built-in one of `lever/umbrella-offline`. */
  healBoard(provider: FeedProvider, tenant: string): void;
  /** Returns false when the board or the posting does not exist. */
  removePosting(provider: FeedProvider, tenant: string, id: string): boolean;
  /** Appends a provider-shaped posting; an unknown board is created. */
  addPosting(provider: FeedProvider, tenant: string, posting: FeedPosting): void;
  /** Shallow-merges `patch` into a posting (to simulate an edit); false when it does not exist. */
  updatePosting(provider: FeedProvider, tenant: string, id: string, patch: FeedPosting): boolean;
  /** A copy of the postings the board currently serves; `null` for an unknown board. */
  postings(provider: FeedProvider, tenant: string): FeedPosting[] | null;
  /** Back to the committed data: postings, failures (umbrella-offline fails again), delay 0, empty request log. */
  restore(): void;
  /** Delays every answer by `ms` milliseconds (0 turns it off). */
  setDelay(ms: number): void;
  /** Method and path only: never headers, query strings or bodies. */
  requestLog(): FeedRequestLogEntry[];
  clearRequestLog(): void;
}

export interface FeedHandlerOptions {
  /** Path prefix the feeds are mounted under, e.g. `/feeds`. Default: the root. */
  readonly prefix?: string;
}

/**
 * A node:http request handler. Returns `false` without touching the response when the path is outside
 * the prefix (so a host server can try its other mounts), `true` when it answers the request.
 */
export type FeedHandler = ((req: IncomingMessage, res: ServerResponse) => boolean) & {
  readonly control: FeedControl;
};

interface Failure {
  readonly status: number;
  readonly retryAfterSeconds: number | null;
}

interface Reply {
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Only successful listings are revalidated with ETag / If-None-Match. */
  readonly cacheable?: boolean;
}

const JSON_TYPE = 'application/json; charset=utf-8';
const TEXT_TYPE = 'text/plain; charset=utf-8';
const MAX_LOG_ENTRIES = 1000;
const MAX_DELAY_MS = 60_000;

/** `content`, `departments` and `offices` are only part of the Greenhouse list when `?content=true` is sent. */
const GREENHOUSE_CONTENT_ONLY_FIELDS = ['content', 'departments', 'offices'];

const ROUTES: readonly { provider: FeedProvider; pattern: RegExp }[] = [
  { provider: 'greenhouse', pattern: /^\/greenhouse\/v1\/boards\/([^/]+)\/jobs(?:\/([^/]+))?$/ },
  { provider: 'lever', pattern: /^\/lever\/v0\/postings\/([^/]+)$/ },
  { provider: 'ashby', pattern: /^\/ashby\/posting-api\/job-board\/([^/]+)$/ },
];

function boardKey(provider: FeedProvider, tenant: string): string {
  return `${provider}/${tenant}`;
}

function json(status: number, value: unknown, extra: Partial<Reply> = {}): Reply {
  return { status, contentType: JSON_TYPE, body: JSON.stringify(value), ...extra };
}

function statusText(status: number): string {
  return STATUS_CODES[status] ?? 'Error';
}

/** The documented answer of each provider for a board that does not exist. */
function unknownBoard(provider: FeedProvider): Reply {
  switch (provider) {
    case 'greenhouse':
      return json(404, { status: 404, error: 'Job not found' });
    case 'lever':
      return json(404, { ok: false, error: 'Document not found' });
    case 'ashby':
      // Ashby answers plain text here, not JSON.
      return { status: 404, contentType: TEXT_TYPE, body: 'Not Found' };
  }
}

/** An outage in the style of each provider's error bodies (the providers document none for 5xx). */
function failureReply(provider: FeedProvider, failure: Failure): Reply {
  const headers: Record<string, string> =
    failure.retryAfterSeconds === null ? {} : { 'retry-after': String(failure.retryAfterSeconds) };
  const message = statusText(failure.status);
  switch (provider) {
    case 'greenhouse':
      return json(failure.status, { status: failure.status, error: message }, { headers });
    case 'lever':
      return json(failure.status, { ok: false, error: message }, { headers });
    case 'ashby':
      return { status: failure.status, contentType: TEXT_TYPE, body: message, headers };
  }
}

function without(posting: FeedPosting, fields: readonly string[]): FeedPosting {
  return Object.fromEntries(Object.entries(posting).filter(([key]) => !fields.includes(key)));
}

/** A non-negative integer query parameter; anything else counts as absent. */
function countParam(query: URLSearchParams, name: string): number | null {
  const raw = query.get(name);
  if (raw === null || !/^\d{1,9}$/.test(raw)) return null;
  return Number(raw);
}

function weakEtag(body: string): string {
  return `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`;
}

/** RFC 9110 weak comparison of `If-None-Match` against the current ETag. */
function etagMatches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const opaque = (value: string): string => value.trim().replace(/^W\//, '');
  return header
    .split(',')
    .some((candidate) => candidate.trim() === '*' || opaque(candidate) === opaque(etag));
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function normalizePrefix(prefix: string | undefined): string {
  const trimmed = (prefix ?? '').replace(/\/+$/, '');
  return trimmed === '' || trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

/**
 * Serves the provider feed fixtures at the providers' real paths below `prefix`:
 * `/greenhouse/v1/boards/:token/jobs[/:id]`, `/lever/v0/postings/:site`, `/ashby/posting-api/job-board/:name`.
 */
export function createFeedHandler(options: FeedHandlerOptions = {}): FeedHandler {
  const prefix = normalizePrefix(options.prefix);
  const boards = new Map<string, FeedPosting[]>();
  const failures = new Map<string, Failure>();
  let log: FeedRequestLogEntry[] = [];
  let delayMs = 0;

  function restore(): void {
    boards.clear();
    failures.clear();
    for (const board of FEED_BOARDS) {
      const key = boardKey(board.provider, board.tenant);
      boards.set(key, structuredClone([...board.postings]));
      if (board.alwaysFailsWith !== null) {
        failures.set(key, { status: board.alwaysFailsWith, retryAfterSeconds: null });
      }
    }
    delayMs = 0;
    log = [];
  }
  restore();

  function indexOfPosting(postings: readonly FeedPosting[], id: string): number {
    return postings.findIndex((posting) => feedPostingId(posting) === id);
  }

  const control: FeedControl = {
    failBoard(provider, tenant, status, failOptions) {
      if (!Number.isInteger(status) || status < 400 || status > 599) {
        throw new RangeError('failBoard: status must be an HTTP error status (400 to 599)');
      }
      failures.set(boardKey(provider, tenant), {
        status,
        retryAfterSeconds: failOptions?.retryAfterSeconds ?? null,
      });
    },
    healBoard(provider, tenant) {
      failures.delete(boardKey(provider, tenant));
    },
    removePosting(provider, tenant, id) {
      const postings = boards.get(boardKey(provider, tenant));
      const index = postings === undefined ? -1 : indexOfPosting(postings, id);
      if (postings === undefined || index === -1) return false;
      postings.splice(index, 1);
      return true;
    },
    addPosting(provider, tenant, posting) {
      const key = boardKey(provider, tenant);
      const postings = boards.get(key) ?? [];
      postings.push(structuredClone(posting));
      boards.set(key, postings);
    },
    updatePosting(provider, tenant, id, patch) {
      const postings = boards.get(boardKey(provider, tenant));
      const index = postings === undefined ? -1 : indexOfPosting(postings, id);
      const current = postings?.[index];
      if (postings === undefined || current === undefined) return false;
      postings[index] = { ...current, ...structuredClone(patch) };
      return true;
    },
    postings(provider, tenant) {
      const postings = boards.get(boardKey(provider, tenant));
      return postings === undefined ? null : structuredClone(postings);
    },
    restore,
    setDelay(ms) {
      if (!Number.isFinite(ms) || ms < 0 || ms > MAX_DELAY_MS) {
        throw new RangeError(`setDelay: expected 0 to ${MAX_DELAY_MS} milliseconds`);
      }
      delayMs = ms;
    },
    requestLog() {
      return [...log];
    },
    clearRequestLog() {
      log = [];
    },
  };

  function listing(provider: FeedProvider, postings: readonly FeedPosting[], query: URLSearchParams): Reply {
    switch (provider) {
      case 'greenhouse': {
        const withContent = query.get('content') === 'true';
        const jobs = withContent
          ? postings
          : postings.map((posting) => without(posting, GREENHOUSE_CONTENT_ONLY_FIELDS));
        return json(200, { jobs, meta: { total: jobs.length } }, { cacheable: true });
      }
      case 'lever': {
        const mode = query.get('mode');
        if (mode !== null && mode !== 'json') {
          // Fixture limitation, not Lever behaviour: only the JSON mode is served.
          return json(400, { ok: false, error: 'This fixture only serves mode=json' });
        }
        const skip = countParam(query, 'skip') ?? 0;
        const limit = countParam(query, 'limit');
        const page = postings.slice(skip, limit === null ? undefined : skip + limit);
        return json(200, page, { cacheable: true });
      }
      case 'ashby': {
        const withCompensation = query.get('includeCompensation') === 'true';
        const jobs = withCompensation
          ? postings
          : postings.map((posting) => without(posting, ['compensation']));
        return json(200, { apiVersion: '1', jobs }, { cacheable: true });
      }
    }
  }

  function route(method: string, path: string, query: URLSearchParams): Reply {
    for (const { provider, pattern } of ROUTES) {
      const match = pattern.exec(path);
      if (match === null) continue;

      if (method !== 'GET' && method !== 'HEAD') {
        return json(405, { error: 'method_not_allowed' }, { headers: { allow: 'GET, HEAD' } });
      }
      const tenant = decodeSegment(match[1] ?? '');
      if (tenant === null) return unknownBoard(provider);

      const key = boardKey(provider, tenant);
      const failure = failures.get(key);
      if (failure !== undefined) return failureReply(provider, failure);

      const postings = boards.get(key);
      if (postings === undefined) return unknownBoard(provider);

      const jobId = match[2];
      if (jobId === undefined) return listing(provider, postings, query);

      // Greenhouse single job post: always carries content; the same 404 body as an unknown board.
      const job = postings[indexOfPosting(postings, decodeSegment(jobId) ?? '')];
      return job === undefined ? unknownBoard(provider) : json(200, job, { cacheable: true });
    }
    return json(404, { error: 'not_found' });
  }

  function send(req: IncomingMessage, res: ServerResponse, reply: Reply): void {
    // The client may have gone away while a delayed answer was waiting.
    if (res.destroyed || res.writableEnded) return;

    const headers: Record<string, string> = { ...reply.headers };
    if (reply.cacheable === true) {
      const etag = weakEtag(reply.body);
      headers['etag'] = etag;
      headers['cache-control'] = 'max-age=0, private, must-revalidate';
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, headers).end();
        return;
      }
    }
    headers['content-type'] = reply.contentType;
    headers['content-length'] = String(Buffer.byteLength(reply.body));
    res.writeHead(reply.status, headers);
    res.end(req.method === 'HEAD' ? undefined : reply.body);
  }

  function handle(req: IncomingMessage, res: ServerResponse): boolean {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://feeds.invalid');
    } catch {
      return false;
    }
    const { pathname } = url;
    if (prefix !== '' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;

    const method = req.method ?? 'GET';
    log.push({ method, path: pathname });
    if (log.length > MAX_LOG_ENTRIES) log.shift();

    const reply = route(method, pathname.slice(prefix.length), url.searchParams);
    if (delayMs > 0) {
      // unref: a pending delayed answer must never keep a test process alive.
      setTimeout(() => send(req, res, reply), delayMs).unref();
    } else {
      send(req, res, reply);
    }
    return true;
  }

  return Object.assign(handle, { control });
}
