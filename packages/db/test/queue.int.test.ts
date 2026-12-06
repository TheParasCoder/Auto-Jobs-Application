import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  claim,
  claimWithExpired,
  complete,
  countByStatus,
  type Db,
  enqueue,
  expireExhausted,
  extendLease,
  fail,
  isCheckViolation,
  type JobRow,
  jobs,
  oldestQueuedAt,
  purgeFinished,
  release,
} from '../src/index';
import { createTestDb, type TestDb, truncateAll } from '../src/testing';
import { at, MINUTE, rejection, SECOND, T0 } from './factories';

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await truncateAll(db);
});

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LEASE = 30 * SECOND;

function sweep(extra: { runAt?: Date; priority?: number; dedupeKey?: string; maxAttempts?: number } = {}) {
  return { kind: 'maintenance.sweep' as const, payload: {}, ...extra };
}

async function load(id: string): Promise<JobRow> {
  const [row] = await db.select().from(jobs).where(eq(jobs.id, id));
  if (row === undefined) throw new Error('job not found');
  return row;
}

async function claimOne(now: Date, workerId = 'worker-1'): Promise<JobRow> {
  const [row] = await claim(db, { workerId, now, limit: 1, leaseMs: LEASE });
  if (row === undefined) throw new Error('nothing to claim');
  return row;
}

