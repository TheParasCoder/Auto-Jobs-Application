import { isIP } from 'node:net';

import type { AppEnv } from '@jaa/contracts';

import {
  isLoopbackHostName,
  isPrivateHostName,
  isPrivateNetworkAddress,
  normaliseHostName,
} from '../http/hosts';
import { assertSafeUrl, SafeFetchError } from '../http/safe-fetch';
import type { StorageConfig } from '../storage/index';
import {
  CONFIG_DEFAULTS,
  DATABASE_PASSWORD_MIN_LENGTH,
  ENV_KEYS,
  ENV_SCHEMA,
  EXAMPLE_SECRET_VALUES,
  SECRET_MIN_DISTINCT_CHARACTERS,
  SECRET_MIN_LENGTH,
} from './schema';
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

/** `<digits>-<id>.apps.googleusercontent.com`: the only shape Google issues for an OAuth web client. */
const GOOGLE_CLIENT_ID = /^\d{6,}-[a-z0-9]{16,}\.apps\.googleusercontent\.com$/;

const EXAMPLE_SECRETS: ReadonlySet<string> = new Set(EXAMPLE_SECRET_VALUES);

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
// Seven letters or more: random text does not contain these by chance, so they match anywhere
// once punctuation is removed ("change-me", "CHANGE_ME").
const PLACEHOLDER_PHRASES = [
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
] as const;
// Short words turn up inside generated secrets (about 1 in 10,000 forty-character keys contained
// "todo", "xxxx" or "dummy"), so they only count as a whole word between separators.
const PLACEHOLDER_WORDS: ReadonlySet<string> = new Set(['todo', 'dummy', 'tbd', 'fixme']);
// Staging and production only: words a development or documentation value is made of.
const STRICT_PHRASES = ['password', 'secret', 'sample'] as const;
const STRICT_WORDS: ReadonlySet<string> = new Set(['paste', 'mock', 'fake', 'local', 'here']);

const DIGIT_RUN = '0123456789'.repeat(30);

/**
 * `changeme`, `<your-secret>`, `xxxxxxxx`, `aaaaaaaa` and friends. `strict` adds the vocabulary of
 * development and documentation values (`local`, `mock`, `fake`, `paste`, `here`, `sample`,
 * `password`, `secret`); `loadConfig` uses it in staging and production.
 */
