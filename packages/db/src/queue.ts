// The durable job queue: the only code that changes the lifecycle columns of `jobs`
// (status, run_at, attempts, locked_by, locked_until, finished_at). Every way a claim can end has a
// function here: `complete`, `fail` (retry or dead) and `release` (run again later, attempt given back).
//
// Time is always a parameter (`now`), never the database clock, so tests drive the queue with a fake
// clock and every worker agrees with the application about what "due" and "expired" mean.
// Every function takes `db: Db`, so `enqueue` can run inside the transaction of the state change that
// needs the background work.
//
// A claim is identified by the job id, the worker id (`locked_by`) and the attempt number it was
// claimed with (`attempts`). Report a result with all three (`workerId`, `attempt`): a worker whose
// lease expired and whose job was claimed again must not be able to complete, fail or release the
// newer claim.
import type { JobKind, QueueJob, QueueJobStatus } from '@jaa/contracts';
import { QUEUE_JOB_STATUSES } from '@jaa/contracts/enums';
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, min, or, sql } from 'drizzle-orm';

import type { Db } from './client';
import { ACTIVE_JOB_STATUSES, jobs } from './schema';
import { literalList } from './schema/columns';

export type JobRow = typeof jobs.$inferSelect;

export const DEFAULT_MAX_ATTEMPTS = 5;

/** `last_error` of a job whose lease expired on its last allowed attempt (the worker died every time). */
export const LEASE_EXPIRED_ERROR = 'lease_expired';

export type EnqueueInput = QueueJob & {
  /** Earliest time the job may run. Defaults to `now`. */
  runAt?: Date;
  /** While an unfinished (queued or running) job holds this key, enqueueing it again is a no-op. */
  dedupeKey?: string;
  /** Default 5. */
  maxAttempts?: number;
  /** Higher runs first. Default 0. */
  priority?: number;
};

export interface EnqueueResult {
  readonly id: string;
  /** false: an unfinished job of the same kind with the same dedupe key already existed; `id` is that job. */
  readonly created: boolean;
  /**
   * The status of job `id` when this call returned: `queued` for a new job; for an existing holder of
   * the dedupe key `queued` or `running`. `running` means that job has ALREADY STARTED and may have
   * read the state as it was before the caller's change: if the change must be processed, enqueue a
   * follow-up (a later `runAt`, or another key), because nothing else will run after it.
   */
  readonly status: (typeof ACTIVE_JOB_STATUSES)[number];
}

export interface ClaimOptions {
  readonly workerId: string;
  readonly now: Date;
  readonly limit: number;
  /** How long the claim is valid. A handler that needs longer calls `extendLease`. */
  readonly leaseMs: number;
  /** Only claim these kinds. Omit for all kinds. */
  readonly kinds?: readonly JobKind[];
}

export interface ClaimResult {
  /** The jobs this worker now holds, in the order they were chosen. */
  readonly jobs: JobRow[];
  /**
   * Jobs this call has just marked `dead` because their lease expired on their last allowed attempt
   * (`last_error` = `lease_expired`): the worker died or hung every time. Nobody ran a handler for
   * them and no later call returns them again, so the caller MUST send them through the same
   * "job is dead" path it uses after `fail()` (log, metric, and the per-kind clean-up that moves the
   * application or the CV out of its in-flight state).
   */
  readonly expired: JobRow[];
}

/** Identifies one claim. Always pass both: without them a result is applied to whoever holds the job now. */
interface ClaimGuard {
  /**
   * The worker that claimed the job (`JobRow.lockedBy` of the claimed row). Optional for backward
   * compatibility only: without it the call acts on ANY running claim of the job, including one that
   * another worker took after this worker's lease expired.
   */
  readonly workerId?: string;
  /**
   * The attempt number the job was claimed with (`JobRow.attempts` of the claimed row). A fencing
   * token: a report that belongs to an earlier claim is rejected even when the same worker id holds
   * the job again.
   */
  readonly attempt?: number;
}

export interface CompleteOptions extends ClaimGuard {
  readonly now: Date;
}

export type FailOptions = ClaimGuard & {
  /** An error CODE. Anything that does not look like one is stored as `unknown_error`. */
  readonly code: string;
  readonly now: Date;
} & ({ readonly retryAt: Date } | { readonly dead: true });

