// The durable job queue: the only code that changes the lifecycle columns of `jobs`.
//
// Time is always a parameter (`now`), never the database clock, so tests drive the queue with a fake
// clock and every worker agrees with the application about what "due" and "expired" mean.
// Every function takes `db: Db`, so `enqueue` can run inside the transaction of the state change that
// needs the background work.
import type { JobKind, QueueJob, QueueJobStatus } from '@jaa/contracts';
import { QUEUE_JOB_STATUSES } from '@jaa/contracts/enums';
import { and, asc, count, desc, eq, gte, inArray, lt, lte, min, or, sql } from 'drizzle-orm';

import type { Db } from './client';
import { ACTIVE_JOB_STATUSES, jobs } from './schema';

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
  /** false: an unfinished job with the same dedupe key already existed; `id` is that job. */
  readonly created: boolean;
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

export interface CompleteOptions {
  readonly now: Date;
  /** When given, only the worker that holds the claim can complete the job. */
  readonly workerId?: string;
}

export type FailOptions = {
  /** An error CODE. Anything that does not look like one is stored as `unknown_error`. */
  readonly code: string;
  readonly now: Date;
  /** When given, only the worker that holds the claim can fail the job. */
  readonly workerId?: string;
} & ({ readonly retryAt: Date } | { readonly dead: true });

export interface ExtendLeaseOptions {
  readonly workerId: string;
  readonly now: Date;
  readonly leaseMs: number;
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

function ownedBy(id: string, workerId: string | undefined) {
  return and(
    eq(jobs.id, id),
    eq(jobs.status, 'running'),
    workerId === undefined ? undefined : eq(jobs.lockedBy, workerId),
  );
}

/**
 * Adds a job. With a `dedupeKey`, a second enqueue while the first job is still queued or running
 * changes nothing and returns the existing job's id.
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
    return { id: row.id, created: true };
  }

  // The holder of the key can finish between the insert and the lookup; then the insert is retried.
  for (let attempt = 0; attempt < ENQUEUE_DEDUPE_TRIES; attempt += 1) {
    const [inserted] = await db
      .insert(jobs)
      .values(values)
      .onConflictDoNothing({
        target: jobs.dedupeKey,
        // The unique index is partial: the conflict target must repeat its predicate.
        where: inArray(jobs.status, ACTIVE_JOB_STATUSES),
      })
      .returning({ id: jobs.id });
    if (inserted !== undefined) return { id: inserted.id, created: true };

    const [existing] = await db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.dedupeKey, dedupeKey), inArray(jobs.status, ACTIVE_JOB_STATUSES)))
      .limit(1);
    if (existing !== undefined) return { id: existing.id, created: false };
  }
  throw new Error('enqueue: could not resolve the dedupe key');
}

/**
 * Marks `dead` every running job whose lease has expired on its last allowed attempt. Without this a
 * job that kills its worker every time would be re-claimed forever and keep its dedupe key occupied.
 * `claim` calls it; it is exported so a sweep can call it too and act on the returned rows.
 */
export async function expireExhausted(db: Db, options: { readonly now: Date }): Promise<JobRow[]> {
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
      ),
    )
    .returning();
}

/**
 * Claims up to `limit` due jobs for `workerId`: queued jobs whose `run_at` has come, and running jobs
 * whose lease has expired (their worker is presumed dead, which is why handlers must be safe to run
 * twice). Highest priority first, then oldest `run_at`. The claim is one statement with
 * `FOR UPDATE SKIP LOCKED`, so concurrent workers never get the same job. `attempts` is incremented.
 */
export async function claim(db: Db, options: ClaimOptions): Promise<JobRow[]> {
  const { workerId, now, limit, leaseMs, kinds } = options;
  if (limit <= 0 || kinds?.length === 0) return [];

  await expireExhausted(db, { now });

  const claimable = db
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
    .for('update', { skipLocked: true });

  const claimed = await db
    .update(jobs)
    .set({
      status: 'running',
      lockedBy: workerId,
      lockedUntil: new Date(now.getTime() + leaseMs),
      attempts: sql`${jobs.attempts} + 1`,
      updatedAt: now,
    })
    .where(inArray(jobs.id, claimable))
    .returning();

  // RETURNING has no order: hand the jobs back in the order they were chosen.
  return claimed.sort(
    (a, b) =>
      b.priority - a.priority ||
      a.runAt.getTime() - b.runAt.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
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
    .where(ownedBy(id, options.workerId))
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
  const release = { lastError, lockedBy: null, lockedUntil: null, updatedAt: options.now };

  if ('retryAt' in options) {
    const retried = await db
      .update(jobs)
      .set({ ...release, status: 'queued', runAt: options.retryAt })
      .where(and(ownedBy(id, options.workerId), lt(jobs.attempts, jobs.maxAttempts)))
      .returning({ id: jobs.id });
    if (retried.length > 0) return 'queued';
  }

  const buried = await db
    .update(jobs)
    .set({ ...release, status: 'dead', finishedAt: options.now })
    .where(ownedBy(id, options.workerId))
    .returning({ id: jobs.id });
  return buried.length > 0 ? 'dead' : null;
}

/** Pushes the lease of a job this worker still holds to `now + leaseMs`. False = the claim is lost: stop working on it. */
export async function extendLease(db: Db, id: string, options: ExtendLeaseOptions): Promise<boolean> {
  const rows = await db
    .update(jobs)
    .set({ lockedUntil: new Date(options.now.getTime() + options.leaseMs), updatedAt: options.now })
    .where(ownedBy(id, options.workerId))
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

/** Retention: deletes finished (succeeded, failed, dead) jobs that finished before `before`. Returns how many. */
export async function purgeFinished(db: Db, options: { readonly before: Date }): Promise<number> {
  const rows = await db
    .delete(jobs)
    .where(and(inArray(jobs.status, FINISHED_JOB_STATUSES), lt(jobs.finishedAt, options.before)))
    .returning({ id: jobs.id });
  return rows.length;
}
