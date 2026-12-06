// The database factory for both engines and the one handle type everything else depends on.
//
// PGlite (in-process PostgreSQL, development and tests) is imported lazily and only for a
// `pglite://` URL: a production process with a `postgres://` URL never loads the WASM package, which
// is not installed in the runtime image.
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';

import { type Schema, schema } from './schema';

/** What `db.execute()` returns on both drivers: exactly the part they have in common. */
export interface RowsResult<TRow> {
  rows: TRow[];
}
export interface RowsResultHKT extends PgQueryResultHKT {
  type: RowsResult<this['row']>;
}

/**
 * THE database handle type: satisfied by the node-postgres database, the PGlite database and by a
 * transaction (or savepoint) of either. Repository functions take `db: Db` as their first parameter,
 * so the same function runs on the root handle and inside `db.transaction(async (tx) => ...)`.
 */
export type Db = PgDatabase<RowsResultHKT, Schema>;

export type DbDriver = 'pg' | 'pglite';

export interface DbHandle {
  readonly db: Db;
  readonly driver: DbDriver;
  /** Ends the pool / shuts the in-process engine down. Safe to call twice. */
  close(): Promise<void>;
}

export interface CreateDbOptions {
  /** node-postgres: maximum pool size (default 10). */
  poolMax?: number;
  /** node-postgres: server-side cap on one statement in milliseconds (default 30 000). */
  statementTimeoutMs?: number;
  /** node-postgres: shown in `pg_stat_activity`. */
  applicationName?: string;
  /**
   * node-postgres: called when an idle pooled connection fails (server restart, network drop). The
   * pool recovers by itself; this exists so the caller can count or log it. Log the code, not the message.
   */
  onPoolError?: (error: Error) => void;
  /** PGlite: start from a `dumpDataDir()` snapshot instead of an empty cluster. */
  loadDataDir?: Blob;
}

export interface RunMigrationsOptions {
  /** Defaults to the `migrations` folder of this package (source layout and the production image). */
  migrationsFolder?: string;
}

type Internals =
  | { readonly driver: 'pg'; readonly pool: pg.Pool }
  | {
      readonly driver: 'pglite';
      readonly client: PGlite;
      migrate(migrationsFolder: string): Promise<void>;
    };

const internalsOf = new WeakMap<DbHandle, Internals>();

/** An arbitrary constant that means "schema migration in progress" on this cluster. */
const MIGRATION_LOCK_KEY = '4815162342';

const PG_SCHEMES = ['postgres://', 'postgresql://'];
const PGLITE_SCHEME = 'pglite://';
const PGLITE_MEMORY = 'memory';

type ParsedUrl = { driver: 'pg'; connectionString: string } | { driver: 'pglite'; dataDir: string | null };

function parseDatabaseUrl(url: string): ParsedUrl {
  if (PG_SCHEMES.some((scheme) => url.startsWith(scheme))) return { driver: 'pg', connectionString: url };
  if (url.startsWith(PGLITE_SCHEME)) {
    const target = url.slice(PGLITE_SCHEME.length);
    if (target === '' || target === PGLITE_MEMORY) return { driver: 'pglite', dataDir: null };
    return { driver: 'pglite', dataDir: path.resolve(target) };
  }
  // The URL itself may hold a password: never echo it.
  throw new Error('Unsupported database URL: expected postgres://, postgresql:// or pglite://');
}

function register(handle: DbHandle, internals: Internals): DbHandle {
  internalsOf.set(handle, internals);
  return handle;
}

function createPgHandle(connectionString: string, options: CreateDbOptions): DbHandle {
  const pool = new pg.Pool({
    connectionString,
    max: options.poolMax ?? 10,
    idleTimeoutMillis: 30_000,
    // Pool exhaustion becomes an error instead of a request that hangs forever.
    connectionTimeoutMillis: 5_000,
    // Server-side guard rails, sent as connection parameters: they bound runaway statements,
    // lock waits and forgotten transactions. PGlite enforces NONE of them, so no PGlite test ever
    // sees them fire; errors.ts classifies them (isStatementTimeout 57014, isLockTimeout 55P03,
    // isIdleTransactionTimeout 25P03, isRetryableDbError).
    // RULE that follows from the third one, and from the per-user event lock (see application_events):
    // NO TRANSACTION MAY STAY OPEN ACROSS A PROVIDER CALL or any other slow non-database work. Commit
    // the state change, make the call, record the result in a second transaction.
    statement_timeout: options.statementTimeoutMs ?? 30_000,
    lock_timeout: 10_000,
    idle_in_transaction_session_timeout: 60_000,
    ...(options.applicationName === undefined ? {} : { application_name: options.applicationName }),
  });
  // Without a listener an error on an idle client is an uncaught exception that ends the process.
  const onPoolError = options.onPoolError;
  pool.on('error', (error) => {
    onPoolError?.(error);
  });

  let closing: Promise<void> | undefined;
  return register(
    {
      db: drizzleNodePg({ client: pool, schema }),
      driver: 'pg',
      close: () => (closing ??= pool.end()),
    },
    { driver: 'pg', pool },
  );
}

