import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { createTestConfig, TEST_EXTENSION_ID } from '../testing';
import { ConfigError, loadConfig, looksLikePlaceholder } from './load';
import { ENV_KEYS } from './schema';

const EXT_A = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_B = 'ponmlkjihgfedcbaponmlkjihgfedcba';
const DB_PASSWORD = 'Vq7mRz2LkP9xTw4N';
const S3_SECRET = 'wJalrXUtnFEMIK7MDENGbPxRfiCYzQ8vHs3LdT0u';
const GOOGLE_SECRET = 'GOCSPX-h3Lw9ZrTq2VnB7kYd5MxJp8sAf';
const ACCESS_CODE = 'stg-Rk8mVz3LqP7xTw5N';
const SAMPLE_KEY = 'se-key-Hq4mVz9LkP2xTw7N';

type Env = Record<string, string | undefined>;

function production(overrides: Env = {}): Env {
  return {
    APP_ENV: 'production',
    PUBLIC_API_ORIGIN: 'https://api.jobassistant.example.org',
    DATABASE_URL: `postgres://jaa:${DB_PASSWORD}@db:5432/jaa`,
    STORAGE_DRIVER: 's3',
    S3_ENDPOINT: 'http://storage:7070',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'jaa-cv',
    S3_ACCESS_KEY_ID: 'AKIAJAAPRODSTORAGE01',
    S3_SECRET_ACCESS_KEY: S3_SECRET,
    S3_FORCE_PATH_STYLE: 'true',
    ALLOWED_EXTENSION_IDS: `${EXT_A}, ${EXT_B}`,
    GOOGLE_CLIENT_ID: '812345678901-q7w8e9r0t1y2u3i4o5p6.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: GOOGLE_SECRET,
    ...overrides,
  };
}

function staging(overrides: Env = {}): Env {
  return production({
    APP_ENV: 'staging',
    PUBLIC_API_ORIGIN: 'https://staging-api.jobassistant.example.org',
    GOOGLE_CLIENT_ID: undefined,
    GOOGLE_CLIENT_SECRET: undefined,
    AUTH_DEV_ENABLED: 'true',
    AUTH_DEV_ACCESS_CODE: ACCESS_CODE,
    FIXTURES_BASE_URL: 'http://fixtures:8790',
    SAMPLE_EMPLOYER_API_KEY: SAMPLE_KEY,
    SUBMISSIONS_ENABLED: 'true',
    ...overrides,
  });
}

function failure(env: Env): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error;
    throw error;
  }
  throw new Error('expected loadConfig to throw a ConfigError');
}

