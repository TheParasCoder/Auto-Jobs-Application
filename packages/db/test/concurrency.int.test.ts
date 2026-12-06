// Scenarios that need more than one connection. PGlite is a single session, so these run only against
// a real PostgreSQL server: set TEST_DATABASE_URL (CI does). Without it the whole file is skipped.
import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  claim,
  createDb,
  type Db,
  enqueue,
  isUniqueViolation,
  jobs,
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
    const work = async (workerId: string) => {
      for (;;) {
        const batch = await claim(db, { workerId, now: T0, limit: 7, leaseMs: 30 * SECOND });
        if (batch.length === 0) return;
        for (const job of batch) {
          if (claimedBy.has(job.id)) duplicates.push(job.id);
          claimedBy.set(job.id, workerId);
        }
      }
    };
    await Promise.all(['w1', 'w2', 'w3', 'w4'].map(work));

    expect(duplicates).toEqual([]);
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

  it('concurrent migration runs on an empty database queue up behind the advisory lock', async () => {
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
        expect(applied.rows[0]?.n).toBe(1);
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
