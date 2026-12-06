import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertSafeUrl } from '../http/safe-fetch';
import { createTestConfig, TEST_EXTENSION_ID } from '../testing';
import {
  ConfigError,
  findSuspectEnvKeys,
  loadConfig,
  loadConfigFromProcess,
  looksLikePlaceholder,
} from './load';
import { ENV_KEYS, EXAMPLE_SECRET_VALUES } from './schema';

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
      trustedInternalOrigins: [],
    });
    expect(config.worker).toEqual({ concurrency: 2, pollMs: 1000 });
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
      trustedInternalOrigins: ['http://fixtures:8790'],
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
        WORKER_CONCURRENCY: '4',
        WORKER_POLL_MS: '250',
      }),
    );
    expect(config.worker).toEqual({ concurrency: 4, pollMs: 250 });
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
  const examples: Record<string, string> = {};
  const documented = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^(#\s?)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    documented.add(match[2]!);
    examples[match[2]!] ??= match[3]!;
    if (match[1] === undefined) active[match[2]!] = match[3]!;
  }
  // Read by a process directly, not through the configuration schema.
  const otherProcessKeys = [
    'NODE_ENV',
    'GIT_SHA',
    'FIXTURES_PUBLIC_URL',
    'MOCK_OIDC_CLIENT_ID',
    'MOCK_OIDC_CLIENT_SECRET',
    'MOCK_OIDC_REDIRECT_URIS',
  ];
  const secretKeys = [
    'S3_ACCESS_KEY_ID',
    'S3_SECRET_ACCESS_KEY',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'AUTH_DEV_ACCESS_CODE',
    'SAMPLE_EMPLOYER_API_KEY',
  ];

  it('documents every configuration key, the keys other processes read, and nothing unknown', () => {
    expect([...documented].sort()).toEqual([...ENV_KEYS, ...otherProcessKeys].sort());
  });

  it('loads as a working development configuration', () => {
    const config = loadConfig(active);
    expect(config.env).toBe('development');
    expect(config.auth.devEnabled).toBe(true);
    expect(config.security.allowedOrigins).toHaveLength(1);
    // The default must suit an API and a worker that are two processes: no PGlite directory.
    expect(active['DATABASE_URL']).toBeUndefined();
    expect(findSuspectEnvKeys(active)).toEqual([]);
  });

  it('loads in development with every commented example switched on', () => {
    const config = loadConfig({
      ...examples,
      APP_ENV: 'development',
      NODE_ENV: 'development',
      STORAGE_DRIVER: 's3',
    });
    expect(config.storage.driver).toBe('s3');
    expect(config.database.driver).toBe('postgres');
    expect(config.auth.google).not.toBeNull();
    expect(config.fixtures.enabled).toBe(true);
  });

  it('is rejected when used unchanged in production', () => {
    expect(() => loadConfig({ ...active, APP_ENV: 'production' })).toThrow(ConfigError);
  });

  it('lists every example secret it prints, and staging and production refuse each of them', () => {
    for (const key of secretKeys) {
      expect(EXAMPLE_SECRET_VALUES, key).toContain(examples[key]);
    }
    expect(EXAMPLE_SECRET_VALUES).toContain(decodeURIComponent(new URL(examples['DATABASE_URL']!).password));
    for (const key of secretKeys) {
      expect(failure(staging({ [key]: examples[key] })).keys, `staging ${key}`).toContain(key);
      if (key !== 'AUTH_DEV_ACCESS_CODE' && key !== 'SAMPLE_EMPLOYER_API_KEY') {
        expect(failure(production({ [key]: examples[key] })).keys, `production ${key}`).toEqual([key]);
      }
    }
    for (const env of [production, staging]) {
      const database = examples['DATABASE_URL']!.replace('127.0.0.1', 'db');
      expect(failure(env({ DATABASE_URL: database })).keys).toEqual(['DATABASE_URL']);
    }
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

describe('loadConfig: the fixtures address is one the hardened fetch accepts', () => {
  it('trusts the Compose service origin in staging, with exactly the options the adapters pass', () => {
    const config = loadConfig(staging());
    const url = new URL(config.fixtures.feedsBaseUrl!);
    expect(
      assertSafeUrl(`${config.fixtures.feedsBaseUrl}/greenhouse/v1/boards/acme/jobs`, {
        allowedHosts: [url.host],
        allowLoopbackHttp: url.protocol === 'http:',
        trustedInternalOrigins: config.fixtures.trustedInternalOrigins,
      }).host,
    ).toBe('fixtures:8790');
  });

  it('accepts the public https route and a loopback address, without trusting anything', () => {
    for (const base of ['https://staging-api.jobassistant.example.org/fixtures', 'http://127.0.0.1:8790']) {
      const config = loadConfig(staging({ FIXTURES_BASE_URL: base }));
      expect(config.fixtures.baseUrl).toBe(base);
      expect(config.fixtures.trustedInternalOrigins).toEqual([]);
    }
  });

  it.each([
    ['plain http to a public name', 'http://fixtures.jobassistant.example.org'],
    ['an address literal', 'http://10.0.0.5:8790'],
    ['an https address literal', 'https://10.0.0.5'],
    ['the metadata address', 'http://169.254.169.254'],
    ['a restricted portal', 'https://www.linkedin.com/fixtures'],
  ])('rejects %s at start-up in staging and development', (_label, base) => {
    expect(failure(staging({ FIXTURES_BASE_URL: base })).keys).toEqual(['FIXTURES_BASE_URL']);
    expect(failure({ APP_ENV: 'development', FIXTURES_BASE_URL: base }).keys).toEqual(['FIXTURES_BASE_URL']);
  });

  it('never trusts an origin in production', () => {
    expect(loadConfig(production()).fixtures.trustedInternalOrigins).toEqual([]);
  });
});

describe('loadConfig: example and weak secrets in staging and production', () => {
  const weak: [string, Env][] = [
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'dev-local-storage-credential-01' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'test-secret-key' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'password1234' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'secretsecret' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'jaa-local-dev-secret-key' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'abababababababab' }],
    ['S3_ACCESS_KEY_ID', { S3_ACCESS_KEY_ID: 'jaa-local-dev-access' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa:pw@db:5432/jaa' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa:jaa@db:5432/jaa' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa:password1@db:5432/jaa' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa-database-user:jaa-database-user@db:5432/jaa' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa:jaa-local-dev-password@db:5432/jaa' }],
    ['DATABASE_URL', { DATABASE_URL: 'postgres://jaa:aaaaaaaaaaaaaaab@db:5432/jaa' }],
  ];

  it.each(weak)('rejects a weak %s (%#)', (key, overrides) => {
    expect(failure(production(overrides)).keys).toEqual([key]);
    expect(failure(staging(overrides)).keys).toEqual([key]);
  });

  it.each([
    'local-dev-sign-in-code-01',
    'passwordpassword',
    'abababababababab',
    'aaaaaaaaaaaaaaab',
    'paste-the-access-code-here',
  ])('rejects the staging access code %s', (code) => {
    expect(failure(staging({ AUTH_DEV_ACCESS_CODE: code })).keys).toEqual(['AUTH_DEV_ACCESS_CODE']);
  });

  it.each([
    [
      'the example client id',
      { GOOGLE_CLIENT_ID: '000000000000-abcdefghijklmnop.apps.googleusercontent.com' },
      'GOOGLE_CLIENT_ID',
    ],
    ['a mock client id', { GOOGLE_CLIENT_ID: 'mock-client-id-01' }, 'GOOGLE_CLIENT_ID'],
    [
      'a client id of another domain',
      { GOOGLE_CLIENT_ID: '812345678901-q7w8e9r0t1y2u3i4o5p6.apps.example.org' },
      'GOOGLE_CLIENT_ID',
    ],
    [
      'the example client secret',
      { GOOGLE_CLIENT_SECRET: 'paste-the-client-secret-here' },
      'GOOGLE_CLIENT_SECRET',
    ],
    ['a mock client secret', { GOOGLE_CLIENT_SECRET: 'mock-client-secret-0001' }, 'GOOGLE_CLIENT_SECRET'],
  ] as [string, Env, string][])('production rejects %s', (_label, overrides, key) => {
    expect(failure(production(overrides)).keys).toEqual([key]);
  });

  it('keeps accepting generated secrets, including the hex values the server bootstrap writes', () => {
    const generated = {
      DATABASE_URL: 'postgres://jaa:3f9a1c0b7e5d2a4486b0c9d1e7f3a25b6c8d0e1f2a3b4c5d@postgres:5432/jaa',
      S3_ACCESS_KEY_ID: 'jaa4f1c9b2e7a6d3058',
      S3_SECRET_ACCESS_KEY: '9c1e7a3b5d0f2468ace13579bdf02468ace13579bdf0246813579bdf02468ace',
      AUTH_DEV_ACCESS_CODE: '7b3e9a1c5d0f2468ace1357b',
      SAMPLE_EMPLOYER_API_KEY: '0f1e2d3c4b5a69788796a5b4c3d2e1f00f1e2d3c4b5a6978',
    };
    expect(loadConfig(staging(generated)).auth.devAccessCode).toBe(generated.AUTH_DEV_ACCESS_CODE);
    // Random text that merely contains a short placeholder word is a real secret.
    for (const value of [
      'Qtodo81LmZx4VbN7kRw2',
      'kRxxxx7Lm2Qp9Zt4VbN8',
      'q9Dummy4Zt7Lm2VbN8kR',
      'mQhere7Lfake2mockZ9t4',
    ]) {
      expect(looksLikePlaceholder(value), value).toBe(false);
      expect(looksLikePlaceholder(value, { strict: true }), value).toBe(false);
      expect(loadConfig(production({ S3_SECRET_ACCESS_KEY: value })).env).toBe('production');
    }
  });

  it('leaves development values alone', () => {
    const config = loadConfig({
      APP_ENV: 'development',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'http://127.0.0.1:7070',
      S3_ACCESS_KEY_ID: 'jaa-local-dev-access',
      S3_SECRET_ACCESS_KEY: 'jaa-local-dev-secret-key',
      DATABASE_URL: 'postgres://jaa:jaa-local-dev-password@127.0.0.1:5432/jaa',
      SAMPLE_EMPLOYER_API_KEY: 'se-dev-key-acme-demo-not-a-secret',
      GOOGLE_CLIENT_ID: 'jaa-dev-client.apps.example.invalid',
      GOOGLE_CLIENT_SECRET: 'jaa-dev-client-secret-not-a-secret',
      OIDC_ISSUER_OVERRIDE: 'http://127.0.0.1:8790/oidc',
    });
    expect(config.auth.google?.clientId).toBe('jaa-dev-client.apps.example.invalid');
  });
});

describe('loadConfig: APP_ENV is cross-checked', () => {
  it('refuses a development or test configuration in a production build', () => {
    expect(failure({ APP_ENV: 'development', NODE_ENV: 'production' }).keys).toEqual(['APP_ENV']);
    expect(failure({ APP_ENV: 'test', NODE_ENV: ' Production ' }).keys).toEqual(['APP_ENV']);
    expect(loadConfig(production({ NODE_ENV: 'production' })).env).toBe('production');
    expect(loadConfig(staging({ NODE_ENV: 'production' })).env).toBe('staging');
    expect(loadConfig({ APP_ENV: 'development', NODE_ENV: 'development' }).env).toBe('development');
    expect(loadConfig({ APP_ENV: 'test', NODE_ENV: 'test' }).env).toBe('test');
  });

  it('needs a loopback HOST or an access code for dev sign-in outside staging', () => {
    for (const host of ['0.0.0.0', '::', '192.168.1.20', 'api.internal']) {
      expect(failure({ APP_ENV: 'development', HOST: host, AUTH_DEV_ENABLED: 'true' }).keys, host).toEqual([
        'AUTH_DEV_ACCESS_CODE',
      ]);
    }
    for (const host of ['127.0.0.1', '127.0.0.2', '::1', 'localhost']) {
      expect(
        loadConfig({ APP_ENV: 'development', HOST: host, AUTH_DEV_ENABLED: 'true' }).auth.devEnabled,
      ).toBe(true);
    }
    expect(
      loadConfig({
        APP_ENV: 'development',
        HOST: '0.0.0.0',
        AUTH_DEV_ENABLED: 'true',
        AUTH_DEV_ACCESS_CODE: 'local-dev-sign-in-code-01',
      }).auth.devAccessCode,
    ).toBe('local-dev-sign-in-code-01');
    expect(loadConfig({ APP_ENV: 'development', HOST: '0.0.0.0' }).auth.devEnabled).toBe(false);
  });

  it('refuses a public host name as the API origin outside staging and production', () => {
    for (const origin of ['https://api.jobassistant.example.org', 'http://api.jobassistant.example.org']) {
      expect(failure({ APP_ENV: 'development', PUBLIC_API_ORIGIN: origin }).keys).toEqual([
        'PUBLIC_API_ORIGIN',
      ]);
      expect(failure({ APP_ENV: 'test', PUBLIC_API_ORIGIN: origin }).keys).toEqual(['PUBLIC_API_ORIGIN']);
    }
    for (const origin of [
      'http://localhost:8787',
      'http://127.0.0.1:8787',
      'http://192.168.1.20:8787',
      'https://api.jaa.test',
      'http://api:8787',
    ]) {
      expect(loadConfig({ APP_ENV: 'development', PUBLIC_API_ORIGIN: origin }).server.publicApiOrigin).toBe(
        origin,
      );
    }
  });
});

describe('loadConfig: origin, endpoint and log level rules', () => {
  it.each([
    'https://localhost..',
    'https://localhost.',
    'https://my-app.home.arpa',
    'https://a.b.corp',
    'https://api.home',
    'https://api.intranet',
    'https://api.example',
  ])('production rejects the private origin %s', (origin) => {
    expect(failure(production({ PUBLIC_API_ORIGIN: origin })).keys).toEqual(['PUBLIC_API_ORIGIN']);
  });

  it('refuses silent logging in staging and production', () => {
    expect(failure(production({ LOG_LEVEL: 'silent' })).keys).toEqual(['LOG_LEVEL']);
    expect(failure(staging({ LOG_LEVEL: 'silent' })).keys).toEqual(['LOG_LEVEL']);
    expect(loadConfig({ APP_ENV: 'development', LOG_LEVEL: 'silent' }).logging.level).toBe('silent');
  });

  it('requires https for a storage endpoint outside the private network', () => {
    for (const endpoint of [
      'http://s3.eu-central-1.amazonaws.com',
      'http://93.184.216.34:9000',
      'http://203.0.113.10:9000',
      'http://169.254.169.254',
    ]) {
      expect(failure(production({ S3_ENDPOINT: endpoint })).keys, endpoint).toEqual(['S3_ENDPOINT']);
      expect(failure(staging({ S3_ENDPOINT: endpoint })).keys, endpoint).toEqual(['S3_ENDPOINT']);
    }
    for (const endpoint of [
      'http://objectstore:7070',
      'http://storage.internal:9000',
      'http://127.0.0.1:7070',
      'http://10.0.0.5:9000',
      'https://s3.eu-central-1.amazonaws.com',
    ]) {
      expect(loadConfig(production({ S3_ENDPOINT: endpoint })).storage).toMatchObject({ endpoint });
    }
    expect(
      loadConfig({
        APP_ENV: 'development',
        STORAGE_DRIVER: 's3',
        S3_ENDPOINT: 'http://s3.eu-central-1.amazonaws.com',
        S3_ACCESS_KEY_ID: 'jaa-local-dev-access',
        S3_SECRET_ACCESS_KEY: 'jaa-local-dev-secret-key',
      }).storage.driver,
    ).toBe('s3');
  });
});

describe('loadConfig: a mistyped key is not ignored', () => {
  it('finds unknown keys that look like configuration keys', () => {
    expect(
      findSuspectEnvKeys({
        WRITE_KILL_SWITCH: 'true',
        writes_kill_switch: 'true',
        SUBMISSION_ENABLED: 'false',
        S3_ENDPIONT: 'http://storage:7070',
        AUTH_DEV_CODE: 'x',
        RATE_LIMIT_GENERAL: '10',
        RETENTION_SESSIONS: '3',
        LOGLEVEL: 'debug',
        APP_ENVS: 'production',
      }).map((entry) => entry.key),
    ).toEqual([
      'APP_ENVS',
      'AUTH_DEV_CODE',
      'LOGLEVEL',
      'RATE_LIMIT_GENERAL',
      'RETENTION_SESSIONS',
      'S3_ENDPIONT',
      'SUBMISSION_ENABLED',
      'WRITE_KILL_SWITCH',
      'writes_kill_switch',
    ]);
    expect(findSuspectEnvKeys({ WRITE_KILL_SWITCH: 'true' })).toEqual([
      { key: 'WRITE_KILL_SWITCH', similarTo: 'WRITES_KILL_SWITCH' },
    ]);
  });

  it('leaves the keys of the site file, the container and the shell alone', () => {
    expect(
      findSuspectEnvKeys({
        ...production(),
        POSTGRES_PASSWORD: 'x',
        JAA_SITE_ADDRESS: 'x',
        JAA_MAX_BODY: '11MB',
        NODE_ENV: 'production',
        NODE_OPTIONS: '--max-old-space-size=192',
        GIT_SHA: 'abc',
        HOME: '/home/node',
        HOSTNAME: 'api',
        PATH: '/usr/bin',
        PWD: '/app',
        TERM: 'xterm',
        TZ: 'UTC',
        LANG: 'C.UTF-8',
        FIXTURES_PUBLIC_URL: 'https://x/fixtures',
        MOCK_OIDC_CLIENT_ID: 'x',
        WORKER_CONCURRENCY: '2',
        // An empty value is unset: nothing to warn about.
        WRITE_KILL_SWITCH: ' ',
      }),
    ).toEqual([]);
  });

  it('is an error in staging and production, and only a finding elsewhere', () => {
    const error = failure(production({ WRITE_KILL_SWITCH: 'true' }));
    expect(error.keys).toEqual(['WRITE_KILL_SWITCH']);
    expect(error.message).toContain('WRITES_KILL_SWITCH');
    expect(failure(staging({ SUBMISSION_ENABLED: 'true' })).keys).toEqual(['SUBMISSION_ENABLED']);
    expect(loadConfig({ APP_ENV: 'development', WRITE_KILL_SWITCH: 'true' }).features.writesKillSwitch).toBe(
      false,
    );
  });
});

describe('loadConfigFromProcess', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('names a mistyped key on stderr in development, without its value', () => {
    for (const key of ENV_KEYS) vi.stubEnv(key, undefined);
    vi.stubEnv('APP_ENV', 'development');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('WRITE_KILL_SWITCH', 'true-Vv88');
    const written: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    expect(loadConfigFromProcess().features.writesKillSwitch).toBe(false);
    expect(written.join('')).toContain('WRITE_KILL_SWITCH');
    expect(written.join('')).toContain('WRITES_KILL_SWITCH');
    expect(written.join('')).not.toContain('Vv88');
  });
});
