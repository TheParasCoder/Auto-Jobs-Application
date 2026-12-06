import { APP_ENVS } from '@jaa/contracts';
import { z } from 'zod';

import { LOG_LEVELS } from '../logger';

// Every message here is a fixed sentence about the KEY. A message must never contain the value:
// ConfigError is printed at start-up and values can be secrets.

const text = (max = 2048) =>
  z
    .string()
    .max(max, `is longer than ${max} characters`)
    // eslint-disable-next-line no-control-regex
    .regex(/^[^\u0000-\u001f\u007f]*$/, 'must not contain control characters');

const bool = z
  .enum(['true', 'false'], { error: 'must be "true" or "false"' })
  .transform((value) => value === 'true');

const int = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,15}$/, 'must be a whole number')
    .transform(Number)
    .refine((value) => value >= min && value <= max, `must be between ${min} and ${max}`);

function parseUrl(value: string): URL | null {
  // The URL parser strips whitespace and rewrites "\": treat both as malformed instead.
  if (/[\s\\]/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** http(s) URL without credentials, query or fragment; the trailing slash is removed. */
const httpUrl = text()
  .refine((value) => {
    const url = parseUrl(value);
    return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  }, 'must be a valid http(s) URL')
  .refine((value) => {
    const url = parseUrl(value);
    return url === null || (url.username === '' && url.password === '');
  }, 'must not contain credentials')
  .refine((value) => {
    const url = parseUrl(value);
    return url === null || (url.search === '' && url.hash === '');
  }, 'must not contain a query string or fragment')
  .transform((value) => value.replace(/\/+$/, ''));

/** A bare origin: scheme, host and optional port only. */
const origin = httpUrl
  .refine((value) => {
    const url = parseUrl(value);
    return url === null || url.pathname === '/' || url.pathname === '';
  }, 'must be an origin without a path')
  .transform((value) => parseUrl(value)?.origin ?? value);

const databaseUrl = text(4096).refine((value) => {
  if (value.startsWith('pglite://')) return value.length > 'pglite://'.length;
  const url = parseUrl(value);
  return (
    url !== null &&
    (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
    url.hostname !== '' &&
    url.pathname.length > 1
  );
}, 'must be postgres://…, pglite://memory or pglite://<directory>');

const extensionIds = text(4096).transform((value) => [
  ...new Set(
    value
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== ''),
  ),
]);

/**
 * One Zod schema per environment variable (raw string in, typed value out). Empty values count as
 * unset before these run. Cross-key and per-environment rules live in `loadConfig`.
 */
export const ENV_SCHEMA = {
  APP_ENV: z.enum(APP_ENVS, { error: 'must be one of development, test, staging, production' }),
  HOST: text(255).regex(/^[A-Za-z0-9.:-]+$/, 'must be a host name or an IP address'),
  PORT: int(1, 65_535),
  PUBLIC_API_ORIGIN: origin,
  LOG_LEVEL: z.enum(LOG_LEVELS, { error: 'must be one of debug, info, warn, error, silent' }),

  DATABASE_URL: databaseUrl,
  DATABASE_POOL_MAX: int(1, 50),

  STORAGE_DRIVER: z.enum(['s3', 'memory'], { error: 'must be "s3" or "memory"' }),
  S3_ENDPOINT: httpUrl,
  S3_REGION: text(64).regex(/^[a-z0-9-]+$/, 'must be a region name such as us-east-1'),
  S3_BUCKET: text(63).regex(
    /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
    'must be a valid bucket name (3-63 lower-case letters, digits, dots or hyphens)',
  ),
  S3_ACCESS_KEY_ID: text(256),
  S3_SECRET_ACCESS_KEY: text(256),
  S3_FORCE_PATH_STYLE: bool,

  ALLOWED_EXTENSION_IDS: extensionIds,

  GOOGLE_CLIENT_ID: text(512),
  GOOGLE_CLIENT_SECRET: text(512),
  OIDC_ISSUER_OVERRIDE: httpUrl,
  AUTH_DEV_ENABLED: bool,
  AUTH_DEV_ACCESS_CODE: text(256),
  AUTH_ACCESS_TTL_SECONDS: int(60, 3_600),
  AUTH_REFRESH_TTL_SECONDS: int(300, 2_592_000),
  AUTH_SESSION_TTL_SECONDS: int(300, 7_776_000),

  MAX_CV_BYTES: int(1_024, 26_214_400),
  AUTO_APPLY_MAX_PER_RUN: int(1, 100),
  AUTO_APPLY_MAX_PER_DAY: int(1, 500),

  SUBMISSIONS_ENABLED: bool,
  WRITES_KILL_SWITCH: bool,
  OPERATOR_BOARDS_FILE: text(1024),

  FIXTURES_BASE_URL: httpUrl,
  SAMPLE_EMPLOYER_API_KEY: text(256),

  RATE_LIMIT_GENERAL_PER_MINUTE: int(1, 100_000),
  RATE_LIMIT_AUTH_PER_MINUTE: int(1, 100_000),
  RATE_LIMIT_UPLOADS_PER_HOUR: int(1, 100_000),
  RATE_LIMIT_SEARCHES_PER_HOUR: int(1, 100_000),

  RETENTION_AUTH_TRANSACTIONS_DAYS: int(1, 3_650),
  RETENTION_SESSIONS_DAYS: int(1, 3_650),
  RETENTION_IDEMPOTENCY_KEYS_DAYS: int(1, 3_650),
  RETENTION_QUEUE_JOBS_DAYS: int(1, 3_650),
  RETENTION_SEARCH_RUNS_DAYS: int(1, 3_650),
  RETENTION_SUPERSEDED_DRAFTS_DAYS: int(1, 3_650),
  RETENTION_EXPIRED_JOBS_DAYS: int(1, 3_650),
  RETENTION_AUDIT_EVENTS_DAYS: int(1, 3_650),

  WORKER_CONCURRENCY: int(1, 16),
  WORKER_POLL_MS: int(100, 60_000),
} as const;

export type EnvKey = keyof typeof ENV_SCHEMA;
export const ENV_KEYS = Object.keys(ENV_SCHEMA) as readonly EnvKey[];

export type EnvValue<K extends EnvKey> = z.output<(typeof ENV_SCHEMA)[K]>;

/** Defaults that do not depend on the environment (30-api sections 2 to 4, 20-data-model retention). */
export const CONFIG_DEFAULTS = {
  port: 8787,
  databasePoolMax: 5,
  s3Region: 'us-east-1',
  s3Bucket: 'jaa-cv',
  accessTokenTtlSeconds: 600,
  refreshTokenTtlSeconds: 8 * 3_600,
  sessionTtlSeconds: 24 * 3_600,
  transactionTtlSeconds: 600,
  handoffCodeTtlSeconds: 60,
  maxCvBytes: 10 * 1_048_576,
  maxJsonBodyBytes: 262_144,
  autoApplyMaxPerRun: 10,
  autoApplyMaxPerDay: 25,
  rateLimitGeneralPerMinute: 240,
  rateLimitAuthPerMinute: 30,
  rateLimitUploadsPerHour: 20,
  rateLimitSearchesPerHour: 30,
  retentionAuthTransactionsDays: 1,
  retentionSessionsDays: 30,
  retentionIdempotencyKeysDays: 2,
  retentionQueueJobsDays: 14,
  retentionSearchRunsDays: 30,
  retentionSupersededDraftsDays: 180,
  retentionExpiredJobsDays: 90,
  retentionAuditEventsDays: 365,
  workerConcurrency: 2,
  workerPollMs: 1_000,
} as const;

/**
 * Every credential value that is printed somewhere in this repository: `.env.example`,
 * `docker-compose.yml`, the README, the fixture service's development defaults and the examples
 * earlier versions of `.env.example` carried. They work in development and test; staging and
 * production refuse each of them for every secret key and for the database password.
 * `config.test.ts` fails when `.env.example` prints a secret that is missing here.
 */
export const EXAMPLE_SECRET_VALUES: readonly string[] = [
  'jaa-local-dev-access',
  'jaa-local-dev-secret-key',
  'jaa-local-dev-password',
  'local-dev-sign-in-code-01',
  'se-dev-key-acme-demo-not-a-secret',
  'jaa-dev-client.apps.example.invalid',
  'jaa-dev-client-secret-not-a-secret',
  'dev-local-access-key',
  'dev-local-storage-credential-01',
  'local-sample-employer-key-01',
  '000000000000-abcdefghijklmnop.apps.googleusercontent.com',
  'paste-the-client-secret-here',
];

/** Minimum length of the database password in staging and production. */
export const DATABASE_PASSWORD_MIN_LENGTH = 12;

/** Minimum number of different characters in a secret in staging and production. */
export const SECRET_MIN_DISTINCT_CHARACTERS = 6;

/** Minimum lengths of secrets; shorter values are rejected in every environment. */
export const SECRET_MIN_LENGTH = {
  S3_ACCESS_KEY_ID: 3,
  S3_SECRET_ACCESS_KEY: 12,
  GOOGLE_CLIENT_ID: 12,
  GOOGLE_CLIENT_SECRET: 16,
  AUTH_DEV_ACCESS_CODE: 16,
  SAMPLE_EMPLOYER_API_KEY: 16,
} as const satisfies Partial<Record<EnvKey, number>>;
