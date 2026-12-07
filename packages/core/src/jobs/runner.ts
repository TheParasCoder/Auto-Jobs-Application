import { JOB_PAYLOAD_SCHEMAS } from '@jaa/contracts';
import type { JobKind } from '@jaa/contracts';
import { claimWithExpired, complete, fail, LEASE_EXPIRED_ERROR, release } from '@jaa/db';
import type { JobRow } from '@jaa/db';
import { isAppError } from '@jaa/platform';

import type { AppContext } from '../context';
import { jobHandlers } from './registry';
import type { JobHandler } from './types';

/** Wall-clock budget of one handler run, per kind. The lease is this plus a margin. */
export const JOB_TIMEOUT_MS: Readonly<Record<JobKind, number>> = {
  'cv.process': 120_000,
  'feed.refresh': 60_000,
  'search.execute': 180_000,
  'application.submit': 90_000,
  'application.reconcile': 45_000,
  'storage.purge': 60_000,
  'maintenance.sweep': 120_000,
  // One form read (15 s timeout, two retries inside the adapter) plus the dispatch.
  'application.prepare': 90_000,
};

/** How much longer than the handler budget a claim stays valid, so a slow finish is not re-claimed. */
export const JOB_LEASE_MARGIN_MS = 30_000;
/** A lease that covers every kind: use it when a claim is not restricted to one kind. */
export const DEFAULT_JOB_LEASE_MS = Math.max(...Object.values(JOB_TIMEOUT_MS)) + JOB_LEASE_MARGIN_MS;

export const JOB_BACKOFF = { baseMs: 5_000, factor: 2, maxMs: 15 * 60_000, jitter: 0.2 } as const;

/** `last_error` codes the runner itself produces (handlers contribute contract error codes). */
export const JOB_ERROR = {
  invalidPayload: 'invalid_payload',
  unknownKind: 'unknown_kind',
  timeout: 'handler_timeout',
  aborted: 'handler_aborted',
  handlerError: 'handler_error',
} as const;

/** A handler failing with one of these will fail the same way every time: no retry. */
const NON_RETRYABLE_CODES: ReadonlySet<string> = new Set(['validation_failed', 'not_found']);

export interface ProcessJobOptions {
  /** Replaces the per-kind budget (tests use a few milliseconds). */
  timeoutMs?: number;
  /** Replaces handlers of the registry (tests). */
  handlers?: Partial<Record<JobKind, JobHandler>>;
  /** Source of the backoff jitter, a number in [0, 1). Default `Math.random`. */
  random?: () => number;
  /** Worker shutdown: aborts the running handler; the job is retried later. */
  signal?: AbortSignal;
}

export interface RunJobOptions extends ProcessJobOptions {
  /** Only claim these kinds. */
  kinds?: readonly JobKind[];
  workerId?: string;
  leaseMs?: number;
}

export type JobOutcome =
  | { status: 'succeeded' }
  /** The handler asked to run again later; no failure was counted. */
  | { status: 'rescheduled'; retryAt: Date }
  | { status: 'retry'; code: string; retryAt: Date }
  | { status: 'dead'; code: string }
  /** The claim was no longer ours when the result was recorded (lease expired and re-claimed). */
  | { status: 'lost' };

/** Delay before attempt `attempt + 1`: exponential, capped, with +/- jitter so retries do not align. */
export function backoffDelayMs(attempt: number, random: () => number = Math.random): number {
  const exponent = Math.max(0, attempt - 1);
  const raw = Math.min(JOB_BACKOFF.maxMs, JOB_BACKOFF.baseMs * JOB_BACKOFF.factor ** exponent);
  const spread = (random() * 2 - 1) * JOB_BACKOFF.jitter;
  return Math.max(1_000, Math.round(raw * (1 + spread)));
}

class HandlerStop extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'HandlerStop';
    this.code = code;
  }
}

const ERROR_CODE_SHAPE = /^[A-Za-z0-9_.:-]{1,100}$/;

