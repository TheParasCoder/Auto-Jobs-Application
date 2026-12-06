/** Tuning of the maintenance sweep and the scheduler tick. Retention periods themselves are config. */
export const MAINTENANCE_SETTINGS = {
  /** A sweep is enqueued at most this often, however often the scheduler ticks. */
  sweepIntervalMs: 5 * 60_000,
  /** A CV still "processing" with no live job after this long is reported as failed. */
  cvAbandonedAfterMs: 30 * 60_000,
  /** A search still queued or running with no live job after this long is closed as failed. */
  searchAbandonedAfterMs: 15 * 60_000,
  /** A quarantined object without a CV row is deleted once it is this old (an upload that died half-way). */
  orphanObjectAfterMs: 60 * 60_000,
  /** Upper bound of quarantine objects inspected per sweep. */
  orphanScanLimit: 500,
} as const;

/** The dedupe key of the sweep: one unfinished sweep at most. */
export const MAINTENANCE_SWEEP_DEDUPE_KEY = 'maintenance.sweep';

/** `search_runs.error_code` of a run whose job never finished. */
export const SEARCH_ABANDONED_ERROR = 'internal_error';
