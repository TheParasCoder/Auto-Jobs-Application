// Test databases (`@jaa/db/testing`). Never imported by production code.
//
// Default engine: PGlite. Migrating an empty PGlite takes over a second, loading a dump of a migrated
// one takes a fraction of that, so ONE template is migrated per machine (cached in the OS temp folder,
// keyed by a hash of the migration files) and every `createTestDb()` loads its own private copy.
//
// With TEST_DATABASE_URL set, every call gets its own database on that PostgreSQL server, created
// from a migrated template database and dropped on close. Safe under parallel test files.
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { getTableName, sql } from 'drizzle-orm';
import pg from 'pg';

import {
  createDb,
  type Db,
  type DbDriver,
  type DbHandle,
  defaultMigrationsFolder,
  getInternals,
  runMigrations,
} from './client';
import { dbErrorInfo } from './errors';
import { schema } from './schema';

export interface TestDb {
  readonly db: Db;
  readonly driver: DbDriver;
  /** For code under test that needs the handle itself (e.g. `runMigrations`). */
  readonly handle: DbHandle;
  /** Shuts the engine down / drops the database. Safe to call twice. */
  close(): Promise<void>;
}

const CACHE_DIR = path.join(os.tmpdir(), 'jaa-db-test');
const STALE_TEMPLATE_MS = 7 * 24 * 60 * 60 * 1000;
/** Bump to invalidate every cached template (e.g. after changing how templates are built). */
const TEMPLATE_FORMAT = '1';
/** Advisory lock that serialises template creation on a PostgreSQL server across test processes. */
const TEMPLATE_LOCK_KEY = '4815162343';
const OBJECT_IN_USE = '55006';

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? listFiles(full) : [full];
    }),
  );
  return nested.flat().sort();
}

function engineFingerprint(): string {
  // In the pnpm layout the resolved path contains the package version: a PGlite upgrade (a new
  // PostgreSQL data-directory format) gets its own template.
  try {
    return createRequire(import.meta.url).resolve('@electric-sql/pglite');
  } catch {
    return 'unresolved';
  }
}

let migrationsHashMemo: Promise<string> | undefined;

/** Hash of the committed migrations: the identity of "a migrated, empty database". */
function migrationsHash(): Promise<string> {
  migrationsHashMemo ??= (async () => {
    const folder = defaultMigrationsFolder();
    const hash = createHash('sha256').update(TEMPLATE_FORMAT);
    for (const file of await listFiles(folder)) {
      hash.update(path.relative(folder, file).replaceAll('\\', '/'));
      hash.update('\0');
      hash.update(await readFile(file));
      hash.update('\0');
    }
    return hash.digest('hex');
  })();
  return migrationsHashMemo;
}

// --- PGlite ------------------------------------------------------------------------------------

async function buildPgliteTemplate(): Promise<Uint8Array> {
  const handle = await createDb('pglite://memory');
  try {
    await runMigrations(handle);
    const internals = getInternals(handle);
    if (internals.driver !== 'pglite') throw new Error('Expected the PGlite driver');
    // Uncompressed: it loads fastest, and the file never leaves this machine.
    const dump = await internals.client.dumpDataDir('none');
    return new Uint8Array(await dump.arrayBuffer());
  } finally {
    await handle.close();
  }
}

async function pruneStaleTemplates(keep: string): Promise<void> {
  const now = Date.now();
  for (const name of await readdir(CACHE_DIR)) {
    const file = path.join(CACHE_DIR, name);
    if (file === keep) continue;
    try {
      if (now - (await stat(file)).mtimeMs > STALE_TEMPLATE_MS) await rm(file, { force: true });
    } catch {
      // Another process removed it first.
    }
  }
}

async function pgliteTemplatePath(): Promise<string> {
  const key = createHash('sha256')
    .update(await migrationsHash())
    .update(engineFingerprint())
    .digest('hex')
    .slice(0, 24);
  return path.join(CACHE_DIR, `pglite-template-${key}.tar`);
}

async function readOrBuildPgliteTemplate(): Promise<Uint8Array> {
  const file = await pgliteTemplatePath();
  try {
    return await readFile(file);
  } catch {
    // Not cached yet (or unreadable): build it.
  }
  const bytes = await buildPgliteTemplate();
  await mkdir(CACHE_DIR, { recursive: true });
  // Write-then-rename: a reader in another process sees the whole file or no file. When several
  // processes build at once they all write the same content and any of them may win the rename.
  const partial = `${file}.${randomUUID()}.partial`;
  try {
    await writeFile(partial, bytes);
    await rename(partial, file);
  } catch {
    await rm(partial, { force: true });
  }
  await pruneStaleTemplates(file).catch(() => undefined);
  return bytes;
}

let pgliteTemplateMemo: Promise<Uint8Array> | undefined;