export interface ReleaseOptions {
  readonly now: Date;
  /** When the job may run again. */
  readonly runAt: Date;
  /** The worker that claimed the job (`JobRow.lockedBy`). */
  readonly workerId: string;
  /** The attempt number the job was claimed with (`JobRow.attempts`). See `ClaimGuard.attempt`. */
  readonly attempt?: number;
}

export interface ExtendLeaseOptions {
  readonly workerId: string;
  readonly now: Date;
  readonly leaseMs: number;
  /** The attempt number the job was claimed with (`JobRow.attempts`). See `ClaimGuard.attempt`. */
  readonly attempt?: number;
}

const ERROR_CODE = /^[A-Za-z0-9_.:-]{1,100}$/;
const UNKNOWN_ERROR = 'unknown_error';
const ENQUEUE_DEDUPE_TRIES = 3;

const FINISHED_JOB_STATUSES = QUEUE_JOB_STATUSES.filter(
  (status) => !(ACTIVE_JOB_STATUSES as readonly QueueJobStatus[]).includes(status),
);

// `last_error` is shown in operator tooling and logs: a message could carry SQL parameters or PII.
function safeErrorCode(code: string): string {
  return ERROR_CODE.test(code) ? code : UNKNOWN_ERROR;
}

function ownedBy(id: string, guard: ClaimGuard) {
  return and(
    eq(jobs.id, id),
    eq(jobs.status, 'running'),
    guard.workerId === undefined ? undefined : eq(jobs.lockedBy, guard.workerId),
    guard.attempt === undefined ? undefined : eq(jobs.attempts, guard.attempt),
  );
}

// The predicate of the partial unique index `jobs_dedupe_key_uq`, as LITERALS. As bound parameters
// PostgreSQL could match it to the index only while the statement is planned with its parameter values;
// a generic plan (a named prepared statement) fails with "no unique or exclusion constraint matching".
const HOLDS_DEDUPE_KEY = sql`${jobs.status} in (${literalList(ACTIVE_JOB_STATUSES)})`;

/**
 * Adds a job. With a `dedupeKey`, a second enqueue of the same kind while the first job is still
 * queued or running changes nothing and returns the existing job's id and status (see
 * `EnqueueResult.status` for what a `running` holder means). Keys are per kind.
 */
export async function enqueue(db: Db, job: EnqueueInput, now: Date): Promise<EnqueueResult> {
  const values: typeof jobs.$inferInsert = {
    kind: job.kind,
    payload: job.payload,
    runAt: job.runAt ?? now,
    priority: job.priority ?? 0,
    maxAttempts: job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    dedupeKey: job.dedupeKey ?? null,
    createdAt: now,
    updatedAt: now,
  };

  const dedupeKey = job.dedupeKey;
  if (dedupeKey === undefined) {
    const [row] = await db.insert(jobs).values(values).returning({ id: jobs.id });
    if (row === undefined) throw new Error('enqueue: insert returned no row');
    return { id: row.id, created: true, status: 'queued' };
  }

  // The holder of the key can finish between the insert and the lookup; then the insert is retried.
  for (let attempt = 0; attempt < ENQUEUE_DEDUPE_TRIES; attempt += 1) {
    const [inserted] = await db
      .insert(jobs)
      .values(values)
      .onConflictDoNothing({
        target: [jobs.kind, jobs.dedupeKey],
        // The unique index is partial: the conflict target must repeat its predicate.
        where: HOLDS_DEDUPE_KEY,
      })
      .returning({ id: jobs.id });
    if (inserted !== undefined) return { id: inserted.id, created: true, status: 'queued' };

    const [existing] = await db
      .select({ id: jobs.id, status: jobs.status })
      .from(jobs)
      .where(
        and(
          eq(jobs.kind, job.kind),
          eq(jobs.dedupeKey, dedupeKey),
          inArray(jobs.status, ACTIVE_JOB_STATUSES),
        ),
      )
      .limit(1);
    if (existing !== undefined) {
      return {
        id: existing.id,
        created: false,
        status: existing.status === 'running' ? 'running' : 'queued',
      };
    }
  }
  throw new Error('enqueue: could not resolve the dedupe key');
}