export function looksLikePlaceholder(value: string, options: { strict?: boolean } = {}): boolean {
  const strict = options.strict === true;
  const trimmed = value.trim();
  if (/^<.*>$/.test(trimmed) || /^\$\{.*\}$/.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  const normalised = lower.replace(/[^a-z0-9]/g, '');
  if (normalised === '' || PLACEHOLDER_EXACT.has(normalised)) return true;
  if (/^(.)\1*$/.test(normalised)) return true;
  if (/^\d+$/.test(normalised) && DIGIT_RUN.includes(normalised)) return true;
  if (PLACEHOLDER_PHRASES.some((part) => normalised.includes(part))) return true;
  if (strict && STRICT_PHRASES.some((part) => normalised.includes(part))) return true;
  // Whole words: split at separators, ignore digits around a word ("local01", "2fake").
  const words = lower
    .split(/[^a-z0-9]+/)
    .map((word) => word.replace(/^\d+|\d+$/g, ''))
    .filter((word) => word !== '');
  return words.some(
    (word) => /^x{4,}$/.test(word) || PLACEHOLDER_WORDS.has(word) || (strict && STRICT_WORDS.has(word)),
  );
}

function distinctCharacters(value: string): number {
  return new Set(value).size;
}

/** localhost, an address literal, or a name that only resolves inside a private network. */
function isLocalOrIpHost(hostname: string): boolean {
  const host = normaliseHostName(hostname);
  return host === 'localhost' || isIP(host) !== 0 || isPrivateHostName(host);
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

export interface SuspectEnvKey {
  /** A key that is set but is not a configuration key. */
  readonly key: string;
  /** The configuration key it was probably meant to be. */
  readonly similarTo: EnvKey;
}

const KNOWN_KEYS: ReadonlySet<string> = new Set(ENV_KEYS);
// Key families that only this configuration uses: an unknown key in one of them is a mistake.
const OWN_PREFIXES = ['AUTH_', 'S3_', 'RATE_LIMIT_', 'RETENTION_', 'WRITES_', 'SUBMISSIONS_'] as const;
const ENV_KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_unused, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(substitution, (previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1));
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/**
 * Keys that are set, are not configuration keys, and look like one: a known key in another case,
 * within two edits of one (`WRITE_KILL_SWITCH`), or inside a key family only this configuration
 * uses (`S3_`, `AUTH_`, `RATE_LIMIT_`, `RETENTION_`, `WRITES_`, `SUBMISSIONS_`). Unknown keys in
 * general are fine: a process receives the whole site file and the shell's own variables.
 * `loadConfig` turns each finding into an error in staging and production; elsewhere the caller
 * may log them. Sorted by key.
 */
export function findSuspectEnvKeys(env: EnvSource): SuspectEnvKey[] {
  const found: SuspectEnvKey[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (KNOWN_KEYS.has(key) || value === undefined || value.trim() === '' || !ENV_KEY_NAME.test(key)) {
      continue;
    }
    const upper = key.toUpperCase();
    let similarTo: EnvKey | undefined;
    let best = Number.POSITIVE_INFINITY;
    for (const candidate of ENV_KEYS) {
      // Short keys (PORT, HOST) sit one or two edits from ordinary variables such as HOME and PATH.
      const limit = candidate.length >= 8 ? 2 : candidate.length >= 5 ? 1 : -1;
      if (Math.abs(candidate.length - upper.length) > limit) continue;
      const distance = editDistance(upper, candidate);
      // Windows reads environment names without regard to case: there the other spelling IS the key.
      if (distance === 0 && env[candidate] === value) continue;
      if (distance <= limit && distance < best) {
        best = distance;
        similarTo = candidate;
      }
    }
    if (similarTo === undefined) {
      const prefix = OWN_PREFIXES.find((entry) => upper.startsWith(entry));
      if (prefix !== undefined) {
        for (const candidate of ENV_KEYS) {
          if (!candidate.startsWith(prefix)) continue;
          const distance = editDistance(upper, candidate);
          if (distance < best) {
            best = distance;
            similarTo = candidate;
          }
        }
      }
    }
    if (similarTo !== undefined) found.push({ key, similarTo });
  }
  return found.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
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

  // --- environment -------------------------------------------------------------------------
  if (!isSet('APP_ENV')) problem('APP_ENV', 'is required');
  const appEnv = read('APP_ENV');
  // Every other rule depends on the environment, so there is nothing sensible to check without it.
  if (appEnv === undefined) throw new ConfigError(problems);
  const env_: AppEnv = appEnv;
  const isProduction = env_ === 'production';
  const isDeployed = env_ === 'production' || env_ === 'staging';
  const where = isProduction ? 'in production' : 'in staging and production';

  // APP_ENV comes from the operator's site file and switches every fail-closed rule below. The
  // deployed image always sets NODE_ENV=production, so one wrong word in the site file must not be
  // able to turn a public server into a development one.
  if (!isDeployed && env['NODE_ENV']?.trim().toLowerCase() === 'production') {
    problem('APP_ENV', 'must be staging or production when NODE_ENV is production (a deployed build)');
  }

  const secret = (
    key: Exclude<keyof typeof SECRET_MIN_LENGTH, 'GOOGLE_CLIENT_ID'>,
    options: { identifier?: boolean } = {},
  ): string | undefined => {
    const value = read(key);
    if (value === undefined) return undefined;
    const min = SECRET_MIN_LENGTH[key];
    if (value.length < min) {
      problem(key, `is shorter than the minimum of ${min} characters`);
      return undefined;
    }
    if (isDeployed && EXAMPLE_SECRETS.has(value)) {
      problem(key, `is an example value printed in the repository; generate a real one ${where}`);
      return undefined;
    }
    if (looksLikePlaceholder(value, { strict: isDeployed })) {
      problem(key, 'looks like a placeholder; set a real value');
      return undefined;
    }
    // An identifier (the storage access key id) is not random; a secret must be.
    if (
      isDeployed &&
      options.identifier !== true &&
      distinctCharacters(value) < SECRET_MIN_DISTINCT_CHARACTERS
    ) {
      problem(
        key,
        `has fewer than ${SECRET_MIN_DISTINCT_CHARACTERS} different characters; generate a random value`,
      );
      return undefined;
    }
    return value;
  };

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
  } else if (!isLocalOrIpHost(new URL(publicApiOrigin).hostname)) {
    // A development or test server that answers on a public name has every fail-closed rule off.
    problem(
      'PUBLIC_API_ORIGIN',
      'names a public host, which needs APP_ENV staging or production; use localhost, an IP address or a private name',
    );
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
      const url = new URL(databaseUrl);
      const password = decodeURIComponentSafe(url.password);
      if (password === '') {
        problem('DATABASE_URL', `must contain a password ${where}`);
      } else if (password.length < DATABASE_PASSWORD_MIN_LENGTH) {
        problem(
          'DATABASE_URL',
          `must contain a password of at least ${DATABASE_PASSWORD_MIN_LENGTH} characters ${where}`,
        );
      } else if (password === decodeURIComponentSafe(url.username)) {
        problem('DATABASE_URL', 'must not use the user name as the password');
      } else if (EXAMPLE_SECRETS.has(password) || looksLikePlaceholder(password, { strict: true })) {
        problem('DATABASE_URL', 'contains a placeholder or example password; set a real one');
      } else if (distinctCharacters(password) < SECRET_MIN_DISTINCT_CHARACTERS) {
        problem(
          'DATABASE_URL',
          `contains a password with fewer than ${SECRET_MIN_DISTINCT_CHARACTERS} different characters`,
        );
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
  if (isDeployed && s3Endpoint !== undefined) {
    const url = new URL(s3Endpoint);
    const endpointHost = normaliseHostName(url.hostname);
    // Plain http is for the storage service of the same private network (the Compose service).
    const insidePrivateNetwork =
      isIP(endpointHost) !== 0 ? isPrivateNetworkAddress(endpointHost) : isPrivateHostName(endpointHost);
    if (url.protocol !== 'https:' && !insidePrivateNetwork) {
      problem('S3_ENDPOINT', `must use https ${where} unless it is a service inside the private network`);
    }
  }
  const s3Region = read('S3_REGION') ?? CONFIG_DEFAULTS.s3Region;
  const s3Bucket = read('S3_BUCKET') ?? CONFIG_DEFAULTS.s3Bucket;
  const s3AccessKeyId = secret('S3_ACCESS_KEY_ID', { identifier: true });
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
  // The client id is an identifier, not a secret: development may point it at the mock provider's
  // client. Staging and production always talk to Google, so there it must be a Google client id.
  let googleClientId = read('GOOGLE_CLIENT_ID');
  if (googleClientId !== undefined) {
    const min = SECRET_MIN_LENGTH.GOOGLE_CLIENT_ID;
    if (googleClientId.length < min) {
      problem('GOOGLE_CLIENT_ID', `is shorter than the minimum of ${min} characters`);
      googleClientId = undefined;
    } else if (
      isDeployed &&
      (EXAMPLE_SECRETS.has(googleClientId) ||
        !GOOGLE_CLIENT_ID.test(googleClientId) ||
        /^0+-/.test(googleClientId))
    ) {
      problem(
        'GOOGLE_CLIENT_ID',
        `must be a real Google OAuth client id (<number>-<id>.apps.googleusercontent.com) ${where}`,
      );
      googleClientId = undefined;
    }
  }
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
  // Development and test: the demo sign-in without a code is for this machine only.
  if (
    !isDeployed &&
    devEnabled &&
    !isSet('AUTH_DEV_ACCESS_CODE') &&
    !isLoopbackHostName(normaliseHostName(host))
  ) {
    problem(
      'AUTH_DEV_ACCESS_CODE',
      'is required when AUTH_DEV_ENABLED is true and HOST is not a loopback address',
    );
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
  let trustedInternalOrigins: string[] = [];
  if (isProduction) {
    if (isSet('FIXTURES_BASE_URL')) problem('FIXTURES_BASE_URL', 'must be unset in production');
    if (isSet('SAMPLE_EMPLOYER_API_KEY')) problem('SAMPLE_EMPLOYER_API_KEY', 'must be unset in production');
  } else if (fixturesBaseUrl !== null) {
    const url = new URL(fixturesBaseUrl);
    const fixturesHost = normaliseHostName(url.hostname);
    // A service name of the same private network (http://fixtures:8790 in the staging stack).
    if (isIP(fixturesHost) === 0 && isPrivateHostName(fixturesHost)) trustedInternalOrigins = [url.origin];
    // The same options the provider adapters pass: an address the hardened fetch would refuse must
    // stop the process here, not surface as "blocked" on the first feed refresh.
    try {
      assertSafeUrl(`${fixturesBaseUrl}/feeds`, {
        allowedHosts: [url.host],
        allowLoopbackHttp: url.protocol === 'http:',
        trustedInternalOrigins,
      });
    } catch (error) {
      if (!(error instanceof SafeFetchError)) throw error;
      problem(
        'FIXTURES_BASE_URL',
        'is an address the server refuses to call: use https with a public host name, http://127.0.0.1:<port>, or the service name inside the same private network (http://fixtures:8790)',
      );
    }
  }

  // --- limits, features, retention, rate limits --------------------------------------------
  const autoApplyMaxPerRun = read('AUTO_APPLY_MAX_PER_RUN') ?? CONFIG_DEFAULTS.autoApplyMaxPerRun;
  const autoApplyMaxPerDay = read('AUTO_APPLY_MAX_PER_DAY') ?? CONFIG_DEFAULTS.autoApplyMaxPerDay;
  if (autoApplyMaxPerDay < autoApplyMaxPerRun) {
    problem('AUTO_APPLY_MAX_PER_DAY', 'must not be smaller than AUTO_APPLY_MAX_PER_RUN');
  }

  const logLevel = read('LOG_LEVEL') ?? (env_ === 'test' ? 'silent' : 'info');
  if (isDeployed && logLevel === 'silent') {
    problem('LOG_LEVEL', `must not be "silent" ${where}: a server without logs cannot be operated`);
  }

  // A safety switch that is spelled wrongly is ignored without a word (WRITE_KILL_SWITCH=true
  // stops nothing). Staging and production refuse to start; elsewhere see findSuspectEnvKeys.
  if (isDeployed) {
    for (const suspect of findSuspectEnvKeys(env)) {
      problems.push({
        key: suspect.key,
        reason: `is not a configuration key; did you mean ${suspect.similarTo}?`,
      });
    }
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
      trustedInternalOrigins,
    },
    worker: {
      concurrency: read('WORKER_CONCURRENCY') ?? CONFIG_DEFAULTS.workerConcurrency,
      pollMs: read('WORKER_POLL_MS') ?? CONFIG_DEFAULTS.workerPollMs,
    },
    logging: { level: logLevel },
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

/**
 * The process environment, validated. The one place that reads `process.env` for configuration.
 * In development and test a key that looks like a mistyped configuration key is reported on
 * stderr by name (in staging and production `loadConfig` refuses to start instead).
 */
export function loadConfigFromProcess(): AppConfig {
  const config = loadConfig(process.env);
  for (const suspect of findSuspectEnvKeys(process.env)) {
    process.stderr.write(
      `configuration warning: ${suspect.key} is set but is not a configuration key; did you mean ${suspect.similarTo}?
`,
    );
  }
  return config;
}
