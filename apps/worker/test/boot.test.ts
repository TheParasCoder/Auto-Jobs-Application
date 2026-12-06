// Start-up of the worker process: tuning from configuration, the storage bucket, the parser check.
import { DEFAULT_JOB_LEASE_MS } from '@jaa/core';
import { ParserUnavailableError } from '@jaa/cv';
import { S3ObjectStorage } from '@jaa/platform';
import type { ObjectStorage } from '@jaa/platform';
import {
  createTestConfig,
  createTestLogger,
  MemoryObjectStorage,
  startMemoryS3,
} from '@jaa/platform/testing';
import { describe, expect, it } from 'vitest';

import { runBootChecks, WORKER_SHUTDOWN_GRACE_MS, workerOptionsFromConfig } from '../src/index';

const parserOk = async (): Promise<void> => undefined;

describe('workerOptionsFromConfig', () => {
  it('takes concurrency and poll interval from the validated configuration', () => {
    const config = createTestConfig({ worker: { concurrency: 5, pollMs: 250 } });
    expect(workerOptionsFromConfig(config)).toEqual({
      concurrency: 5,
      pollMs: 250,
      leaseMs: DEFAULT_JOB_LEASE_MS,
      shutdownGraceMs: WORKER_SHUTDOWN_GRACE_MS,
    });
  });

  it('uses the configuration defaults when nothing is set', () => {
    const config = createTestConfig();
    const options = workerOptionsFromConfig(config);
    expect(options.concurrency).toBe(config.worker.concurrency);
    expect(options.pollMs).toBe(config.worker.pollMs);
  });
});

describe('runBootChecks', () => {
  it('creates a missing storage bucket at start', async () => {
    const double = await startMemoryS3();
    const storage = new S3ObjectStorage(double.config);
    try {
      double.buckets.delete(double.config.bucket);
      const logger = createTestLogger();
      expect(await runBootChecks({ storage, logger }, { checkParser: parserOk })).toEqual({
        ok: true,
        storageBucket: true,
      });
      expect(double.buckets.has(double.config.bucket)).toBe(true);
    } finally {
      await storage.close();
      await double.close();
    }
  });

  it('starts anyway when the bucket cannot be made sure of, and says so in the log', async () => {
    const storage: ObjectStorage = Object.assign(new MemoryObjectStorage(), {
      ensureBucket: async () => {
        throw Object.assign(new Error('Access Denied for jaa-cv at 10.0.0.5'), { name: 'AccessDenied' });
      },
    });
    const logger = createTestLogger();
    expect(await runBootChecks({ storage, logger }, { checkParser: parserOk })).toEqual({
      ok: true,
      storageBucket: false,
    });
    const warning = logger.entries.find(
      (entry) => entry.message === 'could not make sure the storage bucket exists',
    );
    expect(warning?.fields).toMatchObject({ failure: 'AccessDenied' });
    expect(logger.rawText()).not.toContain('10.0.0.5');
  });

  it('refuses to start when the CV parser cannot run', async () => {
    const logger = createTestLogger();
    const result = await runBootChecks(
      { storage: new MemoryObjectStorage(), logger },
      {
        checkParser: async () => {
          throw new ParserUnavailableError('entry_missing', 'Parser entry was not found');
        },
      },
    );
    expect(result).toEqual({ ok: false, reason: 'entry_missing', detail: {} });
    expect(logger.entries.some((entry) => entry.message === 'cv parser unavailable')).toBe(true);
  });

  it('passes the real parser self-check from source', async () => {
    const logger = createTestLogger();
    expect(await runBootChecks({ storage: new MemoryObjectStorage(), logger })).toEqual({
      ok: true,
      storageBucket: true,
    });
  }, 60_000);
});
