// The CV bucket on a real S3 driver (against the in-process S3 double): a missing bucket must show as
// "not ready" on /readyz, and an upload must fail with a typed, actionable error instead of a 500.
import { RESUME_UPLOAD_FIELD } from '@jaa/contracts';
import { CV_STORAGE_UNAVAILABLE_MESSAGE, ensureStorageBucket } from '@jaa/core';
import { createTestContext, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import { cvAssets, jobs } from '@jaa/db';
import { readCvFixture } from '@jaa/fixtures/cv';
import { S3ObjectStorage } from '@jaa/platform';
import { startMemoryS3 } from '@jaa/platform/testing';
import type { MemoryS3 } from '@jaa/platform/testing';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { bearer, BUILD_SHA, errorOf, multipartFile } from './support';

let t: TestContext;
let double: MemoryS3;
let storage: S3ObjectStorage;
let app: FastifyInstance;
let asha: SignedIn;

beforeAll(async () => {
  t = await createTestContext();
  double = await startMemoryS3();
  storage = new S3ObjectStorage(double.config);
  // The state of a fresh self-hosted object store: the bucket was never created.
  double.buckets.delete(double.config.bucket);
  app = buildApp({ ...t.ctx, storage }, { build: BUILD_SHA });
  asha = await signInAs(t.ctx, 'demo-candidate-1');
});

afterAll(async () => {
  await app.close();
  await storage.close();
  await double.close();
  await t.close();
});

function uploadCv() {
  const file = multipartFile(
    RESUME_UPLOAD_FIELD,
    'asha.pdf',
    readCvFixture('asha-verma-single-column.pdf'),
    'application/pdf',
  );
  return app.inject({
    method: 'POST',
    url: '/v1/resumes',
    headers: { ...bearer(asha.accessToken), ...file.headers },
    payload: file.payload,
  });
}

async function countRows(): Promise<{ cvs: number; cvJobs: number }> {
  const cvs = await t.ctx.db
    .select({ id: cvAssets.id })
    .from(cvAssets)
    .where(eq(cvAssets.userId, asha.userId));
  const cvJobs = await t.ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.kind, 'cv.process'));
  return { cvs: cvs.length, cvJobs: cvJobs.length };
}

describe('a missing storage bucket', () => {
  it('makes /readyz answer 503 with storage not ready', async () => {
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'unavailable',
      checks: { database: true, storage: false, migrations: true },
    });
    expect(response.body).not.toContain('NoSuchBucket');
  });

  it('turns an upload into service_unavailable with a next step, and records nothing', async () => {
    const before = await countRows();
    const response = await uploadCv();
    expect(response.statusCode).toBe(503);
    const error = errorOf(response);
    expect(error.code).toBe('service_unavailable');
    expect(error.message).toBe(CV_STORAGE_UNAVAILABLE_MESSAGE);
    expect(error.message).toMatch(/not saved/);
    expect(error.message).toMatch(/try the upload again/);
    expect(await countRows()).toEqual(before);
  });

  it('is ready and accepts the upload once the bucket exists', async () => {
    expect(await ensureStorageBucket({ storage, logger: t.ctx.logger })).toBe(true);
    const ready = await app.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({ checks: { storage: true } });

    const before = await countRows();
    const response = await uploadCv();
    expect(response.statusCode).toBe(202);
    expect(await countRows()).toEqual({ cvs: before.cvs + 1, cvJobs: before.cvJobs + 1 });
  });
});
