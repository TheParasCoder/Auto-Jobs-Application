/**
 * Discovery rules that are not (yet) configuration keys. Defaults follow 10-domain section 6 and
 * 40-worker section 4.
 */
export const DISCOVERY_SETTINGS = {
  /** A posting missing from successful refreshes expires only after this long ... */
  expiryGraceMs: 48 * 3_600_000,
  /** ... and only once this many successful refreshes did not list it. */
  expiryMinSuccessfulRefreshes: 2,
  /** A job last seen longer ago than this is `stale`; a board not refreshed for this long is `stale`. */
  freshnessWindowMs: 24 * 3_600_000,
  /** Postings per ingest transaction. */
  ingestBatchSize: 100,
  /** How long `search.execute` may spend starting inline refreshes of boards that are due. */
  searchRefreshBudgetMs: 60_000,
  /** Boards fetched at the same time by one search (each provider has its own rate limit below this). */
  searchRefreshConcurrency: 3,
  /** A failing board is not retried by a search before this long, doubled per consecutive failure. */
  failureBackoffBaseMs: 60_000,
  /** Jobs one search evaluates, newest first. */
  maxJobsPerSearch: 5_000,
  /** Results one search keeps, best first. */
  maxResultsPerSearch: 2_000,
  /** Private manual imports one user may hold. */
  maxManualJobsPerUser: 500,
  /** A `feed.refresh` job waits for a provider's `Retry-After` only up to this long and this often. */
  maxRetryAfterMs: 15 * 60_000,
  maxRetryAfterFailures: 3,
} as const;

/** Rows per multi-row INSERT / ids per `IN (...)` list. */
export const DISCOVERY_SQL_CHUNK = 500;

export function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
