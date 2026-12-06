import { isIP } from 'node:net';

import type { AppEnv } from '@jaa/contracts';

import type { StorageConfig } from '../storage/index';
import { CONFIG_DEFAULTS, ENV_SCHEMA, SECRET_MIN_LENGTH } from './schema';
import type { EnvKey, EnvValue } from './schema';
import type { AppConfig } from './types';

export interface ConfigProblem {
  /** The environment variable at fault. */
  readonly key: string;
  /** A fixed sentence about the key. Never contains the value. */
  readonly reason: string;
}

/** Start-up configuration failure. Lists every problem by key name; values are never echoed. */
export class ConfigError extends Error {
  readonly problems: readonly ConfigProblem[];

  constructor(problems: readonly ConfigProblem[]) {
    const lines = problems.map((problem) => `- ${problem.key} ${problem.reason}`);
    super(
      `Invalid configuration (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n${lines.join('\n')}`,
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }

  get keys(): string[] {
    return [...new Set(this.problems.map((problem) => problem.key))];
  }
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

const EXTENSION_ID = /^[a-p]{32}$/;

const PLACEHOLDER_EXACT: ReadonlySet<string> = new Set([
  'secret',
  'password',
  'passwd',
  'pass',
  'test',
  'default',
  'admin',
  'root',
  'postgres',
  'none',
  'null',
  'undefined',
  'key',
  'token',
  'value',
]);
const PLACEHOLDER_PARTS = [
  'changeme',
  'changeit',
  'changethis',
  'replaceme',
  'replacethis',
  'placeholder',
  'yoursecret',
  'yourkey',
  'yourpassword',
  'yourclient',
  'yourapikey',
  'insertyour',
  'example',
  'dummy',
  'todo',
  'xxxx',
] as const;

const DIGIT_RUN = '0123456789'.repeat(30);

/** `changeme`, `<your-secret>`, `xxxxxxxx`, `aaaaaaaa` and friends. */
export function looksLikePlaceholder(value: string): boolean {
  const trimmed = value.trim();
  if (/^<.*>$/.test(trimmed) || /^\$\{.*\}$/.test(trimmed)) return true;
  const normalised = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (normalised === '' || PLACEHOLDER_EXACT.has(normalised)) return true;
  if (/^(.)\1*$/.test(normalised)) return true;
  if (/^\d+$/.test(normalised) && DIGIT_RUN.includes(normalised)) return true;
  return PLACEHOLDER_PARTS.some((part) => normalised.includes(part));
}

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.localdomain', '.internal', '.lan', '.test', '.invalid'];

/** localhost, an address literal, or a name that only resolves inside a private network. */
function isLocalOrIpHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  return (
    host === 'localhost' ||
    isIP(host) !== 0 ||
    !host.includes('.') ||
    PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))
  );
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/**
 * Validates the environment and builds the configuration. Pure: reads nothing but `env`.
 * Throws one ConfigError that lists every problem.
 */
