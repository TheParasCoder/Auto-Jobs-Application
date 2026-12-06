// Scenarios that need more than one connection. PGlite is a single session, so these run only against
// a real PostgreSQL server: set TEST_DATABASE_URL (CI does). Without it the whole file is skipped.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { and, asc, eq, gt, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  applicationEvents,
  claim,
  complete,
  createDb,
  type Db,
  defaultMigrationsFolder,
  enqueue,
  fail,
  isUniqueViolation,
  jobs,
  release,
  runMigrations,
  schema,
} from '../src/index';
import { createTestDb, type TestDb, truncateAll } from '../src/testing';
import { insertApplication, insertAttempt, insertJob, insertUser, SECOND, T0 } from './factories';

const serverUrl = process.env['TEST_DATABASE_URL'] ?? '';

describe.skipIf(serverUrl === '')('with several connections (PostgreSQL only)', () => {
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

  it('concurrent workers never claim the same job', async () => {
    const total = 120;
    for (let index = 0; index < total; index += 1) {
      await enqueue(db, { kind: 'maintenance.sweep', payload: {} }, T0);
    }

    const claimedBy = new Map<string, string>();
    const duplicates: string[] = [];
    const overLimit: number[] = [];
    const work = async (workerId: string) => {
      for (;;) {
        const batch = await claim(db, { workerId, now: T0, limit: 7, leaseMs: 30 * SECOND });
        if (batch.length === 0) return;
        if (batch.length > 7) overLimit.push(batch.length);
        for (const job of batch) {
          if (claimedBy.has(job.id)) duplicates.push(job.id);
          claimedBy.set(job.id, workerId);
        }
      }
    };
    await Promise.all(['w1', 'w2', 'w3', 'w4'].map(work));

    expect(duplicates).toEqual([]);
    expect(overLimit).toEqual([]);
    expect(claimedBy.size).toBe(total);
    const rows = await db.select({ attempts: jobs.attempts, status: jobs.status }).from(jobs);
    expect(rows.every((row) => row.attempts === 1 && row.status === 'running')).toBe(true);
  });

  it('claim skips a job another transaction has locked instead of waiting for it', async () => {
    const locked = await enqueue(db, { kind: 'maintenance.sweep', payload: {}, priority: 10 }, T0);
    const free = await enqueue(db, { kind: 'maintenance.sweep', payload: {} }, T0);

    await db.transaction(async (tx) => {
      await tx.select().from(jobs).where(eq(jobs.id, locked.id)).for('update');
      // Deliberately the ROOT handle: on PostgreSQL this is a second connection.
      const batch = await claim(db, { workerId: 'w', now: T0, limit: 5, leaseMs: 30 * SECOND });
      expect(batch.map((job) => job.id)).toEqual([free.id]);
    });
  });

  it('concurrent enqueues with one dedupe key create exactly one job', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () =>
        enqueue(db, { kind: 'maintenance.sweep', payload: {}, dedupeKey: 'only-one' }, T0),
      ),
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.id)).size).toBe(1);
    expect(await db.$count(jobs)).toBe(1);
  });

  it('two transactions cannot both open an attempt for one application', async () => {
    const user = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));

    const outcomes = await Promise.allSettled(
      [1, 2].map((attemptNo) =>
        db.transaction(async (tx) => {
          await insertAttempt(tx, user, application, attemptNo, 'prepared');
          await tx.execute(sql`select pg_sleep(0.2)`);
        }),
      ),
    );
    const rejected = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(isUniqueViolation(rejected[0]?.reason, 'application_attempts_one_open_uq')).toBe(true);
  });

  it('events of one user get their seq in commit order, so a cursor reader never skips one', async () => {
    const user = await insertUser(db);
    const other = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));
    const otherApplication = await insertApplication(db, other, await insertJob(db));
    // The reader of the run panel: one user's events after a cursor. `seq` is a cursor WITHIN one
    // user's events only; across users nothing orders commits, and nothing reads that way.
    const poll = (userId: string, cursor: number) =>
      db
        .select({ seq: applicationEvents.seq, type: applicationEvents.type })
        .from(applicationEvents)
        .where(and(eq(applicationEvents.userId, userId), gt(applicationEvents.seq, cursor)))
        .orderBy(asc(applicationEvents.seq));

    // Writer A (the worker's submission transaction) writes an event and stays open.
    let aWrote!: () => void;
    const aHasWritten = new Promise<void>((resolve) => (aWrote = resolve));
    let letACommit!: () => void;
    const aMayCommit = new Promise<void>((resolve) => (letACommit = resolve));
    const writerA = db.transaction(async (tx) => {
      await tx
        .insert(applicationEvents)
        .values({ userId: user, applicationId: application, type: 'attempt_accepted', at: T0 });
      aWrote();
      await aMayCommit;
    });
    await aHasWritten;

    let cursor: number;
    let writerB: Promise<void> | undefined;
    try {
      // Writer B (an API request of the same user) must not get ahead of A ...
      let bDone = false;
      writerB = db
        .insert(applicationEvents)
        .values({ userId: user, applicationId: application, type: 'answer_confirmed', at: T0 })
        .then(() => {
          bDone = true;
        });
      // ... while another user's writer is not held up at all.
      await db
        .insert(applicationEvents)
        .values({ userId: other, applicationId: otherApplication, type: 'status_changed', at: T0 });
      await delay(300);
      expect(bDone).toBe(false);
      expect((await poll(other, 0)).map((row) => row.type)).toEqual(['status_changed']);

      // The reader polls while A is still open. Without the lock it would see B's event here, move
      // its cursor past A's lower seq and never receive A's event.
      const early = await poll(user, 0);
      expect(early).toEqual([]);
      cursor = early.at(-1)?.seq ?? 0;
    } finally {
      // Always let A finish: an open transaction would keep a pooled connection (and the user's
      // event lock) for the tests after this one.
      letACommit();
      await writerA;
      await writerB;
    }

    const late = await poll(user, cursor);
    expect(late.map((row) => row.type)).toEqual(['attempt_accepted', 'answer_confirmed']);
    cursor = late.at(-1)?.seq ?? cursor;
    expect(await poll(user, cursor)).toEqual([]);
    expect(await db.$count(applicationEvents)).toBe(3);
  });

  it('a worker whose lease expired cannot fail, complete or release the claim another worker took', async () => {
    const { id } = await enqueue(db, { kind: 'maintenance.sweep', payload: {} }, T0);
    const leaseMs = 30 * SECOND;
    const [first] = await claim(db, { workerId: 'worker-a', now: T0, limit: 1, leaseMs });
    const later = new Date(T0.getTime() + leaseMs + 1);
    const [second] = await claim(db, { workerId: 'worker-b', now: later, limit: 1, leaseMs });
    expect(first?.attempts).toBe(1);
    expect(second).toMatchObject({ id, lockedBy: 'worker-b', attempts: 2 });

    const stale = { workerId: 'worker-a', attempt: 1 };
    expect(await fail(db, id, { ...stale, now: later, code: 'late', retryAt: later })).toBeNull();
    expect(await complete(db, id, { ...stale, now: later })).toBe(false);
    expect(await release(db, id, { ...stale, now: later, runAt: later })).toBe(false);
    // Even with the same worker id, the attempt number of the old claim does not match.
    expect(await complete(db, id, { workerId: 'worker-b', attempt: 1, now: later })).toBe(false);

    const [row] = await db.select().from(jobs).where(eq(jobs.id, id));
    expect(row).toMatchObject({ status: 'running', lockedBy: 'worker-b', attempts: 2 });
    expect(await complete(db, id, { workerId: 'worker-b', attempt: 2, now: later })).toBe(true);
  });

  it('concurrent migration runs on an empty database queue up behind the advisory lock', async () => {
    const journal = JSON.parse(
      await readFile(path.join(defaultMigrationsFolder(), 'meta', '_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const name = `jaa_test_mig_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    try {
      await admin.query(`create database "${name}"`);
      const url = new URL(serverUrl);
      url.pathname = `/${name}`;
      const handles = await Promise.all([1, 2, 3].map(() => createDb(url.toString(), { poolMax: 2 })));
      try {
        await Promise.all(handles.map((handle) => runMigrations(handle)));
        const first = handles[0];
        if (first === undefined) throw new Error('no handle');
        const applied = await first.db.execute<{ n: number }>(
          sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
        );
        expect(applied.rows[0]?.n).toBe(journal.entries.length);
        expect(journal.entries.length).toBeGreaterThanOrEqual(2);
        const tables = await first.db.execute<{ n: number }>(
          sql`select count(*)::int as n from pg_tables where schemaname = 'public'`,
        );
        expect(tables.rows[0]?.n).toBe(Object.keys(schema).length);
      } finally {
        await Promise.all(handles.map((handle) => handle.close()));
      }
    } finally {
      await admin.query(`drop database if exists "${name}" with (force)`);
      await admin.end();
    }
  });
});