async function createPgliteHandle(dataDir: string | null, options: CreateDbOptions): Promise<DbHandle> {
  const [{ PGlite: PGliteClass }, { drizzle }, { migrate }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
  ]);
  if (dataDir !== null) await mkdir(dataDir, { recursive: true });
  const client = await PGliteClass.create({
    ...(dataDir === null ? {} : { dataDir }),
    ...(options.loadDataDir === undefined ? {} : { loadDataDir: options.loadDataDir }),
  });
  const db = drizzle({ client, schema });

  let closing: Promise<void> | undefined;
  return register(
    {
      db,
      driver: 'pglite',
      close: () => (closing ??= client.close()),
    },
    { driver: 'pglite', client, migrate: (migrationsFolder) => migrate(db, { migrationsFolder }) },
  );
}

/**
 * `postgres://` / `postgresql://` → node-postgres pool. `pglite://memory` → in-memory PGlite;
 * `pglite://<dir>` → PGlite persisted in that directory (ONE process per directory: it has no lock).
 */
export async function createDb(url: string, options: CreateDbOptions = {}): Promise<DbHandle> {
  const parsed = parseDatabaseUrl(url);
  return parsed.driver === 'pg'
    ? createPgHandle(parsed.connectionString, options)
    : createPgliteHandle(parsed.dataDir, options);
}

function isMigrationsFolder(folder: string): boolean {
  return existsSync(path.join(folder, 'meta', '_journal.json'));
}

/**
 * The committed migrations. Looked up next to this module (source layout: `packages/db/src`), then
 * relative to a bundle (`apps/<app>/dist/*.mjs` beside `packages/db/migrations`, as in the image),
 * then relative to the working directory.
 */
export function defaultMigrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', 'migrations'),
    path.resolve(here, '..', '..', '..', 'packages', 'db', 'migrations'),
    path.resolve(process.cwd(), 'packages', 'db', 'migrations'),
    path.resolve(process.cwd(), 'migrations'),
  ];
  const found = candidates.find(isMigrationsFolder);
  if (found === undefined) throw new Error('Database migrations folder not found');
  return found;
}

async function migratePostgres(pool: pg.Pool, migrationsFolder: string): Promise<void> {
  // Drizzle's migrator has no lock of its own: two starters racing on an empty database fail on
  // `CREATE SCHEMA drizzle`. A session advisory lock on ONE dedicated connection makes them queue.
  const client = await pool.connect();
  try {
    // DDL may outlast the pool's guard rails, and waiting for the advisory lock is a lock wait.
    await client.query('set statement_timeout = 0');
    await client.query('set lock_timeout = 0');
    await client.query('select pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
    try {
      await migrateNodePg(drizzleNodePg({ client }), { migrationsFolder });
    } finally {
      await client.query('select pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]);
    }
  } finally {
    // Destroy instead of returning it: the session has changed timeouts (and the lock, on failure).
    client.release(true);
  }
}

/** Applies every pending migration. A second run is a no-op. Safe to call from several processes at once. */
export async function runMigrations(handle: DbHandle, options: RunMigrationsOptions = {}): Promise<void> {
  const internals = getInternals(handle);
  const migrationsFolder = options.migrationsFolder ?? defaultMigrationsFolder();
  if (internals.driver === 'pg') await migratePostgres(internals.pool, migrationsFolder);
  else await internals.migrate(migrationsFolder);
}

/** Package-internal: the driver objects behind a handle (used by the test database). Not exported from the index. */
export function getInternals(handle: DbHandle): Internals {
  const internals = internalsOf.get(handle);
  if (internals === undefined) throw new Error('Not a handle created by createDb()');
  return internals;
}