describe('enqueue', () => {
  it('stores the job with the caller’s clock and defaults', async () => {
    const { id, created } = await enqueue(db, { kind: 'cv.process', payload: { cvAssetId: UUID(1) } }, T0);
    expect(created).toBe(true);
    expect(await load(id)).toMatchObject({
      kind: 'cv.process',
      payload: { cvAssetId: UUID(1) },
      status: 'queued',
      priority: 0,
      attempts: 0,
      maxAttempts: 5,
      runAt: T0,
      createdAt: T0,
      updatedAt: T0,
      lockedBy: null,
      lockedUntil: null,
      dedupeKey: null,
      lastError: null,
      finishedAt: null,
    });

    const later = await enqueue(db, sweep({ runAt: at(MINUTE), priority: 7, maxAttempts: 2 }), T0);
    expect(await load(later.id)).toMatchObject({ runAt: at(MINUTE), priority: 7, maxAttempts: 2 });
  });

  it('a dedupe key makes a second enqueue a no-op that returns the existing job', async () => {
    const first = await enqueue(db, sweep({ dedupeKey: 'maintenance.sweep' }), T0);
    const second = await enqueue(db, sweep({ dedupeKey: 'maintenance.sweep', priority: 9 }), at(SECOND));
    expect(first).toEqual({ id: first.id, created: true, status: 'queued' });
    expect(second).toEqual({ id: first.id, created: false, status: 'queued' });
    expect(await db.$count(jobs)).toBe(1);
    expect((await load(first.id)).priority).toBe(0);

    // Still held while the job is running, and the caller is told that it has already started.
    await claimOne(at(SECOND));
    expect(await enqueue(db, sweep({ dedupeKey: 'maintenance.sweep' }), at(2 * SECOND))).toEqual({
      id: first.id,
      created: false,
      status: 'running',
    });
    // ... and free again once it has finished.
    await complete(db, first.id, { now: at(3 * SECOND) });
    const third = await enqueue(db, sweep({ dedupeKey: 'maintenance.sweep' }), at(4 * SECOND));
    expect(third.created).toBe(true);
    expect(third.id).not.toBe(first.id);

    // Other keys and jobs without a key are independent.
    expect((await enqueue(db, sweep({ dedupeKey: 'other' }), T0)).created).toBe(true);
    expect((await enqueue(db, sweep(), T0)).created).toBe(true);
    expect((await enqueue(db, sweep(), T0)).created).toBe(true);
    expect(await db.$count(jobs)).toBe(5);
  });

  it('dedupe keys are per kind', async () => {
    const key = 'same-key';
    const sweepJob = await enqueue(db, sweep({ dedupeKey: key }), T0);
    const purge = await enqueue(db, { kind: 'storage.purge', payload: { keys: [] }, dedupeKey: key }, T0);
    expect(purge.created).toBe(true);
    expect(purge.id).not.toBe(sweepJob.id);
    // Each kind still dedupes against itself.
    expect(await enqueue(db, sweep({ dedupeKey: key }), T0)).toMatchObject({
      id: sweepJob.id,
      created: false,
    });
    expect(
      await enqueue(db, { kind: 'storage.purge', payload: { keys: [] }, dedupeKey: key }, T0),
    ).toMatchObject({ id: purge.id, created: false });
    expect(await db.$count(jobs)).toBe(2);
  });

  it('dedupe does not depend on the statement being planned with its parameter values', async () => {
    // A generic plan sees no parameter values. The conflict target of the partial unique index must
    // therefore spell its predicate with literals, or PostgreSQL finds no matching index (42P10).
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local plan_cache_mode = force_generic_plan`);
      const first = await enqueue(tx, sweep({ dedupeKey: 'generic' }), T0);
      expect(await enqueue(tx, sweep({ dedupeKey: 'generic' }), T0)).toMatchObject({
        id: first.id,
        created: false,
      });
    });
    expect(await db.$count(jobs)).toBe(1);
  });

  it('works inside a transaction and rolls back with it', async () => {
    await db
      .transaction(async (tx) => {
        await enqueue(tx, sweep({ dedupeKey: 'in-tx' }), T0);
        expect(await enqueue(tx, sweep({ dedupeKey: 'in-tx' }), T0)).toMatchObject({ created: false });
        throw new Error('rollback');
      })
      .catch(() => undefined);
    expect(await db.$count(jobs)).toBe(0);
  });
});

describe('claim', () => {
  it('orders by priority, then by run_at, and takes only due jobs', async () => {
    const lowOld = await enqueue(db, sweep({ runAt: at(-3 * MINUTE) }), T0);
    const lowNew = await enqueue(db, sweep({ runAt: at(-1 * MINUTE) }), T0);
    const highNew = await enqueue(db, sweep({ runAt: at(-1 * MINUTE), priority: 10 }), T0);
    const highOld = await enqueue(db, sweep({ runAt: at(-2 * MINUTE), priority: 10 }), T0);
    const future = await enqueue(db, sweep({ runAt: at(MINUTE), priority: 100 }), T0);

    const leaseMs = 10 * MINUTE;
    const firstBatch = await claim(db, { workerId: 'w', now: T0, limit: 3, leaseMs });
    expect(firstBatch.map((job) => job.id)).toEqual([highOld.id, highNew.id, lowOld.id]);
    const secondBatch = await claim(db, { workerId: 'w', now: T0, limit: 3, leaseMs });
    expect(secondBatch.map((job) => job.id)).toEqual([lowNew.id]);
    expect(await claim(db, { workerId: 'w', now: T0, limit: 3, leaseMs })).toEqual([]);
    expect(await claim(db, { workerId: 'w', now: at(MINUTE - 1), limit: 3, leaseMs })).toEqual([]);

    // Due exactly at run_at.
    const due = await claim(db, { workerId: 'w', now: at(MINUTE), limit: 3, leaseMs });
    expect(due.map((job) => job.id)).toEqual([future.id]);
  });

  it('marks the job running for the worker, with a lease, and increments attempts', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    const job = await claimOne(at(SECOND), 'worker-7');
    expect(job).toMatchObject({
      id,
      status: 'running',
      lockedBy: 'worker-7',
      lockedUntil: at(SECOND + LEASE),
      attempts: 1,
      updatedAt: at(SECOND),
    });
    expect(await load(id)).toEqual(job);
  });

  it('a claimed job is not claimable again before its lease expires, and is afterwards', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    await claimOne(T0, 'worker-1');

    for (const now of [T0, at(LEASE - 1), at(LEASE)]) {
      expect(await claim(db, { workerId: 'worker-2', now, limit: 5, leaseMs: LEASE })).toEqual([]);
    }

    const [reclaimed] = await claim(db, {
      workerId: 'worker-2',
      now: at(LEASE + 1),
      limit: 5,
      leaseMs: LEASE,
    });
    expect(reclaimed).toMatchObject({
      id,
      status: 'running',
      lockedBy: 'worker-2',
      attempts: 2,
      lockedUntil: at(LEASE + 1 + LEASE),
    });

    // The first worker has lost the job: it can neither finish nor fail nor extend it.
    expect(await complete(db, id, { now: at(LEASE + 2), workerId: 'worker-1' })).toBe(false);
    expect(
      await fail(db, id, { now: at(LEASE + 2), workerId: 'worker-1', code: 'x', dead: true }),
    ).toBeNull();
    expect(await extendLease(db, id, { now: at(LEASE + 2), workerId: 'worker-1', leaseMs: LEASE })).toBe(
      false,
    );
    expect((await load(id)).status).toBe('running');
    expect(await complete(db, id, { now: at(LEASE + 3), workerId: 'worker-2' })).toBe(true);
  });

  it('filters by kind and respects the limit', async () => {
    await enqueue(db, { kind: 'cv.process', payload: { cvAssetId: UUID(1) } }, T0);
    await enqueue(db, { kind: 'feed.refresh', payload: { boardId: UUID(2) } }, T0);
    await enqueue(db, { kind: 'feed.refresh', payload: { boardId: UUID(3) } }, T0);

    expect(await claim(db, { workerId: 'w', now: T0, limit: 0, leaseMs: LEASE })).toEqual([]);
    expect(await claim(db, { workerId: 'w', now: T0, limit: 5, leaseMs: LEASE, kinds: [] })).toEqual([]);
    const feeds = await claim(db, {
      workerId: 'w',
      now: T0,
      limit: 1,
      leaseMs: LEASE,
      kinds: ['feed.refresh'],
    });
    expect(feeds.map((job) => job.kind)).toEqual(['feed.refresh']);
    const rest = await claim(db, {
      workerId: 'w',
      now: T0,
      limit: 5,
      leaseMs: LEASE,
      kinds: ['feed.refresh'],
    });
    expect(rest.map((job) => job.kind)).toEqual(['feed.refresh']);
    const others = await claim(db, { workerId: 'w', now: T0, limit: 5, leaseMs: LEASE });
    expect(others.map((job) => job.kind)).toEqual(['cv.process']);
  });

  it('a job whose lease expires on its last attempt becomes dead instead of looping forever', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 2, dedupeKey: 'poison' }), T0);
    await claimOne(T0); // attempt 1, worker dies
    await claimOne(at(LEASE + 1)); // attempt 2, worker dies again
    expect((await load(id)).attempts).toBe(2);

    const now = at(3 * LEASE);
    expect(await claim(db, { workerId: 'w', now, limit: 5, leaseMs: LEASE })).toEqual([]);
    expect(await load(id)).toMatchObject({
      status: 'dead',
      attempts: 2,
      lastError: 'lease_expired',
      finishedAt: now,
      lockedBy: null,
      lockedUntil: null,
    });
    // Its dedupe key is free again.
    expect((await enqueue(db, sweep({ dedupeKey: 'poison' }), now)).created).toBe(true);
    expect(await expireExhausted(db, { now })).toEqual([]);
  });

  it('claimWithExpired hands the buried jobs to the caller, exactly once', async () => {
    const poison = await enqueue(db, sweep({ maxAttempts: 1, priority: 5 }), T0);
    const healthy = await enqueue(db, sweep(), T0);
    await claimOne(T0); // the poison job (higher priority): its only attempt, and the worker dies

    const now = at(LEASE + 1);
    const result = await claimWithExpired(db, { workerId: 'w', now, limit: 5, leaseMs: LEASE });
    expect(result.jobs.map((job) => job.id)).toEqual([healthy.id]);
    expect(result.expired).toHaveLength(1);
    expect(result.expired[0]).toMatchObject({
      id: poison.id,
      kind: 'maintenance.sweep',
      status: 'dead',
      lastError: 'lease_expired',
      finishedAt: now,
    });

    // Nobody is told twice.
    const again = await claimWithExpired(db, { workerId: 'w', now: at(2 * LEASE), limit: 5, leaseMs: LEASE });
    expect(again).toEqual({ jobs: [], expired: [] });
  });

  it('a worker restricted to some kinds only buries jobs of those kinds', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 1 }), T0);
    await claimOne(T0);
    const now = at(LEASE + 1);

    const other = await claimWithExpired(db, {
      workerId: 'w',
      now,
      limit: 5,
      leaseMs: LEASE,
      kinds: ['cv.process'],
    });
    expect(other).toEqual({ jobs: [], expired: [] });
    expect((await load(id)).status).toBe('running');

    const own = await claimWithExpired(db, {
      workerId: 'w',
      now,
      limit: 5,
      leaseMs: LEASE,
      kinds: ['maintenance.sweep'],
    });
    expect(own.expired.map((job) => job.id)).toEqual([id]);
  });

  it('never returns more jobs than the limit, whatever plan the server picks', async () => {
    for (let index = 0; index < 12; index += 1) await enqueue(db, sweep(), T0);
    await db.transaction(async (tx) => {
      // With these off the planner is left with a nested loop that runs an inline
      // `IN (SELECT ... LIMIT n FOR UPDATE SKIP LOCKED)` once per outer row: the old form of the
      // claim returned 3 jobs for limit 2 here.
      for (const setting of [
        'enable_hashjoin',
        'enable_mergejoin',
        'enable_material',
        'enable_hashagg',
        'enable_sort',
      ]) {
        await tx.execute(sql.raw(`set local ${setting} = off`));
      }
      const batch = await claim(tx, { workerId: 'w', now: T0, limit: 2, leaseMs: LEASE });
      expect(batch).toHaveLength(2);
    });
    expect(await countByStatus(db)).toMatchObject({ queued: 10, running: 2 });
  });
});

describe('release', () => {
  it('puts the job back for later and gives the attempt back', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 2 }), T0);
    // More waits than max_attempts: a paused run must not bury its job.
    for (let round = 0; round < 5; round += 1) {
      const now = at(round * MINUTE);
      const job = await claimOne(now);
      expect(job.attempts).toBe(1);
      expect(
        await release(db, id, {
          now,
          runAt: at((round + 1) * MINUTE),
          workerId: 'worker-1',
          attempt: job.attempts,
        }),
      ).toBe(true);
      expect(await load(id)).toMatchObject({
        status: 'queued',
        attempts: 0,
        runAt: at((round + 1) * MINUTE),
        lockedBy: null,
        lockedUntil: null,
        finishedAt: null,
        updatedAt: now,
      });
      // Not due before runAt.
      expect(await claim(db, { workerId: 'w', now, limit: 5, leaseMs: LEASE })).toEqual([]);
    }
  });

  it('keeps last_error of an earlier failure and changes nothing when the claim is not held', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    expect(await release(db, id, { now: T0, runAt: at(MINUTE), workerId: 'worker-1' })).toBe(false); // queued

    await claimOne(T0);
    await fail(db, id, { now: T0, code: 'provider_unavailable', retryAt: T0, workerId: 'worker-1' });
    const job = await claimOne(T0);
    expect(job.attempts).toBe(2);
    expect(await release(db, id, { now: T0, runAt: at(MINUTE), workerId: 'someone-else' })).toBe(false);
    expect(await release(db, id, { now: T0, runAt: at(MINUTE), workerId: 'worker-1', attempt: 1 })).toBe(
      false,
    );
    expect((await load(id)).status).toBe('running');

    expect(await release(db, id, { now: T0, runAt: at(MINUTE), workerId: 'worker-1', attempt: 2 })).toBe(
      true,
    );
    expect(await load(id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      lastError: 'provider_unavailable',
    });
  });
});

describe('a report from a claim that is no longer held', () => {
  it('is rejected by worker id and by attempt number', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    const first = await claimOne(T0, 'worker-a');
    const later = at(LEASE + 1);
    const second = await claimOne(later, 'worker-b'); // A's lease expired; B holds the job now
    expect([first.attempts, second.attempts]).toEqual([1, 2]);

    const stale = { workerId: 'worker-a', attempt: first.attempts };
    expect(await fail(db, id, { ...stale, now: later, code: 'late', retryAt: later })).toBeNull();
    expect(await fail(db, id, { ...stale, now: later, code: 'late', dead: true })).toBeNull();
    expect(await complete(db, id, { ...stale, now: later })).toBe(false);
    expect(await extendLease(db, id, { ...stale, now: later, leaseMs: LEASE })).toBe(false);
    // The attempt number alone already tells the two claims apart.
    expect(await complete(db, id, { workerId: 'worker-b', attempt: first.attempts, now: later })).toBe(false);
    expect(await load(id)).toMatchObject({ status: 'running', lockedBy: 'worker-b', attempts: 2 });

    expect(
      await extendLease(db, id, {
        workerId: 'worker-b',
        attempt: second.attempts,
        now: later,
        leaseMs: LEASE,
      }),
    ).toBe(true);
    expect(await complete(db, id, { workerId: 'worker-b', attempt: second.attempts, now: later })).toBe(true);
  });
});

describe('states the queue could never leave are refused by the table', () => {
  it('a running job has a lease and a holder; attempts never pass the maximum', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 2 }), T0);

    const runningWithoutLease = await rejection(() =>
      db.update(jobs).set({ status: 'running', lockedBy: 'w' }).where(eq(jobs.id, id)),
    );
    expect(isCheckViolation(runningWithoutLease, 'jobs_running_lease_ck')).toBe(true);
    const runningWithoutHolder = await rejection(() =>
      db
        .update(jobs)
        .set({ status: 'running', lockedUntil: at(MINUTE) })
        .where(eq(jobs.id, id)),
    );
    expect(isCheckViolation(runningWithoutHolder, 'jobs_running_lease_ck')).toBe(true);
    const tooManyAttempts = await rejection(() =>
      db.update(jobs).set({ attempts: 3 }).where(eq(jobs.id, id)),
    );
    expect(isCheckViolation(tooManyAttempts, 'jobs_attempts_ck')).toBe(true);

    await claimOne(T0);
    const leaseOnFinishedJob = await rejection(() =>
      db.update(jobs).set({ status: 'queued' }).where(eq(jobs.id, id)),
    );
    expect(isCheckViolation(leaseOnFinishedJob, 'jobs_running_lease_ck')).toBe(true);
  });

  it('a queued job already at its maximum is claimed once more instead of breaking every claim', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 2 }), T0);
    await db.update(jobs).set({ attempts: 2 }).where(eq(jobs.id, id)); // a hand-edited row
    const other = await enqueue(db, sweep(), T0);

    const batch = await claim(db, { workerId: 'w', now: T0, limit: 5, leaseMs: LEASE });
    expect(batch.map((job) => job.id).sort()).toEqual([id, other.id].sort());
    expect((await load(id)).attempts).toBe(2);
  });
});

describe('complete, fail, extendLease', () => {
  it('complete is idempotent', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    expect(await complete(db, id, { now: T0 })).toBe(false); // not claimed yet
    await claimOne(T0);

    expect(await complete(db, id, { now: at(SECOND) })).toBe(true);
    const done = await load(id);
    expect(done).toMatchObject({
      status: 'succeeded',
      finishedAt: at(SECOND),
      lockedBy: null,
      lockedUntil: null,
    });

    expect(await complete(db, id, { now: at(MINUTE) })).toBe(false);
    expect(await fail(db, id, { now: at(MINUTE), code: 'late', retryAt: at(2 * MINUTE) })).toBeNull();
    expect(await load(id)).toEqual(done);
    expect(await claim(db, { workerId: 'w', now: at(60 * MINUTE), limit: 5, leaseMs: LEASE })).toEqual([]);
  });

  it('fail with retryAt reschedules the job', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    await claimOne(T0);

    expect(
      await fail(db, id, { now: at(SECOND), code: 'provider_unavailable', retryAt: at(5 * MINUTE) }),
    ).toBe('queued');
    expect(await load(id)).toMatchObject({
      status: 'queued',
      runAt: at(5 * MINUTE),
      attempts: 1,
      lastError: 'provider_unavailable',
      lockedBy: null,
      lockedUntil: null,
      finishedAt: null,
    });

    expect(await claim(db, { workerId: 'w', now: at(5 * MINUTE - 1), limit: 5, leaseMs: LEASE })).toEqual([]);
    const retried = await claimOne(at(5 * MINUTE));
    expect(retried).toMatchObject({ id, attempts: 2, status: 'running' });
  });

  it('reaching max attempts leads to dead, whatever retry was asked for', async () => {
    const { id } = await enqueue(db, sweep({ maxAttempts: 3 }), T0);
    for (const attempt of [1, 2]) {
      const job = await claimOne(at(attempt * MINUTE));
      expect(job.attempts).toBe(attempt);
      expect(
        await fail(db, id, { now: at(attempt * MINUTE), code: 'boom', retryAt: at(attempt * MINUTE) }),
      ).toBe('queued');
    }
    expect((await claimOne(at(3 * MINUTE))).attempts).toBe(3);
    expect(await fail(db, id, { now: at(3 * MINUTE + 1), code: 'boom', retryAt: at(4 * MINUTE) })).toBe(
      'dead',
    );
    expect(await load(id)).toMatchObject({
      status: 'dead',
      attempts: 3,
      lastError: 'boom',
      finishedAt: at(3 * MINUTE + 1),
      lockedBy: null,
    });
    expect(await claim(db, { workerId: 'w', now: at(60 * MINUTE), limit: 5, leaseMs: LEASE })).toEqual([]);
    expect(await fail(db, id, { now: at(60 * MINUTE), code: 'again', dead: true })).toBeNull();
  });

  it('fail with dead: true is final on the first attempt', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    await claimOne(T0);
    expect(await fail(db, id, { now: at(SECOND), code: 'payload_invalid', dead: true })).toBe('dead');
    expect(await load(id)).toMatchObject({ status: 'dead', attempts: 1, finishedAt: at(SECOND) });
  });

  it('never stores an error message as last_error', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    await claimOne(T0);
    const message = 'Failed query: select * from users where email = $1\nparams: asha@example.test';
    await fail(db, id, { now: T0, code: message, retryAt: T0 });
    expect((await load(id)).lastError).toBe('unknown_error');
  });

  it('extendLease keeps a long job away from other workers', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    await claimOne(T0, 'worker-1');
    expect(await extendLease(db, id, { workerId: 'worker-1', now: at(LEASE - 1), leaseMs: LEASE })).toBe(
      true,
    );
    expect((await load(id)).lockedUntil).toEqual(at(2 * LEASE - 1));

    expect(await claim(db, { workerId: 'worker-2', now: at(LEASE + 1), limit: 5, leaseMs: LEASE })).toEqual(
      [],
    );
    expect(await extendLease(db, id, { workerId: 'worker-2', now: at(LEASE + 1), leaseMs: LEASE })).toBe(
      false,
    );
    expect((await load(id)).attempts).toBe(1);
  });
});

describe('queue metrics and retention', () => {
  it('countByStatus and oldestQueuedAt', async () => {
    expect(await countByStatus(db)).toEqual({ queued: 0, running: 0, succeeded: 0, failed: 0, dead: 0 });
    expect(await oldestQueuedAt(db)).toBeNull();

    const succeeded = await enqueue(db, sweep({ runAt: at(-10 * MINUTE) }), T0);
    const dead = await enqueue(db, sweep({ runAt: at(-9 * MINUTE) }), T0);
    await enqueue(db, sweep({ runAt: at(-8 * MINUTE) }), T0); // stays running
    await claim(db, { workerId: 'w', now: T0, limit: 3, leaseMs: LEASE });
    await complete(db, succeeded.id, { now: T0 });
    await fail(db, dead.id, { now: T0, code: 'boom', dead: true });
    await enqueue(db, { kind: 'cv.process', payload: { cvAssetId: UUID(1) }, runAt: at(-2 * MINUTE) }, T0);
    await enqueue(db, sweep({ runAt: at(5 * MINUTE) }), T0);

    expect(await countByStatus(db)).toEqual({ queued: 2, running: 1, succeeded: 1, failed: 0, dead: 1 });
    expect(await countByStatus(db, { kinds: ['cv.process'] })).toEqual({
      queued: 1,
      running: 0,
      succeeded: 0,
      failed: 0,
      dead: 0,
    });
    expect(await oldestQueuedAt(db)).toEqual(at(-2 * MINUTE));
  });

  it('purgeFinished deletes only finished jobs older than the cut-off', async () => {
    const old = await enqueue(db, sweep(), T0);
    const recent = await enqueue(db, sweep(), T0);
    await enqueue(db, sweep(), T0); // running
    await claim(db, { workerId: 'w', now: T0, limit: 3, leaseMs: LEASE });
    await complete(db, old.id, { now: at(MINUTE) });
    await fail(db, recent.id, { now: at(10 * MINUTE), code: 'boom', dead: true });
    await enqueue(db, sweep(), T0); // queued

    expect(await purgeFinished(db, { before: at(5 * MINUTE) })).toBe(1);
    expect(await countByStatus(db)).toEqual({ queued: 1, running: 1, succeeded: 0, failed: 0, dead: 1 });
  });

  it('purgeFinished also removes a finished job that was written without finished_at', async () => {
    const { id } = await enqueue(db, sweep(), T0);
    // Behind the queue's back, as a hand-written statement would.
    await db
      .update(jobs)
      .set({ status: 'dead', updatedAt: at(MINUTE) })
      .where(eq(jobs.id, id));
    expect((await load(id)).finishedAt).toBeNull();

    expect(await purgeFinished(db, { before: at(MINUTE) })).toBe(0);
    expect(await purgeFinished(db, { before: at(2 * MINUTE) })).toBe(1);
    expect(await db.$count(jobs)).toBe(0);
  });
});