describe('loadConfig: valid configurations', () => {
  it('accepts a production configuration and derives origins and redirects', () => {
    const config = loadConfig(production());
    expect(config.env).toBe('production');
    expect(config.server).toEqual({
      host: '0.0.0.0',
      port: 8787,
      publicApiOrigin: 'https://api.jobassistant.example.org',
    });
    expect(config.database).toMatchObject({ driver: 'postgres', poolMax: 5 });
    expect(config.storage).toMatchObject({
      driver: 's3',
      endpoint: 'http://storage:7070',
      forcePathStyle: true,
    });
    expect(config.security.allowedOrigins).toEqual([
      `chrome-extension://${EXT_A}`,
      `chrome-extension://${EXT_B}`,
    ]);
    expect(config.auth.allowedExtensionRedirects).toEqual([
      `https://${EXT_A}.chromiumapp.org/auth`,
      `https://${EXT_B}.chromiumapp.org/auth`,
    ]);
    expect(config.auth).toMatchObject({
      devEnabled: false,
      devAccessCode: null,
      oidcIssuerOverride: null,
      accessTokenTtlSeconds: 600,
      refreshTokenTtlSeconds: 28_800,
      sessionTtlSeconds: 86_400,
      handoffCodeTtlSeconds: 60,
    });
    expect(config.auth.google?.clientSecret).toBe(GOOGLE_SECRET);
    expect(config.security.requireOriginOnWrites).toBe(true);
    expect(config.fixtures).toEqual({
      enabled: false,
      baseUrl: null,
      feedsBaseUrl: null,
      sampleEmployerBaseUrl: null,
      sampleEmployerApiKey: null,
    });
    expect(config.features).toMatchObject({ submissionsEnabled: false, writesKillSwitch: false });
    expect(config.limits.maxCvBytes).toBe(10 * 1024 * 1024);
    expect(config.rateLimits).toEqual({
      general: { max: 240, windowSeconds: 60 },
      auth: { max: 30, windowSeconds: 60 },
      uploads: { max: 20, windowSeconds: 3600 },
      searchStarts: { max: 30, windowSeconds: 3600 },
    });
    expect(config.retention).toEqual({
      authTransactionsDays: 1,
      sessionsDays: 30,
      idempotencyKeysDays: 2,
      queueJobsDays: 14,
      searchRunsDays: 30,
      supersededDraftsDays: 180,
      expiredJobsDays: 90,
      auditEventsDays: 365,
    });
    expect(config.logging.level).toBe('info');
  });

  it('accepts a staging configuration with dev sign-in, an access code and fixtures', () => {
    const config = loadConfig(staging());
    expect(config.env).toBe('staging');
    expect(config.auth).toMatchObject({ google: null, devEnabled: true, devAccessCode: ACCESS_CODE });
    expect(config.fixtures).toEqual({
      enabled: true,
      baseUrl: 'http://fixtures:8790',
      feedsBaseUrl: 'http://fixtures:8790/feeds',
      sampleEmployerBaseUrl: 'http://fixtures:8790/sample-employer',
      sampleEmployerApiKey: SAMPLE_KEY,
    });
    expect(config.features).toMatchObject({ submissionsEnabled: true, submissionsFixtureOnly: true });
  });

  it('gives development safe defaults and treats empty values as unset', () => {
    const config = loadConfig({ APP_ENV: 'development', GOOGLE_CLIENT_ID: '', FIXTURES_BASE_URL: '  ' });
    expect(config.server).toEqual({
      host: '127.0.0.1',
      port: 8787,
      publicApiOrigin: 'http://localhost:8787',
    });
    expect(config.database).toMatchObject({ url: 'pglite://memory', driver: 'pglite' });
    expect(config.storage).toEqual({ driver: 'memory', bucket: 'jaa-cv' });
    expect(config.security.allowedOrigins).toEqual([]);
    expect(config.security.requireOriginOnWrites).toBe(false);
    expect(config.auth.google).toBeNull();
    expect(config.features.submissionsFixtureOnly).toBe(false);
  });

  it('returns a deeply frozen object', () => {
    const config = loadConfig(production());
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.auth.allowedExtensionRedirects)).toBe(true);
    expect(() => {
      (config.features as { submissionsEnabled: boolean }).submissionsEnabled = true;
    }).toThrow(TypeError);
  });

  it('reads overrides for numeric keys', () => {
    const config = loadConfig(
      production({
        PORT: '9000',
        MAX_CV_BYTES: '5242880',
        RATE_LIMIT_GENERAL_PER_MINUTE: '100',
        RETENTION_AUDIT_EVENTS_DAYS: '730',
        AUTH_ACCESS_TTL_SECONDS: '300',
        LOG_LEVEL: 'warn',
        WRITES_KILL_SWITCH: 'true',
        OPERATOR_BOARDS_FILE: '/etc/jaa/boards.json',
      }),
    );
    expect(config.server.port).toBe(9000);
    expect(config.limits.maxCvBytes).toBe(5_242_880);
    expect(config.rateLimits.general.max).toBe(100);
    expect(config.retention.auditEventsDays).toBe(730);
    expect(config.auth.accessTokenTtlSeconds).toBe(300);
    expect(config.logging.level).toBe('warn');
    expect(config.features).toMatchObject({
      writesKillSwitch: true,
      operatorBoardsFile: '/etc/jaa/boards.json',
    });
  });
});