function pgliteTemplate(): Promise<Uint8Array> {
  pgliteTemplateMemo ??= readOrBuildPgliteTemplate();
  // A failed build must not poison every later call in this process.
  pgliteTemplateMemo.catch(() => {
    pgliteTemplateMemo = undefined;
  });
  return pgliteTemplateMemo;
}

async function openPgliteCopy(): Promise<DbHandle> {
  const bytes = await pgliteTemplate();
  return createDb('pglite://memory', { loadDataDir: new Blob([bytes]) });
}

async function createPgliteTestDb(): Promise<TestDb> {
  let handle: DbHandle;
  try {
    handle = await openPgliteCopy();
  } catch {
    // A damaged cache file: drop it and rebuild once.
    pgliteTemplateMemo = undefined;
    await rm(await pgliteTemplatePath(), { force: true });
    handle = await openPgliteCopy();
  }
  return { db: handle.db, driver: handle.driver, handle, close: () => handle.close() };
}

// --- PostgreSQL ----------------------------------------------------------------------------------

function urlForDatabase(serverUrl: string, database: string): string {
  const url = new URL(serverUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

async function withAdminClient<T>(serverUrl: string, run: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: serverUrl });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Retries a statement that fails with "database is being accessed by other users" (a session is briefly attached). */
async function retryWhileInUse(statement: () => Promise<unknown>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await statement();
      return;
    } catch (error) {
      if (attempt >= 20 || dbErrorInfo(error)?.code !== OBJECT_IN_USE) throw error;
      await delay(50 * attempt);
    }
  }
}

async function databaseExists(client: pg.Client, name: string): Promise<boolean> {
  const result = await client.query('select 1 from pg_database where datname = $1', [name]);
  return result.rows.length > 0;
}

// Database names below are built from hex digits only, so quoting them is all the escaping needed.
async function ensurePostgresTemplate(serverUrl: string): Promise<string> {
  const template = `jaa_tpl_${(await migrationsHash()).slice(0, 24)}`;
  const building = `${template}_building`;
  await withAdminClient(serverUrl, async (admin) => {
    await admin.query('select pg_advisory_lock($1::bigint)', [TEMPLATE_LOCK_KEY]);
    try {
      if (await databaseExists(admin, template)) return;
      // Build under another name and rename at the end: a crash never leaves a half-migrated template.
      await admin.query(`drop database if exists "${building}" with (force)`);
      await admin.query(`create database "${building}"`);
      const handle = await createDb(urlForDatabase(serverUrl, building), { poolMax: 2 });
      try {
        await runMigrations(handle);
      } finally {
        await handle.close();
      }
      // The migration connections may take a moment to disappear on the server side.
      await retryWhileInUse(() => admin.query(`alter database "${building}" rename to "${template}"`));
    } finally {
      await admin.query('select pg_advisory_unlock($1::bigint)', [TEMPLATE_LOCK_KEY]);
    }
  });
  return template;
}

const postgresTemplateMemo = new Map<string, Promise<string>>();

function postgresTemplate(serverUrl: string): Promise<string> {
  let memo = postgresTemplateMemo.get(serverUrl);
  if (memo === undefined) {
    memo = ensurePostgresTemplate(serverUrl);
    postgresTemplateMemo.set(serverUrl, memo);
    memo.catch(() => postgresTemplateMemo.delete(serverUrl));
  }
  return memo;
}

function createFromTemplate(admin: pg.Client, name: string, template: string): Promise<void> {
  return retryWhileInUse(() => admin.query(`create database "${name}" template "${template}"`));
}

async function createPostgresTestDb(serverUrl: string): Promise<TestDb> {
  const template = await postgresTemplate(serverUrl);
  const name = `jaa_test_${randomUUID().replaceAll('-', '')}`;
  await withAdminClient(serverUrl, (admin) => createFromTemplate(admin, name, template));
  const handle = await createDb(urlForDatabase(serverUrl, name), { poolMax: 5 });

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      await handle.close();
      await withAdminClient(serverUrl, async (admin) => {
        await admin.query(`drop database if exists "${name}" with (force)`);
      });
    })());
  return { db: handle.db, driver: handle.driver, handle, close };
}

// --- Public --------------------------------------------------------------------------------------

/**
 * A private, migrated, empty database. PGlite by default; an isolated database on the server named by
 * `TEST_DATABASE_URL` when that is set. Always `close()` it (afterAll / afterEach).
 */
export async function createTestDb(): Promise<TestDb> {
  const serverUrl = process.env['TEST_DATABASE_URL'];
  return serverUrl === undefined || serverUrl === '' ? createPgliteTestDb() : createPostgresTestDb(serverUrl);
}

/** Empties every table and restarts identity sequences. For tests that share one database per file. */
export async function truncateAll(db: Db): Promise<void> {
  const names = Object.values(schema).map((table) => `"${getTableName(table)}"`);
  await db.execute(sql.raw(`truncate table ${names.join(', ')} restart identity cascade`));
}
