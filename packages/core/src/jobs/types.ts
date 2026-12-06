import type { AppContext } from '../context';

/** What the runner tells a handler about the claim it is running under. */
export interface JobMeta {
  jobId: string;
  /** 1 for the first run. */
  attempt: number;
  maxAttempts: number;
  /** Aborted when the handler runs out of time or the worker shuts down: stop and throw. */
  signal: AbortSignal;
}

/**
 * A job handler. `payload` has already been validated against the kind's contract schema, but it only
 * carries ids: reload the rows and re-check ownership and state. Every handler must be safe to run twice.
 * Returning `{ retryAt }` puts the job back in the queue for that time without counting a failure.
 */
export type JobHandler = (
  ctx: AppContext,
  payload: unknown,
  meta: JobMeta,
) => Promise<void | { retryAt: Date }>;