export function loadConfig(env: EnvSource): AppConfig {
  const problems: ConfigProblem[] = [];
  const invalid = new Set<EnvKey>();
  const problem = (key: EnvKey, reason: string): void => {
    problems.push({ key, reason });
  };

  const raw = (key: EnvKey): string | undefined => {
    const value = env[key]?.trim();
    return value === undefined || value === '' ? undefined : value;
  };
  const isSet = (key: EnvKey): boolean => raw(key) !== undefined;

  function read<K extends EnvKey>(key: K): EnvValue<K> | undefined {
    const value = raw(key);
    if (value === undefined) return undefined;
    const result = ENV_SCHEMA[key].safeParse(value);
    if (result.success) return result.data as EnvValue<K>;
    invalid.add(key);
    // Only our own fixed messages are used; anything else falls back to a generic sentence.
    problem(key, result.error.issues[0]?.message ?? 'is not valid');
    return undefined;
  }

  const secret = (key: keyof typeof SECRET_MIN_LENGTH): string | undefined => {
    const value = read(key);
    if (value === undefined) return undefined;
    const min = SECRET_MIN_LENGTH[key];
    if (value.length < min) {
      problem(key, `is shorter than the minimum of ${min} characters`);
      return undefined;
    }
    if (looksLikePlaceholder(value)) {
      problem(key, 'looks like a placeholder; set a real value');
      return undefined;
    }
    return value;
  };

  // --- environment -------------------------------------------------------------------------
  if (!isSet('APP_ENV')) problem('APP_ENV', 'is required');
  const appEnv = read('APP_ENV');
  // Every other rule depends on the environment, so there is nothing sensible to check without it.
  if (appEnv === undefined) throw new ConfigError(problems);
  const env_: AppEnv = appEnv;
  const isProduction = env_ === 'production';
  const isDeployed = env_ === 'production' || env_ === 'staging';
  const where = isProduction ? 'in production' : 'in staging and production';

  // --- server ------------------------------------------------------------------------------
  const port = read('PORT') ?? CONFIG_DEFAULTS.port;
  const host = read('HOST') ?? (isDeployed ? '0.0.0.0' : '127.0.0.1');
  let publicApiOrigin = read('PUBLIC_API_ORIGIN');
  if (publicApiOrigin === undefined) {
    if (isDeployed && !invalid.has('PUBLIC_API_ORIGIN')) problem('PUBLIC_API_ORIGIN', `is required ${where}`);
    publicApiOrigin = `http://localhost:${port}`;
  } else if (isDeployed) {
    const url = new URL(publicApiOrigin);
    if (url.protocol !== 'https:') problem('PUBLIC_API_ORIGIN', `must use https ${where}`);
    if (isLocalOrIpHost(url.hostname)) {
      problem('PUBLIC_API_ORIGIN', `must be a public host name, not localhost or an IP address, ${where}`);
    }
  }

  // --- database ----------------------------------------------------------------------------
  let databaseUrl = read('DATABASE_URL');
  if (databaseUrl === undefined) {
    if (isDeployed && !invalid.has('DATABASE_URL')) problem('DATABASE_URL', `is required ${where}`);
    databaseUrl = 'pglite://memory';
  }
  const databaseDriver = databaseUrl.startsWith('pglite://') ? 'pglite' : 'postgres';
  if (isDeployed && isSet('DATABASE_URL') && !invalid.has('DATABASE_URL')) {
    if (databaseDriver === 'pglite') {
      problem('DATABASE_URL', `must be a PostgreSQL URL ${where} (PGlite is for development and tests)`);
    } else {
      const password = decodeURIComponentSafe(new URL(databaseUrl).password);
      if (password === '') problem('DATABASE_URL', `must contain a password ${where}`);
      else if (looksLikePlaceholder(password)) {
        problem('DATABASE_URL', 'contains a placeholder password; set a real one');
      }
    }
  }
  const poolMax = read('DATABASE_POOL_MAX') ?? CONFIG_DEFAULTS.databasePoolMax;

  // --- storage -----------------------------------------------------------------------------
  const storageDriver = read('STORAGE_DRIVER') ?? (isDeployed ? 's3' : 'memory');
  if (isDeployed && storageDriver !== 's3') {
    problem('STORAGE_DRIVER', `must be "s3" ${where} (memory storage is for development and tests)`);
  }
  const s3Endpoint = read('S3_ENDPOINT');
  const s3Region = read('S3_REGION') ?? CONFIG_DEFAULTS.s3Region;
  const s3Bucket = read('S3_BUCKET') ?? CONFIG_DEFAULTS.s3Bucket;
  const s3AccessKeyId = secret('S3_ACCESS_KEY_ID');
  const s3SecretAccessKey = secret('S3_SECRET_ACCESS_KEY');
  const s3ForcePathStyle = read('S3_FORCE_PATH_STYLE') ?? true;
  let storage: StorageConfig = { driver: 'memory', bucket: s3Bucket };
  if (storageDriver === 's3') {
    for (const key of ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      if (!isSet(key)) problem(key, 'is required when STORAGE_DRIVER is "s3"');
    }
    storage = {
      driver: 's3',
      endpoint: s3Endpoint ?? '',
      region: s3Region,
      bucket: s3Bucket,
      accessKeyId: s3AccessKeyId ?? '',
      secretAccessKey: s3SecretAccessKey ?? '',
      forcePathStyle: s3ForcePathStyle,
    };
  }

  // --- extension ids -----------------------------------------------------------------------
  const extensionIds = read('ALLOWED_EXTENSION_IDS') ?? [];
  if (extensionIds.some((id) => !EXTENSION_ID.test(id))) {
    problem('ALLOWED_EXTENSION_IDS', 'contains a malformed extension id (each id is 32 characters a-p)');
  }
  if (isDeployed && extensionIds.length === 0 && !invalid.has('ALLOWED_EXTENSION_IDS')) {
    problem('ALLOWED_EXTENSION_IDS', `must list at least one extension id ${where}`);
  }

  // --- sign-in -----------------------------------------------------------------------------
  const googleClientId = secret('GOOGLE_CLIENT_ID');
  const googleClientSecret = secret('GOOGLE_CLIENT_SECRET');
  if (isProduction) {
    if (!isSet('GOOGLE_CLIENT_ID')) problem('GOOGLE_CLIENT_ID', 'is required in production');
    if (!isSet('GOOGLE_CLIENT_SECRET')) problem('GOOGLE_CLIENT_SECRET', 'is required in production');
  } else if (isSet('GOOGLE_CLIENT_ID') !== isSet('GOOGLE_CLIENT_SECRET')) {
    const missing = isSet('GOOGLE_CLIENT_ID') ? 'GOOGLE_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID';
    problem(missing, 'is required when the other Google credential is set');
  }
  const google =
    googleClientId !== undefined && googleClientSecret !== undefined
      ? { clientId: googleClientId, clientSecret: googleClientSecret }
      : null;

  const oidcIssuerOverride = read('OIDC_ISSUER_OVERRIDE') ?? null;
  if (isDeployed && isSet('OIDC_ISSUER_OVERRIDE')) {
    problem('OIDC_ISSUER_OVERRIDE', `must be unset ${where} (development and test only)`);
  }

  const devEnabled = read('AUTH_DEV_ENABLED') ?? false;
  const devAccessCode = secret('AUTH_DEV_ACCESS_CODE') ?? null;
  if (isProduction && devEnabled) problem('AUTH_DEV_ENABLED', 'must be false in production');
  if (env_ === 'staging' && devEnabled && !isSet('AUTH_DEV_ACCESS_CODE')) {
    problem('AUTH_DEV_ACCESS_CODE', 'is required in staging when AUTH_DEV_ENABLED is true');
  }

  const accessTokenTtlSeconds = read('AUTH_ACCESS_TTL_SECONDS') ?? CONFIG_DEFAULTS.accessTokenTtlSeconds;
  const refreshTokenTtlSeconds = read('AUTH_REFRESH_TTL_SECONDS') ?? CONFIG_DEFAULTS.refreshTokenTtlSeconds;
  const sessionTtlSeconds = read('AUTH_SESSION_TTL_SECONDS') ?? CONFIG_DEFAULTS.sessionTtlSeconds;
  if (refreshTokenTtlSeconds < accessTokenTtlSeconds) {
    problem('AUTH_REFRESH_TTL_SECONDS', 'must not be shorter than AUTH_ACCESS_TTL_SECONDS');
  }
  if (sessionTtlSeconds < refreshTokenTtlSeconds) {
    problem('AUTH_SESSION_TTL_SECONDS', 'must not be shorter than AUTH_REFRESH_TTL_SECONDS');
  }

  // --- fixtures ----------------------------------------------------------------------------
  const fixturesBaseUrl = read('FIXTURES_BASE_URL') ?? null;
  const sampleEmployerApiKey = secret('SAMPLE_EMPLOYER_API_KEY') ?? null;
  if (isProduction) {
    if (isSet('FIXTURES_BASE_URL')) problem('FIXTURES_BASE_URL', 'must be unset in production');
    if (isSet('SAMPLE_EMPLOYER_API_KEY')) problem('SAMPLE_EMPLOYER_API_KEY', 'must be unset in production');
  }

  // --- limits, features, retention, rate limits --------------------------------------------
  const autoApplyMaxPerRun = read('AUTO_APPLY_MAX_PER_RUN') ?? CONFIG_DEFAULTS.autoApplyMaxPerRun;
  const autoApplyMaxPerDay = read('AUTO_APPLY_MAX_PER_DAY') ?? CONFIG_DEFAULTS.autoApplyMaxPerDay;
  if (autoApplyMaxPerDay < autoApplyMaxPerRun) {
    problem('AUTO_APPLY_MAX_PER_DAY', 'must not be smaller than AUTO_APPLY_MAX_PER_RUN');
  }

  const config: AppConfig = {
    env: env_,
    server: { host, port, publicApiOrigin },
    database: { url: databaseUrl, driver: databaseDriver, poolMax },
    storage,
    auth: {
      google,
      oidcIssuerOverride,
      devEnabled,
      devAccessCode,
      allowedExtensionRedirects: extensionIds.map((id) => `https://${id}.chromiumapp.org/auth`),
      accessTokenTtlSeconds,
      refreshTokenTtlSeconds,
      sessionTtlSeconds,
      transactionTtlSeconds: CONFIG_DEFAULTS.transactionTtlSeconds,
      handoffCodeTtlSeconds: CONFIG_DEFAULTS.handoffCodeTtlSeconds,
    },
    security: {
      allowedExtensionIds: extensionIds,
      allowedOrigins: extensionIds.map((id) => `chrome-extension://${id}`),
      requireOriginOnWrites: isDeployed,
    },
    limits: {
      maxCvBytes: read('MAX_CV_BYTES') ?? CONFIG_DEFAULTS.maxCvBytes,
      maxJsonBodyBytes: CONFIG_DEFAULTS.maxJsonBodyBytes,
      autoApplyMaxPerRun,
      autoApplyMaxPerDay,
    },
    features: {
      submissionsEnabled: read('SUBMISSIONS_ENABLED') ?? false,
      submissionsFixtureOnly: env_ === 'staging',
      writesKillSwitch: read('WRITES_KILL_SWITCH') ?? false,
      operatorBoardsFile: read('OPERATOR_BOARDS_FILE') ?? null,
    },
    retention: {
      authTransactionsDays:
        read('RETENTION_AUTH_TRANSACTIONS_DAYS') ?? CONFIG_DEFAULTS.retentionAuthTransactionsDays,
      sessionsDays: read('RETENTION_SESSIONS_DAYS') ?? CONFIG_DEFAULTS.retentionSessionsDays,
      idempotencyKeysDays:
        read('RETENTION_IDEMPOTENCY_KEYS_DAYS') ?? CONFIG_DEFAULTS.retentionIdempotencyKeysDays,
      queueJobsDays: read('RETENTION_QUEUE_JOBS_DAYS') ?? CONFIG_DEFAULTS.retentionQueueJobsDays,
      searchRunsDays: read('RETENTION_SEARCH_RUNS_DAYS') ?? CONFIG_DEFAULTS.retentionSearchRunsDays,
      supersededDraftsDays:
        read('RETENTION_SUPERSEDED_DRAFTS_DAYS') ?? CONFIG_DEFAULTS.retentionSupersededDraftsDays,
      expiredJobsDays: read('RETENTION_EXPIRED_JOBS_DAYS') ?? CONFIG_DEFAULTS.retentionExpiredJobsDays,
      auditEventsDays: read('RETENTION_AUDIT_EVENTS_DAYS') ?? CONFIG_DEFAULTS.retentionAuditEventsDays,
    },
    rateLimits: {
      general: {
        max: read('RATE_LIMIT_GENERAL_PER_MINUTE') ?? CONFIG_DEFAULTS.rateLimitGeneralPerMinute,
        windowSeconds: 60,
      },
      auth: {
        max: read('RATE_LIMIT_AUTH_PER_MINUTE') ?? CONFIG_DEFAULTS.rateLimitAuthPerMinute,
        windowSeconds: 60,
      },
      uploads: {
        max: read('RATE_LIMIT_UPLOADS_PER_HOUR') ?? CONFIG_DEFAULTS.rateLimitUploadsPerHour,
        windowSeconds: 3_600,
      },
      searchStarts: {
        max: read('RATE_LIMIT_SEARCHES_PER_HOUR') ?? CONFIG_DEFAULTS.rateLimitSearchesPerHour,
        windowSeconds: 3_600,
      },
    },
    fixtures: {
      enabled: fixturesBaseUrl !== null && !isProduction,
      baseUrl: fixturesBaseUrl,
      feedsBaseUrl: fixturesBaseUrl === null ? null : `${fixturesBaseUrl}/feeds`,
      sampleEmployerBaseUrl: fixturesBaseUrl === null ? null : `${fixturesBaseUrl}/sample-employer`,
      sampleEmployerApiKey,
    },
    logging: { level: read('LOG_LEVEL') ?? (env_ === 'test' ? 'silent' : 'info') },
  };

  if (problems.length > 0) throw new ConfigError(problems);
  return deepFreeze(config);
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The process environment, validated. The one place that reads `process.env` for configuration. */
export function loadConfigFromProcess(): AppConfig {
  return loadConfig(process.env);
}
