import { createDb } from '@jaa/db';
import type { Db } from '@jaa/db';
import { createLogger, createObjectStorage, systemClock } from '@jaa/platform';
import type { AppConfig, Clock, Logger, ObjectStorage } from '@jaa/platform';
import { createProviderRegistry } from '@jaa/providers';
import type { ProviderAdapter, ProviderEnvironment, ProviderRegistry } from '@jaa/providers';

import { createJobQueue } from './jobs/queue';
import type { JobQueue } from './jobs/queue';

export type { JobQueue } from './jobs/queue';

/** The one dependency bag. Built once per process (api, worker, tests) and passed to every service. */
export interface AppContext {
  /** Validated, immutable. */
  config: AppConfig;
  /** Root database handle. Inside `db.transaction(async (tx) => ...)` use only `tx`. */
  db: Db;
  /** Private CV storage. */
  storage: ObjectStorage;
  /** The only source of "now". */
  clock: Clock;
  logger: Logger;
  /** The bundled provider adapters. What one may do for a tenant is decided by the policy, not here. */
  providers: ProviderRegistry;
  /** The part of the config adapters may see (fixture endpoints outside production). */
  providerEnvironment: ProviderEnvironment;
  /** Same database as `db`, so a job can be enqueued in the transaction of the change that needs it. */
  queue: JobQueue;
}

export type AppContextOverrides = Partial<Omit<AppContext, 'config'>>;

/** Fixture endpoints reach the adapters only where fixtures are enabled, and never in production. */
export function providerEnvironmentFromConfig(config: AppConfig): ProviderEnvironment {
  const fixtures = config.fixtures.enabled && config.env !== 'production';
  return {
    env: config.env,
    feedsBaseUrl: fixtures ? config.fixtures.feedsBaseUrl : null,
    sampleEmployerBaseUrl: fixtures ? config.fixtures.sampleEmployerBaseUrl : null,
    sampleEmployerApiKey: fixtures ? config.fixtures.sampleEmployerApiKey : null,
  };
}

/** A registry over a fixed list of adapters: nothing is ever loaded at run time. */
export function providerRegistryOf(adapters: readonly ProviderAdapter[]): ProviderRegistry {
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  return {
    get: (id) => byId.get(id) ?? null,
    list: () => [...byId.values()],
  };
}

/**
 * Makes sure the CV bucket exists. Both processes call it at start: on a self-hosted S3 server nobody
 * else creates the bucket, and a missing bucket would fail the first upload (API) or the first
 * `cv.process` / `storage.purge` job (worker). On a managed bucket this is a no-op, or a permission
 * error that is only worth a warning: `/readyz` reports storage as not ready while the bucket is missing.
 * Returns whether the bucket is known to exist.
 */
export async function ensureStorageBucket(ctx: Pick<AppContext, 'storage' | 'logger'>): Promise<boolean> {
  try {
    await ctx.storage.ensureBucket();
    return true;
  } catch (error) {
    // The SDK's error name or code only: storage messages can quote endpoints and keys.
    const code = (error as { code?: unknown; name?: unknown } | null)?.code;
    const failure =
      typeof code === 'string'
        ? code.slice(0, 80)
        : error instanceof Error
          ? error.name.slice(0, 80)
          : 'unknown';
    ctx.logger.warn('could not make sure the storage bucket exists', { failure });
    return false;
  }
}

/**
 * Builds the context from configuration: database pool, object storage, logger, provider registry and
 * queue. Anything passed in `overrides` is used as is and stays the caller's to close. Migrations are
 * not run here.
 */
export async function createAppContext(
  config: AppConfig,
  overrides: AppContextOverrides = {},
): Promise<{ ctx: AppContext; close(): Promise<void> }> {
  const logger = overrides.logger ?? createLogger(config);
  const clock = overrides.clock ?? systemClock;
  const closers: (() => Promise<void>)[] = [];
  // One environment for the registry and for callers: the sample employer adapter exists only where
  // fixtures are enabled (never in production), and fixture endpoints are resolved from the same values.
  const providerEnvironment = overrides.providerEnvironment ?? providerEnvironmentFromConfig(config);

  let db = overrides.db;
  if (db === undefined) {
    const handle = await createDb(config.database.url, {
      poolMax: config.database.poolMax,
      // The driver's message can quote connection details: only the error class is logged.
      onPoolError: (error) => logger.warn('database pool error', { errorType: error.name }),
    });
    db = handle.db;
    closers.push(() => handle.close());
  }
  let storage = overrides.storage;
  if (storage === undefined) {
    const created = createObjectStorage(config);
    storage = created;
    closers.push(() => created.close());
  }

  const ctx: AppContext = {
    config,
    db,
    storage,
    clock,
    logger,
    providers: overrides.providers ?? createProviderRegistry(providerEnvironment),
    providerEnvironment,
    queue: overrides.queue ?? createJobQueue(clock),
  };

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> =>
    (closing ??= (async () => {
      // Storage first, the database last: a late log line or audit write still has somewhere to go.
      for (const closer of closers.reverse()) await closer();
    })());
  return { ctx, close };
}