/**
 * Marks `dead` every running job whose lease has expired on its last allowed attempt, and returns
 * those rows. Without this a job that kills its worker every time would be re-claimed forever and keep
 * its dedupe key occupied. Each row is returned exactly ONCE, by the call that buried it: the caller
 * owns the "job is dead" follow-up for them. `claimWithExpired` calls this on every poll and hands the
 * rows on.
 */
export async function expireExhausted(
  db: Db,
  options: { readonly now: Date; readonly kinds?: readonly JobKind[] },
): Promise<JobRow[]> {
  if (options.kinds?.length === 0) return [];
  return db
    .update(jobs)
    .set({
      status: 'dead',
      lastError: LEASE_EXPIRED_ERROR,
      finishedAt: options.now,
      lockedBy: null,
      lockedUntil: null,
      updatedAt: options.now,
    })
    .where(
      and(
        eq(jobs.status, 'running'),
        lt(jobs.lockedUntil, options.now),
        gte(jobs.attempts, jobs.maxAttempts),
        options.kinds === undefined ? undefined : inArray(jobs.kind, [...options.kinds]),
      ),
    )
    .returning();
}

/**
 * Claims up to `limit` due jobs for `workerId`: queued jobs whose `run_at` has come, and running jobs
 * whose lease has expired (their worker is presumed dead, which is why handlers must be safe to run
 * twice). Highest priority first, then oldest `run_at`. `FOR UPDATE SKIP LOCKED` makes concurrent
 * workers pass over each other's candidates, so no job is ever handed out twice. `attempts` is
 * incremented.
 *
 * Before claiming, running jobs whose lease expired on their LAST attempt are marked `dead` (of the
 * claimed kinds only) and returned as `expired`: see `ClaimResult.expired`.
 */
export async function claimWithExpired(db: Db, options: ClaimOptions): Promise<ClaimResult> {
  const { workerId, now, limit, leaseMs, kinds } = options;
  if (limit <= 0 || kinds?.length === 0) return { jobs: [], expired: [] };

  const expired = await expireExhausted(db, { now, ...(kinds === undefined ? {} : { kinds }) });

  // The selection is a CTE on purpose. As a plain `WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP
  // LOCKED)` the planner is free to run the subquery once per outer row; rows this statement has
  // already updated are then skipped by the row lock and the LIMIT moves on to the next candidates,
  // so one call could return more than `limit` jobs. A CTE that locks rows is never inlined: it runs
  // exactly once, whatever the plan.
  const picked = db.$with('picked').as(
    db
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          or(
            and(eq(jobs.status, 'queued'), lte(jobs.runAt, now)),
            and(eq(jobs.status, 'running'), lt(jobs.lockedUntil, now), lt(jobs.attempts, jobs.maxAttempts)),
          ),
          kinds === undefined ? undefined : inArray(jobs.kind, [...kinds]),
        ),
      )
      .orderBy(desc(jobs.priority), asc(jobs.runAt), asc(jobs.createdAt), asc(jobs.id))
      .limit(limit)
      .for('update', { skipLocked: true }),
  );

  const claimed = await db
    .with(picked)
    .update(jobs)
    .set({
      status: 'running',
      lockedBy: workerId,
      lockedUntil: new Date(now.getTime() + leaseMs),
      // Never past the maximum (CHECK jobs_attempts_ck): one hand-edited row must not make every
      // claim of every worker fail.
      attempts: sql`least(${jobs.attempts} + 1, ${jobs.maxAttempts})`,
      updatedAt: now,
    })
    .where(inArray(jobs.id, db.select({ id: picked.id }).from(picked)))
    .returning();

  // RETURNING has no order: hand the jobs back in the order they were chosen.
  claimed.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.runAt.getTime() - b.runAt.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return { jobs: claimed, expired };
}

/**
 * `claimWithExpired` without the `expired` rows. Kept for callers that only need the jobs (tests,
 * single-step tools). A worker loop must use `claimWithExpired`: this function buries exhausted jobs
 * too and then DROPS them, so nothing would ever clean up after them.
 */
export async function claim(db: Db, options: ClaimOptions): Promise<JobRow[]> {
  return (await claimWithExpired(db, options)).jobs;
}

/**
 * Marks a running job `succeeded`. Returns false (and changes nothing) when the job is not running or
 * is claimed by another worker, so completing twice is harmless.
 */
