import { createTestDb } from '@jaa/db/testing';
import { startFeedServer } from '@jaa/fixtures/feeds';
import type { FeedServer } from '@jaa/fixtures/feeds';
import { startMockOidc } from '@jaa/fixtures/oidc';
import type { MockOidc, MockOidcUser } from '@jaa/fixtures/oidc';
import { SAMPLE_EMPLOYER_DEV_API_KEY, startSampleEmployer } from '@jaa/fixtures/sample-employer';
import type { SampleEmployer } from '@jaa/fixtures/sample-employer';
import type { AppConfig, DeepPartial } from '@jaa/platform';
import { createTestConfig, createTestLogger, FakeClock, MemoryObjectStorage } from '@jaa/platform/testing';
import type { TestLogger } from '@jaa/platform/testing';
import { createProviderRegistry, noWaitSleep } from '@jaa/providers';
import type { ProviderEnvironment, ProviderRegistry } from '@jaa/providers';

import { googleRedirectUri } from '../auth';
import { createAppContext, providerEnvironmentFromConfig } from '../context';
import type { AppContext, AppContextOverrides } from '../context';
import { seedDemo } from './seed';
import type { SeedResult } from './seed';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Plain objects merge key by key; arrays, null and scalars of the override replace. */
function mergeDeep(base: unknown, override: unknown): unknown {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) out[key] = mergeDeep(base[key], value);
  return out;
}

/**
 * The bundled provider registry for tests: the same adapters as production builds for this
 * environment, but a rate-limit or backoff pause returns at once (`noWaitSleep`).
 */
export function createTestProviderRegistry(environment: ProviderEnvironment): ProviderRegistry {
  return createProviderRegistry(environment, {
    feeds: { sleep: noWaitSleep },
    sampleEmployer: { sleep: noWaitSleep },
  });
}

/** Credentials of the mock OpenID provider. Synthetic: they open nothing outside a test process. */
export const TEST_OIDC_CLIENT = {
  clientId: 'jaa-test-client.apps.example.test',
  clientSecret: 'test-oidc-client-secret-0f3a9c5e7b1d',
} as const;

export interface TestContextOptions {
  /** Merged over the test config (after the fixture wiring), not re-validated. */
  config?: DeepPartial<AppConfig>;
  /** Replaces parts of the context (e.g. a stub provider registry). */
  overrides?: Omit<AppContextOverrides, 'db' | 'storage' | 'clock' | 'logger'>;
  /** Start the mock OpenID provider and configure Google sign-in against it. Default false. */
  oidc?: boolean | { users?: readonly MockOidcUser[] };
  /** Apply the demo seed (users, boards, grants, kill switch off). Default true. */
  seed?: boolean;
  /** Where the fake clock starts. Default: FakeClock's own start. */
  now?: Date | string;
}

export interface TestContext {
  ctx: AppContext;
  clock: FakeClock;
  /** Captures log records, so a test can assert that nothing sensitive was logged. */
  logger: TestLogger;
  storage: MemoryObjectStorage;
  servers: {
    feeds: FeedServer;
    /** Started with the control surface enabled (`sampleEmployer.control`). */
    sampleEmployer: SampleEmployer;
    oidc: MockOidc | null;
  };
  /** Ids of the seeded rows; empty maps when `seed: false`. */
  seeded: SeedResult;
  /** Stops the fixture servers and drops the database. Call it in `afterAll`. */
  close(): Promise<void>;
}

/**
 * A complete AppContext for integration tests: private migrated database (PGlite, or PostgreSQL when
 * TEST_DATABASE_URL is set), in-memory object storage, fake clock, capturing logger, fixture servers
 * on loopback ports and a config wired to them. One per test file is enough; each costs a database.
 */
export async function createTestContext(options: TestContextOptions = {}): Promise<TestContext> {
  const clock = options.now === undefined ? new FakeClock() : new FakeClock(options.now);
  const logger = createTestLogger();
  const closers: (() => Promise<void>)[] = [];
  const closeAll = async (): Promise<void> => {
    for (const closer of closers.reverse()) await closer().catch(() => undefined);
    closers.length = 0;
  };

  try {
    const feeds = await startFeedServer();
    closers.push(() => feeds.close());
    const sampleEmployer = await startSampleEmployer({
      apiKey: SAMPLE_EMPLOYER_DEV_API_KEY,
      enableControl: true,
      now: () => clock.now(),
    });
    closers.push(() => sampleEmployer.close());

    // Read once without the wiring: an override of the public origin decides the OIDC redirect URI.
    const base = createTestConfig(options.config ?? {});
    let oidc: MockOidc | null = null;
    let auth: DeepPartial<AppConfig['auth']> = {};
    if (options.oidc !== undefined && options.oidc !== false) {
      const users = typeof options.oidc === 'object' ? options.oidc.users : undefined;
      // The mock provider keeps the real clock: the OpenID client checks token times against it.
      const started = await startMockOidc({
        ...TEST_OIDC_CLIENT,
        redirectUris: [googleRedirectUri(base)],
        ...(users === undefined ? {} : { users }),
      });
      closers.push(() => started.close());
      oidc = started;
      auth = { google: { ...TEST_OIDC_CLIENT }, oidcIssuerOverride: started.issuer };
    }
    const wired: DeepPartial<AppConfig> = {
      fixtures: {
        enabled: true,
        baseUrl: sampleEmployer.url,
        feedsBaseUrl: feeds.url,
        sampleEmployerBaseUrl: sampleEmployer.url,
        sampleEmployerApiKey: SAMPLE_EMPLOYER_DEV_API_KEY,
      },
      auth,
    };
    const config = createTestConfig(mergeDeep(wired, options.config ?? {}) as DeepPartial<AppConfig>);

    const testDb = await createTestDb();
    closers.push(() => testDb.close());
    const storage = new MemoryObjectStorage({ bucket: config.storage.bucket, clock });
    const { ctx, close } = await createAppContext(config, {
      // Every bundled adapter, with pauses (rate limit, retry backoff) that are not waited out: the
      // adapters wait in real time otherwise, whatever the fake clock says.
      providers: createTestProviderRegistry(
        options.overrides?.providerEnvironment ?? providerEnvironmentFromConfig(config),
      ),
      ...options.overrides,
      db: testDb.db,
      storage,
      clock,
      logger,
    });
    closers.push(close);

    const seeded = options.seed === false ? { users: {}, boards: {} } : await seedDemo(ctx);
    return { ctx, clock, logger, storage, servers: { feeds, sampleEmployer, oidc }, seeded, close: closeAll };
  } catch (error) {
    await closeAll();
    throw error;
  }
}