/** A code, never a message: `last_error` and the logs must not carry row data. */
function failureCode(error: unknown): string {
  if (error instanceof HandlerStop) return error.code;
  if (isAppError(error)) return error.code;
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && ERROR_CODE_SHAPE.test(code)) return code;
  }
  return JOB_ERROR.handlerError;
}

async function runWithTimeout(
  handler: JobHandler,
  ctx: AppContext,
  payload: unknown,
  job: JobRow,
  timeoutMs: number,
  outer: AbortSignal | undefined,
): Promise<void | { retryAt: Date }> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onOuterAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    // A real timer on purpose: this guards against a handler that hangs, whatever the injected clock says.
    timer = setTimeout(() => {
      const stop = new HandlerStop(JOB_ERROR.timeout);
      controller.abort(stop);
      reject(stop);
    }, timeoutMs);
    if (outer !== undefined) {
      onOuterAbort = () => {
        const stop = new HandlerStop(JOB_ERROR.aborted);
        controller.abort(stop);
        reject(stop);
      };
      if (outer.aborted) onOuterAbort();
      else outer.addEventListener('abort', onOuterAbort, { once: true });
    }
  });
  const running = Promise.resolve().then(() =>
    handler(ctx, payload, {
      jobId: job.id,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
      signal: controller.signal,
    }),
  );
  // After a timeout the handler keeps running until it notices the signal; its late failure is not ours.
  running.catch(() => undefined);
  try {
    return await Promise.race([running, stopped]);
  } finally {
    clearTimeout(timer);
    if (outer !== undefined && onOuterAbort !== undefined) outer.removeEventListener('abort', onOuterAbort);
  }
}

/**
 * Puts a job back in the queue because its handler asked for it. Unlike a failure this gives the
 * attempt back, so a job that waits (a paused run, a daily cap) is not buried after `max_attempts` waits.
 * Fenced by the claim (worker id and attempt number): a stale claim changes nothing.
 */
async function reschedule(ctx: AppContext, job: JobRow, retryAt: Date): Promise<boolean> {
  // A running row always names its worker (`jobs_running_lease_ck`); without one the claim is not ours.
  if (job.lockedBy === null) return false;
  return release(ctx.db, job.id, {
    now: ctx.clock.now(),
    runAt: retryAt,
    workerId: job.lockedBy,
    attempt: job.attempts,
  });
}

/**
 * The "job is dead" path for jobs the queue buried while claiming (`claimWithExpired().expired`): their
 * lease expired on the last allowed attempt, so the worker died or hung every time and no handler
 * result was ever recorded. They are logged like any other dead job; the per-kind clean-up (a CV left
 * in processing, an application attempt nobody finishes) is done by `maintenance.sweep`, which finds
 * such rows by the absence of a live job. Returns how many were reported.
 */
export function reportExpiredJobs(ctx: Pick<AppContext, 'logger'>, expired: readonly JobRow[]): number {
  for (const job of expired) {
    ctx.logger.error('job dead', {
      jobId: job.id,
      kind: job.kind,
      attempt: job.attempts,
      code: job.lastError ?? LEASE_EXPIRED_ERROR,
    });
  }
  return expired.length;
}

/**
 * Runs the handler of a job this worker has claimed and records the result: complete, retry with
 * exponential backoff and jitter, or dead (attempts used up, invalid payload, or an error that cannot
 * get better). Never throws for a handler failure.
 */
