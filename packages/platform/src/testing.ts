// Test helpers, exported as `@jaa/platform/testing`. Never import this from production code.
import { loadConfig } from './config/index';
import type { AppConfig, DeepPartial } from './config/index';

export { FakeClock } from './clock';
export { createTestLogger } from './logger';
export type { LogEntry, TestLogger } from './logger';
export { MemoryObjectStorage } from './storage/index';
export { decodeAwsChunked, startMemoryS3, startTestObjectStorage } from './testing/memory-s3';
export type {
  MemoryS3,
  MemoryS3Object,
  MemoryS3Options,
  MemoryS3Request,
  TestObjectStorage,
} from './testing/memory-s3';

/** A well-formed extension id (32 characters a-p) that belongs to no real extension. */
export const TEST_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';

/** The environment `createTestConfig` starts from. */
export const TEST_ENV: Readonly<Record<string, string>> = {
  APP_ENV: 'test',
  PORT: '8787',
  PUBLIC_API_ORIGIN: 'http://localhost:8787',
  DATABASE_URL: 'pglite://memory',
  STORAGE_DRIVER: 'memory',
  S3_BUCKET: 'jaa-test',
  ALLOWED_EXTENSION_IDS: TEST_EXTENSION_ID,
  AUTH_DEV_ENABLED: 'true',
  SUBMISSIONS_ENABLED: 'true',
  LOG_LEVEL: 'silent',
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function merge(base: unknown, override: unknown): unknown {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) out[key] = merge(base[key], value);
  return out;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) deepFreeze(item);
  }
  return value;
}

/**
 * A valid test-mode AppConfig: in-memory object storage, `pglite://memory`, dev sign-in on, one allowed
 * extension id, silent logging. `overrides` is merged deeply on top (arrays and null replace); the
 * merged result is NOT re-validated, so a test can also build deliberately odd configurations.
 */
export function createTestConfig(overrides: DeepPartial<AppConfig> = {}): AppConfig {
  return deepFreeze(merge(loadConfig(TEST_ENV), overrides) as AppConfig);
}
