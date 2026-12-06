import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { getTableName, sql } from 'drizzle-orm';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { describe, expect, it } from 'vitest';

import { createDb, type Db, defaultMigrationsFolder, runMigrations, schema, users } from '../src/index';
import * as schemaModule from '../src/schema';
import { createTestDb, truncateAll } from '../src/testing';
import { insertUser } from './factories';

async function publicTables(db: Db): Promise<string[]> {
  const result = await db.execute<{ tablename: string }>(
    sql`select tablename from pg_tables where schemaname = 'public' order by tablename`,
  );
  return result.rows.map((row) => row.tablename);
}

async function appliedMigrations(db: Db): Promise<number> {
  const result = await db.execute<{ n: number }>(
    sql`select count(*)::int as n from drizzle.__drizzle_migrations`,
  );
  return result.rows[0]?.n ?? -1;
}

interface Journal {
  entries: { idx: number; tag: string }[];
}

describe('migrations', () => {
  it('apply to an empty database, and a second run is a no-op', async () => {
    const handle = await createDb('pglite://memory');
    try {
      expect(await publicTables(handle.db)).toEqual([]);

      await runMigrations(handle);
      const expected = Object.values(schema)
        .map((table) => getTableName(table))
        .sort();
      expect(await publicTables(handle.db)).toEqual(expected);
      const applied = await appliedMigrations(handle.db);
      expect(applied).toBeGreaterThan(0);

      await insertUser(handle.db, 'kept');
      await runMigrations(handle);
      expect(await appliedMigrations(handle.db)).toBe(applied);
      expect(await handle.db.$count(users)).toBe(1);
    } finally {
      await handle.close();
    }
  });

  it('the committed migrations match the schema (run `pnpm --filter @jaa/db generate` after a schema change)', async () => {
    const folder = defaultMigrationsFolder();
    const journal = JSON.parse(await readFile(path.join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;
    const latest = journal.entries.at(-1);
    if (latest === undefined) throw new Error('The migration journal is empty');
    const snapshotFile = path.join(folder, 'meta', `${String(latest.idx).padStart(4, '0')}_snapshot.json`);
    const committed = JSON.parse(await readFile(snapshotFile, 'utf8')) as ReturnType<
      typeof generateDrizzleJson
    >;

    const current = generateDrizzleJson(schemaModule, committed.id);
    const pending = await generateMigration(committed, current);
    expect(pending).toEqual([]);
  });

  it('every journal entry has its SQL file, with LF line endings', async () => {
    const folder = defaultMigrationsFolder();
    const journal = JSON.parse(await readFile(path.join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;
    for (const entry of journal.entries) {
      const text = await readFile(path.join(folder, `${entry.tag}.sql`), 'utf8');
      expect(text.length).toBeGreaterThan(0);
      expect(text.includes('\r')).toBe(false);
    }
  });
});

describe('createDb', () => {
  it('rejects an unknown scheme without echoing the URL', async () => {
    const url = 'mysql://user:hunter2@db.example.test/app';
    const error = await createDb(url).then(
      () => null,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('hunter2');
  });

  it('postgres:// and postgresql:// select node-postgres (no connection is opened until the first query)', async () => {
    for (const scheme of ['postgres', 'postgresql']) {
      const handle = await createDb(`${scheme}://user:pw@127.0.0.1:1/app`, { poolMax: 1 });
      expect(handle.driver).toBe('pg');
      await handle.close();
      await handle.close(); // idempotent
    }
  });

  it('pglite://<dir> persists across handles', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'jaa-db-dir-'));
    try {
      const url = `pglite://${dir}`;
      const first = await createDb(url);
      expect(first.driver).toBe('pglite');
      await runMigrations(first);
      await insertUser(first.db, 'persisted');
      await first.close();
      await first.close(); // idempotent

      const second = await createDb(url);
      try {
        expect(await second.db.$count(users)).toBe(1);
      } finally {
        await second.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});

describe('createTestDb', () => {
  it('hands out private, migrated, empty databases', async () => {
    const [one, two] = await Promise.all([createTestDb(), createTestDb()]);
    try {
      expect(await publicTables(one.db)).toHaveLength(Object.keys(schema).length);
      expect(await appliedMigrations(one.db)).toBeGreaterThan(0);

      await insertUser(one.db, 'only-in-one');
      expect(await one.db.$count(users)).toBe(1);
      expect(await two.db.$count(users)).toBe(0);

      // Already migrated: running the migrations again changes nothing.
      const applied = await appliedMigrations(two.db);
      await runMigrations(two.handle);
      expect(await appliedMigrations(two.db)).toBe(applied);
    } finally {
      await one.close();
      await two.close();
      await two.close(); // idempotent
    }
  });

  it('truncateAll empties every table', async () => {
    const testDb = await createTestDb();
    try {
      await insertUser(testDb.db);
      await insertUser(testDb.db);
      await truncateAll(testDb.db);
      expect(await testDb.db.$count(users)).toBe(0);
    } finally {
      await testDb.close();
    }
  });
});