export async function complete(db: Db, id: string, options: CompleteOptions): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({
      status: 'succeeded',
      finishedAt: options.now,
      lockedBy: null,
      lockedUntil: null,
      updatedAt: options.now,
    })
    .where(ownedBy(id, options))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/**
 * Records a failed run. `retryAt` puts the job back in the queue for that time, unless it has used
 * all its attempts: then, and with `dead: true`, it becomes `dead`. Returns the resulting status, or
 * null when the job is not running (or is claimed by another worker) and nothing changed.
 */
export async function fail(db: Db, id: string, options: FailOptions): Promise<'queued' | 'dead' | null> {
  const lastError = safeErrorCode(options.code);
  const unlocked = { lastError, lockedBy: null, lockedUntil: null, updatedAt: options.now };

  if ('retryAt' in options) {
    const retried = await db
      .update(jobs)
      .set({ ...unlocked, status: 'queued', runAt: options.retryAt })
      .where(and(ownedBy(id, options), lt(jobs.attempts, jobs.maxAttempts)))
      .returning({ id: jobs.id });
    if (retried.length > 0) return 'queued';
  }

  const buried = await db
    .update(jobs)
    .set({ ...unlocked, status: 'dead', finishedAt: options.now })
    .where(ownedBy(id, options))
    .returning({ id: jobs.id });
  return buried.length > 0 ? 'dead' : null;
}

/**
 * Puts a job this worker holds back in the queue for `runAt` WITHOUT counting a failure: the attempt
 * is given back, `last_error` is left alone. For a handler that finishes without doing its work and
 * wants to try later (a paused run, a daily cap): `fail()` would burn an attempt each time and bury
 * the job after `max_attempts` waits. Returns false (and changes nothing) when the claim is lost.
 */
export async function release(db: Db, id: string, options: ReleaseOptions): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({
      status: 'queued',
      runAt: options.runAt,
      attempts: sql`greatest(${jobs.attempts} - 1, 0)`,
      lockedBy: null,
      lockedUntil: null,
      updatedAt: options.now,
    })
    .where(ownedBy(id, options))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/** Pushes the lease of a job this worker still holds to `now + leaseMs`. False = the claim is lost: stop working on it. */
export async function extendLease(db: Db, id: string, options: ExtendLeaseOptions): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({ lockedUntil: new Date(options.now.getTime() + options.leaseMs), updatedAt: options.now })
    .where(ownedBy(id, options))
    .returning({ id: jobs.id });
  return rows.length > 0;
}

/** Number of jobs per status (every status present, zero when there are none). */
export async function countByStatus(
  db: Db,
  options: { readonly kinds?: readonly JobKind[] } = {},
): Promise<Record<QueueJobStatus, number>> {
  const counts: Record<QueueJobStatus, number> = { queued: 0, running: 0, succeeded: 0, failed: 0, dead: 0 };
  if (options.kinds?.length === 0) return counts;
  const rows = await db
    .select({ status: jobs.status, total: count() })
    .from(jobs)
    .where(options.kinds === undefined ? undefined : inArray(jobs.kind, [...options.kinds]))
    .groupBy(jobs.status);
  for (const row of rows) counts[row.status] = row.total;
  return counts;
}

/** The earliest `run_at` among queued jobs (null when nothing is queued): `now - result` is the queue lag. */
export async function oldestQueuedAt(db: Db): Promise<Date | null> {
  const [row] = await db
    .select({ at: min(jobs.runAt) })
    .from(jobs)
    .where(eq(jobs.status, 'queued'));
  return row?.at ?? null;
}

/**
 * Retention: deletes finished (succeeded, failed, dead) jobs that finished before `before`. Returns
 * how many. A finished row without `finished_at` (only a statement outside this module can write one)
 * is judged by `updated_at`, so it cannot stay for ever.
 */
export async function purgeFinished(db: Db, options: { readonly before: Date }): Promise<number> {
  const rows = await db
    .delete(jobs)
    .where(
      and(
        inArray(jobs.status, FINISHED_JOB_STATUSES),
        or(
          lt(jobs.finishedAt, options.before),
          and(isNull(jobs.finishedAt), lt(jobs.updatedAt, options.before)),
        ),
      ),
    )
    .returning({ id: jobs.id });
  return rows.length;
}