describe('loadConfig: production fails closed', () => {
  const cases: [string, Env, string][] = [
    [
      'an http public origin',
      { PUBLIC_API_ORIGIN: 'http://api.jobassistant.example.org' },
      'PUBLIC_API_ORIGIN',
    ],
    ['an IP public origin', { PUBLIC_API_ORIGIN: 'https://203.0.113.10' }, 'PUBLIC_API_ORIGIN'],
    ['an IPv6 public origin', { PUBLIC_API_ORIGIN: 'https://[2001:db8::1]' }, 'PUBLIC_API_ORIGIN'],
    ['a localhost public origin', { PUBLIC_API_ORIGIN: 'https://localhost:8787' }, 'PUBLIC_API_ORIGIN'],
    ['a missing public origin', { PUBLIC_API_ORIGIN: undefined }, 'PUBLIC_API_ORIGIN'],
    ['dev sign-in switched on', { AUTH_DEV_ENABLED: 'true' }, 'AUTH_DEV_ENABLED'],
    [
      'an OIDC issuer override',
      { OIDC_ISSUER_OVERRIDE: 'https://oidc.jobassistant.example.org' },
      'OIDC_ISSUER_OVERRIDE',
    ],
    [
      'a fixtures URL',
      { FIXTURES_BASE_URL: 'https://fixtures.jobassistant.example.org' },
      'FIXTURES_BASE_URL',
    ],
    ['a sample-employer key', { SAMPLE_EMPLOYER_API_KEY: SAMPLE_KEY }, 'SAMPLE_EMPLOYER_API_KEY'],
    ['a PGlite database', { DATABASE_URL: 'pglite://memory' }, 'DATABASE_URL'],
    ['a PGlite directory database', { DATABASE_URL: 'pglite://.data/pg' }, 'DATABASE_URL'],
    ['a missing database URL', { DATABASE_URL: undefined }, 'DATABASE_URL'],
    [
      'a placeholder database password',
      { DATABASE_URL: 'postgres://jaa:changeme@db:5432/jaa' },
      'DATABASE_URL',
    ],
    ['memory storage', { STORAGE_DRIVER: 'memory' }, 'STORAGE_DRIVER'],
    ['a missing S3 endpoint', { S3_ENDPOINT: undefined }, 'S3_ENDPOINT'],
    ['a missing S3 secret', { S3_SECRET_ACCESS_KEY: undefined }, 'S3_SECRET_ACCESS_KEY'],
    ['a missing Google client id', { GOOGLE_CLIENT_ID: undefined }, 'GOOGLE_CLIENT_ID'],
    ['a missing Google client secret', { GOOGLE_CLIENT_SECRET: undefined }, 'GOOGLE_CLIENT_SECRET'],
    ['no extension ids', { ALLOWED_EXTENSION_IDS: undefined }, 'ALLOWED_EXTENSION_IDS'],
    ['only separators as extension ids', { ALLOWED_EXTENSION_IDS: ' , ,' }, 'ALLOWED_EXTENSION_IDS'],
    ['a short extension id', { ALLOWED_EXTENSION_IDS: 'abcdefghijklmnop' }, 'ALLOWED_EXTENSION_IDS'],
    [
      'an extension id outside a-p',
      { ALLOWED_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnoz' },
      'ALLOWED_EXTENSION_IDS',
    ],
    [
      'one malformed id among valid ones',
      { ALLOWED_EXTENSION_IDS: `${EXT_A},chrome-extension://${EXT_B}` },
      'ALLOWED_EXTENSION_IDS',
    ],
    [
      'a placeholder Google secret',
      { GOOGLE_CLIENT_SECRET: 'changeme-changeme-changeme' },
      'GOOGLE_CLIENT_SECRET',
    ],
    ['a short Google secret', { GOOGLE_CLIENT_SECRET: 'Zq8mVr3' }, 'GOOGLE_CLIENT_SECRET'],
    ['a placeholder S3 secret', { S3_SECRET_ACCESS_KEY: '<your-secret-access-key>' }, 'S3_SECRET_ACCESS_KEY'],
    [
      'a repeated-character S3 secret',
      { S3_SECRET_ACCESS_KEY: 'xxxxxxxxxxxxxxxxxxxxxxxx' },
      'S3_SECRET_ACCESS_KEY',
    ],
  ];

  it.each(cases)('rejects %s', (_label, overrides, key) => {
    const error = failure(production(overrides));
    expect(error.keys).toEqual([key]);
    expect(error.message).toContain(key);
  });
});

describe('loadConfig: staging fails closed', () => {
  it('rejects dev sign-in without an access code', () => {
    const error = failure(staging({ AUTH_DEV_ACCESS_CODE: undefined }));
    expect(error.keys).toEqual(['AUTH_DEV_ACCESS_CODE']);
  });

  it('rejects a short or placeholder access code', () => {
    expect(failure(staging({ AUTH_DEV_ACCESS_CODE: 'Rk8mVz3' })).keys).toEqual(['AUTH_DEV_ACCESS_CODE']);
    expect(failure(staging({ AUTH_DEV_ACCESS_CODE: 'changeme-changeme' })).keys).toEqual([
      'AUTH_DEV_ACCESS_CODE',
    ]);
  });

  it('applies the production rules for origin, database, storage, extension ids and OIDC override', () => {
    const error = failure(
      staging({
        PUBLIC_API_ORIGIN: 'http://10.0.0.5:8787',
        DATABASE_URL: 'pglite://memory',
        STORAGE_DRIVER: 'memory',
        ALLOWED_EXTENSION_IDS: undefined,
        OIDC_ISSUER_OVERRIDE: 'http://127.0.0.1:9999',
      }),
    );
    expect(error.keys.sort()).toEqual([
      'ALLOWED_EXTENSION_IDS',
      'DATABASE_URL',
      'OIDC_ISSUER_OVERRIDE',
      'PUBLIC_API_ORIGIN',
      'STORAGE_DRIVER',
    ]);
  });

  it('rejects a single Google credential', () => {
    expect(failure(staging({ GOOGLE_CLIENT_SECRET: GOOGLE_SECRET })).keys).toEqual(['GOOGLE_CLIENT_ID']);
  });
});

describe('loadConfig: rules that apply everywhere', () => {
  it('rejects a missing or unknown APP_ENV', () => {
    expect(failure({}).keys).toEqual(['APP_ENV']);
    expect(failure({ APP_ENV: 'prod' }).keys).toEqual(['APP_ENV']);
    expect(failure({ APP_ENV: 'Production' }).keys).toEqual(['APP_ENV']);
  });

  it.each([
    ['PUBLIC_API_ORIGIN', 'not a url'],
    ['PUBLIC_API_ORIGIN', 'ftp://api.example.org'],
    ['PUBLIC_API_ORIGIN', 'http://localhost:8787/v1'],
    ['PUBLIC_API_ORIGIN', 'http://user:pw@localhost:8787'],
    ['DATABASE_URL', 'mysql://localhost/jaa'],
    ['DATABASE_URL', 'postgres://'],
    ['S3_ENDPOINT', 'storage:7070'],
    ['S3_ENDPOINT', 'http://storage:7070/?x=1'],
    ['OIDC_ISSUER_OVERRIDE', '//mock'],
    ['FIXTURES_BASE_URL', 'file:///tmp/fixtures'],
    ['PORT', '0'],
    ['PORT', '80a'],
    ['MAX_CV_BYTES', '-1'],
    ['AUTH_DEV_ENABLED', 'yes'],
    ['STORAGE_DRIVER', 'disk'],
    ['LOG_LEVEL', 'verbose'],
    ['S3_BUCKET', 'Has_Upper'],
    ['RETENTION_SESSIONS_DAYS', '0'],
  ])('rejects a malformed %s in development', (key, value) => {
    expect(failure({ APP_ENV: 'development', [key]: value }).keys).toEqual([key]);
  });

  it('rejects weak and placeholder secrets in development too', () => {
    const error = failure({
      APP_ENV: 'development',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'http://127.0.0.1:7070',
      S3_ACCESS_KEY_ID: 'dev-access-key',
      S3_SECRET_ACCESS_KEY: 'changeme',
      SAMPLE_EMPLOYER_API_KEY: 'short',
      AUTH_DEV_ACCESS_CODE: 'password',
    });
    expect(error.keys.sort()).toEqual([
      'AUTH_DEV_ACCESS_CODE',
      'S3_SECRET_ACCESS_KEY',
      'SAMPLE_EMPLOYER_API_KEY',
    ]);
  });

  it('rejects inconsistent token lifetimes', () => {
    expect(
      failure({ APP_ENV: 'test', AUTH_ACCESS_TTL_SECONDS: '3600', AUTH_REFRESH_TTL_SECONDS: '600' }).keys,
    ).toEqual(['AUTH_REFRESH_TTL_SECONDS']);
  });

  it('reports every problem at once', () => {
    const error = failure(
      production({
        PUBLIC_API_ORIGIN: 'http://localhost:8787',
        AUTH_DEV_ENABLED: 'true',
        STORAGE_DRIVER: 'memory',
        FIXTURES_BASE_URL: 'http://127.0.0.1:8790',
      }),
    );
    expect(error.keys.sort()).toEqual([
      'AUTH_DEV_ENABLED',
      'FIXTURES_BASE_URL',
      'PUBLIC_API_ORIGIN',
      'STORAGE_DRIVER',
    ]);
    expect(error.problems.length).toBeGreaterThanOrEqual(5);
    expect(error.message).toMatch(/^Invalid configuration \(\d+ problems\):/);
  });

  it('never echoes a value, secret or not', () => {
    const secrets = {
      DATABASE_URL: 'postgres://jaa:hunter2-Sup3rS3cret@db.internal.example.org:5432/jaa?sslmode=bogus value',
      S3_SECRET_ACCESS_KEY: 'changeme-Zx81QpLm',
      S3_ACCESS_KEY_ID: 'xx',
      GOOGLE_CLIENT_SECRET: 'tiny-Gs3cr3t',
      GOOGLE_CLIENT_ID: 'your-client-id-Qq11',
      AUTH_DEV_ACCESS_CODE: 'Ac0de-short',
      SAMPLE_EMPLOYER_API_KEY: 'placeholder-Kk22-key-value',
      PUBLIC_API_ORIGIN: 'http://user:Pw0rd-In-Url@198.51.100.7:8787/path',
      OIDC_ISSUER_OVERRIDE: 'https://issuer-Oo33.example.org',
      FIXTURES_BASE_URL: 'https://fixtures-Ff44.example.org',
      ALLOWED_EXTENSION_IDS: 'not-an-id-Ee55',
      PORT: '99999999',
      LOG_LEVEL: 'loud-Ll66',
      S3_ENDPOINT: 'nonsense-Nn77',
      AUTH_DEV_ENABLED: 'true',
    };
    const error = failure({ APP_ENV: 'production', STORAGE_DRIVER: 's3', ...secrets });
    expect(error.keys.length).toBeGreaterThanOrEqual(14);
    const rendered = `${error.message}\n${JSON.stringify(error.problems)}\n${String(error.stack)}`;
    for (const value of Object.values(secrets)) {
      if (value === 'true') continue;
      expect(rendered).not.toContain(value);
    }
    for (const fragment of [
      'hunter2',
      'Sup3rS3cret',
      'Zx81QpLm',
      'Gs3cr3t',
      'Qq11',
      'Ac0de',
      'Kk22',
      'Pw0rd',
      'Oo33',
      'Ff44',
      'Ee55',
      'Ll66',
      'Nn77',
      '198.51.100.7',
    ]) {
      expect(rendered).not.toContain(fragment);
    }
  });

  it('recognises placeholders', () => {
    for (const value of [
      'changeme',
      'CHANGE_ME',
      'change-me-please',
      '<secret>',
      '${S3_SECRET}',
      'xxxxxxxx',
      'password',
      'your-secret-here',
      'replace-me',
      '0000000000000000',
      '1234567890123456',
    ]) {
      expect(looksLikePlaceholder(value), value).toBe(true);
    }
    for (const value of [S3_SECRET, GOOGLE_SECRET, 'test-secret-key', 'ci-secret-key', DB_PASSWORD]) {
      expect(looksLikePlaceholder(value), value).toBe(false);
    }
  });
});

describe('.env.example', () => {
  const text = readFileSync(new URL('../../../../.env.example', import.meta.url), 'utf8');
  const active: Record<string, string> = {};
  const documented = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^(#\s?)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    documented.add(match[2]!);
    if (match[1] === undefined) active[match[2]!] = match[3]!;
  }

  it('documents every configuration key and nothing unknown', () => {
    expect([...documented].sort()).toEqual([...ENV_KEYS].sort());
  });

  it('loads as a working development configuration', () => {
    const config = loadConfig(active);
    expect(config.env).toBe('development');
    expect(config.auth.devEnabled).toBe(true);
    expect(config.security.allowedOrigins).toHaveLength(1);
  });

  it('is rejected when used unchanged in production', () => {
    expect(() => loadConfig({ ...active, APP_ENV: 'production' })).toThrow(ConfigError);
  });
});

describe('createTestConfig', () => {
  it('is a valid test configuration with memory storage and an in-memory database', () => {
    const config = createTestConfig();
    expect(config.env).toBe('test');
    expect(config.database).toMatchObject({ url: 'pglite://memory', driver: 'pglite' });
    expect(config.storage).toEqual({ driver: 'memory', bucket: 'jaa-test' });
    expect(config.security.allowedOrigins).toEqual([`chrome-extension://${TEST_EXTENSION_ID}`]);
    expect(config.auth.devEnabled).toBe(true);
    expect(config.logging.level).toBe('silent');
  });

  it('merges overrides deeply and freezes the result', () => {
    const config = createTestConfig({
      limits: { maxCvBytes: 2048 },
      fixtures: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:4010',
        feedsBaseUrl: 'http://127.0.0.1:4010/feeds',
      },
      security: { allowedOrigins: ['chrome-extension://x'] },
    });
    expect(config.limits.maxCvBytes).toBe(2048);
    expect(config.limits.maxJsonBodyBytes).toBe(262_144);
    expect(config.fixtures.feedsBaseUrl).toBe('http://127.0.0.1:4010/feeds');
    expect(config.fixtures.sampleEmployerApiKey).toBeNull();
    expect(config.security.allowedOrigins).toEqual(['chrome-extension://x']);
    expect(Object.isFrozen(config.limits)).toBe(true);
    expect(createTestConfig().limits.maxCvBytes).toBe(10 * 1024 * 1024);
  });
});