export async function processClaimedJob(
  ctx: AppContext,
  job: JobRow,
  options: ProcessJobOptions = {},
): Promise<JobOutcome> {
  const workerId = job.lockedBy ?? undefined;
  // The fencing token of this claim: a result from an earlier claim of the same job is refused.
  const attempt = job.attempts;
  const log = ctx.logger.child({ jobId: job.id, kind: job.kind, attempt: job.attempts });
  const bury = async (code: string): Promise<JobOutcome> => {
    const result = await fail(ctx.db, job.id, { code, now: ctx.clock.now(), workerId, attempt, dead: true });
    if (result === null) return { status: 'lost' };
    log.error('job dead', { code });
    return { status: 'dead', code };
  };

  // A row written by a newer release can name a kind this build does not know.
  const registry: Partial<Record<JobKind, JobHandler>> = jobHandlers;
  const handler = options.handlers?.[job.kind] ?? registry[job.kind];
  if (handler === undefined) return bury(JOB_ERROR.unknownKind);

  // The row could have been written by an older release or by hand: never trust it.
  const payload = JOB_PAYLOAD_SCHEMAS[job.kind].safeParse(job.payload);
  if (!payload.success) return bury(JOB_ERROR.invalidPayload);

  const timeoutMs = options.timeoutMs ?? JOB_TIMEOUT_MS[job.kind];
  let result: void | { retryAt: Date };
  try {
    result = await runWithTimeout(handler, ctx, payload.data, job, timeoutMs, options.signal);
  } catch (error) {
    const code = failureCode(error);
    if (NON_RETRYABLE_CODES.has(code)) return bury(code);
    const now = ctx.clock.now();
    const retryAt = new Date(now.getTime() + backoffDelayMs(job.attempts, options.random));
    const status = await fail(ctx.db, job.id, { code, now, workerId, attempt, retryAt });
    if (status === null) return { status: 'lost' };
    if (status === 'dead') {
      log.error('job dead', { code });
      return { status: 'dead', code };
    }
    log.warn('job failed, will retry', { code });
    return { status: 'retry', code, retryAt };
  }

  if (result !== undefined) {
    const moved = await reschedule(ctx, job, result.retryAt);
    if (!moved) return { status: 'lost' };
    log.debug('job rescheduled');
    return { status: 'rescheduled', retryAt: result.retryAt };
  }
  const done = await complete(ctx.db, job.id, { now: ctx.clock.now(), workerId, attempt });
  if (!done) return { status: 'lost' };
  log.debug('job succeeded');
  return { status: 'succeeded' };
}

let localWorkerSeq = 0;

function normalise(options: RunJobOptions | JobKind | undefined): RunJobOptions {
  if (options === undefined) return {};
  return typeof options === 'string' ? { kinds: [options] } : options;
}

/**
 * Claims one due job (by the injected clock) and runs it to its recorded result. Returns false when
 * nothing was due. For tests and single-step tools; the worker claims in batches itself.
 */
export async function runOneJob(ctx: AppContext, options?: RunJobOptions | JobKind): Promise<boolean> {
  const opts = normalise(options);
  localWorkerSeq += 1;
  const claimed = await claimWithExpired(ctx.db, {
    workerId: opts.workerId ?? `inline-${localWorkerSeq}`,
    now: ctx.clock.now(),
    limit: 1,
    leaseMs: opts.leaseMs ?? DEFAULT_JOB_LEASE_MS,
    ...(opts.kinds === undefined ? {} : { kinds: opts.kinds }),
  });
  reportExpiredJobs(ctx, claimed.expired);
  const [job] = claimed.jobs;
  if (job === undefined) return false;
  await processClaimedJob(ctx, job, opts);
  return true;
}

/**
 * Runs due jobs one after the other until none is due, including jobs enqueued by the jobs it ran.
 * Jobs scheduled for later (retries, reschedules) stay queued: advance the clock and call again.
 * Returns how many runs happened; throws after `max` runs (default 500) so a loop cannot hang a test.
 */
export async function runJobsUntilIdle(
  ctx: AppContext,
  options?: (RunJobOptions & { max?: number }) | JobKind,
): Promise<number> {
  const opts: RunJobOptions & { max?: number } = normalise(options);
  const max = opts.max ?? 500;
  let ran = 0;
  while (await runOneJob(ctx, opts)) {
    ran += 1;
    if (ran >= max) throw new Error(`runJobsUntilIdle: still busy after ${max} jobs`);
  }
  return ran;
}
