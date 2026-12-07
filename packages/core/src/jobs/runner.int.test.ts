import { randomUUID } from 'node:crypto';

import type { JobKind } from '@jaa/contracts';
import { claim, jobs } from '@jaa/db';
import type { JobRow } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestContext } from '../testing';
import type { TestContext } from '../testing';
import {
  backoffDelayMs,
  JOB_BACKOFF,
  JOB_ERROR,
  jobHandlers,
  processClaimedJob,
  runJobsUntilIdle,
  runOneJob,
} from './index';
import type { JobHandler } from './index';

let t: TestContext;

beforeAll(async () => {
  t = await createTestContext({ seed: false });
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  await t.ctx.db.delete(jobs);
  t.logger.clear();
});

async function jobRow(id: string): Promise<JobRow> {
  const [row] = await t.ctx.db.select().from(jobs).where(eq(jobs.id, id));
  if (row === undefined) throw new Error('job not found');
  return row;
}

function enqueueSweep(options: { maxAttempts?: number; dedupeKey?: string; runAt?: Date } = {}) {
  return t.ctx.queue.enqueue(t.ctx.db, { kind: 'maintenance.sweep', payload: {}, ...options });
}

const noJitter = (): number => 0.5;

describe('queue wrapper', () => {
  it('validates the payload against the contract schema of the kind', async () => {
    await expect(
      t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId: 'not-a-uuid' } }),
    ).rejects.toMatchObject({ code: 'internal_error' });
    await expect(
      t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId: randomUUID(), extra: 1 } }),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(await t.ctx.db.select().from(jobs)).toHaveLength(0);
  });

  it('uses the injected clock and reports a deduplicated enqueue', async () => {
    const first = await enqueueSweep({ dedupeKey: 'sweep' });
    const second = await enqueueSweep({ dedupeKey: 'sweep' });
    expect(first.deduped).toBe(false);
    expect(second).toEqual({ id: first.id, deduped: true, status: 'queued' });
    expect((await jobRow(first.id)).runAt.toISOString()).toBe(t.clock.now().toISOString());
  });

  it('says when the holder of the dedupe key has already started', async () => {
    const first = await enqueueSweep({ dedupeKey: 'sweep' });
    await claim(t.ctx.db, { workerId: 'w1', now: t.clock.now(), limit: 1, leaseMs: 60_000 });
    expect(await enqueueSweep({ dedupeKey: 'sweep' })).toEqual({
      id: first.id,
      deduped: true,
      status: 'running',
    });
  });

  it('is transactional with the caller: a rolled back transaction leaves no job', async () => {
    await expect(
      t.ctx.db.transaction(async (tx) => {
        await t.ctx.queue.enqueue(tx, { kind: 'maintenance.sweep', payload: {} });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    expect(await t.ctx.db.select().from(jobs)).toHaveLength(0);
  });
});

describe('registry', () => {
  it('has a handler for every job kind', () => {
    const kinds: JobKind[] = [
      'cv.process',
      'feed.refresh',
      'search.execute',
      'application.submit',
      'application.reconcile',
      'storage.purge',
      'maintenance.sweep',
      'application.prepare',
    ];
    for (const kind of kinds) expect(typeof jobHandlers[kind]).toBe('function');
    expect(Object.keys(jobHandlers).sort()).toEqual([...kinds].sort());
  });
});

describe('job runner', () => {
  it('runs a due job to success and passes payload and claim details to the handler', async () => {
    const cvAssetId = randomUUID();
    const { id } = await t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId } });
    const seen: unknown[] = [];
    const handler: JobHandler = async (ctx, payload, meta) => {
      seen.push({
        sameCtx: ctx === t.ctx,
        payload,
        jobId: meta.jobId,
        attempt: meta.attempt,
        max: meta.maxAttempts,
      });
      expect(meta.signal.aborted).toBe(false);
    };
    expect(await runOneJob(t.ctx, { handlers: { 'cv.process': handler } })).toBe(true);
    expect(seen).toEqual([{ sameCtx: true, payload: { cvAssetId }, jobId: id, attempt: 1, max: 5 }]);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'succeeded', attempts: 1, lockedBy: null, lastError: null });
    expect(row.finishedAt?.toISOString()).toBe(t.clock.now().toISOString());
    expect(await runOneJob(t.ctx)).toBe(false);
  });

  it('retries a failing job with exponential backoff and keeps only the error code', async () => {
    const { id } = await enqueueSweep();
    let calls = 0;
    const handler: JobHandler = async () => {
      calls += 1;
      throw new AppError('source_unavailable', 'asha.verma@example.com could not be reached');
    };
    const options = { handlers: { 'maintenance.sweep': handler }, random: noJitter };

    expect(await runJobsUntilIdle(t.ctx, options)).toBe(1);
    let row = await jobRow(id);
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 1,
      lastError: 'source_unavailable',
      lockedBy: null,
    });
    expect(row.runAt.getTime() - t.clock.now().getTime()).toBe(JOB_BACKOFF.baseMs);

    // Not due yet: nothing runs until the clock reaches run_at.
    t.clock.advance(JOB_BACKOFF.baseMs - 1);
    expect(await runJobsUntilIdle(t.ctx, options)).toBe(0);
    t.clock.advance(1);
    expect(await runJobsUntilIdle(t.ctx, options)).toBe(1);
    row = await jobRow(id);
    expect(row).toMatchObject({ status: 'queued', attempts: 2 });
    expect(row.runAt.getTime() - t.clock.now().getTime()).toBe(JOB_BACKOFF.baseMs * 2);
    expect(calls).toBe(2);
    // The message of the error (which could carry personal data) is never stored or logged.
    expect(JSON.stringify(row)).not.toContain('example.com');
    expect(t.logger.rawText()).not.toContain('example.com');
  });

  it('applies bounded jitter and caps the delay', () => {
    expect(backoffDelayMs(1, () => 0.5)).toBe(JOB_BACKOFF.baseMs);
    expect(backoffDelayMs(3, () => 0.5)).toBe(JOB_BACKOFF.baseMs * 4);
    expect(backoffDelayMs(1, () => 0)).toBe(JOB_BACKOFF.baseMs * (1 - JOB_BACKOFF.jitter));
    expect(backoffDelayMs(1, () => 0.999999)).toBeLessThanOrEqual(
      JOB_BACKOFF.baseMs * (1 + JOB_BACKOFF.jitter),
    );
    expect(backoffDelayMs(50, () => 0.999999)).toBeLessThanOrEqual(
      JOB_BACKOFF.maxMs * (1 + JOB_BACKOFF.jitter),
    );
    expect(backoffDelayMs(50, () => 0.5)).toBe(JOB_BACKOFF.maxMs);
  });

  it('marks a job dead after its last attempt', async () => {
    const { id } = await enqueueSweep({ maxAttempts: 3 });
    const handler: JobHandler = async () => {
      throw new Error('boom');
    };
    const options = { handlers: { 'maintenance.sweep': handler }, random: noJitter };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await runJobsUntilIdle(t.ctx, options)).toBe(1);
      t.clock.advance(JOB_BACKOFF.maxMs);
    }
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'dead', attempts: 3, lastError: JOB_ERROR.handlerError });
    expect(row.finishedAt).not.toBeNull();
    expect(await runJobsUntilIdle(t.ctx, options)).toBe(0);
  });

  it('buries a job with an invalid payload without calling the handler', async () => {
    const { id } = await enqueueSweep();
    // Written behind the queue wrapper's back, as an older release or an operator could.
    await t.ctx.db
      .update(jobs)
      .set({ kind: 'cv.process', payload: { cvAssetId: 'nope' } })
      .where(eq(jobs.id, id));
    let called = false;
    const handler: JobHandler = async () => {
      called = true;
    };
    expect(await runOneJob(t.ctx, { handlers: { 'cv.process': handler } })).toBe(true);
    expect(called).toBe(false);
    expect(await jobRow(id)).toMatchObject({
      status: 'dead',
      attempts: 1,
      lastError: JOB_ERROR.invalidPayload,
    });
  });

  it('does not retry an error that cannot get better', async () => {
    const { id } = await enqueueSweep();
    const handler: JobHandler = async () => {
      throw new AppError('not_found');
    };
    await runOneJob(t.ctx, { handlers: { 'maintenance.sweep': handler } });
    expect(await jobRow(id)).toMatchObject({ status: 'dead', attempts: 1, lastError: 'not_found' });
  });

  it('aborts a handler that runs out of time and retries the job', async () => {
    const { id } = await enqueueSweep();
    let aborted: unknown = null;
    const handler: JobHandler = (_ctx, _payload, meta) =>
      new Promise((_resolve, reject) => {
        meta.signal.addEventListener('abort', () => {
          aborted = meta.signal.reason;
          reject(new Error('stopped'));
        });
      });
    const [job] = await claim(t.ctx.db, { workerId: 'w1', now: t.clock.now(), limit: 1, leaseMs: 60_000 });
    if (job === undefined) throw new Error('nothing claimed');
    const outcome = await processClaimedJob(t.ctx, job, {
      handlers: { 'maintenance.sweep': handler },
      timeoutMs: 20,
      random: noJitter,
    });
    expect(outcome).toMatchObject({ status: 'retry', code: JOB_ERROR.timeout });
    expect(aborted).toBeInstanceOf(Error);
    expect(await jobRow(id)).toMatchObject({ status: 'queued', attempts: 1, lastError: JOB_ERROR.timeout });
  });

  it('stops a running handler when the worker shuts down', async () => {
    const { id } = await enqueueSweep();
    const shutdown = new AbortController();
    const handler: JobHandler = (_ctx, _payload, meta) =>
      new Promise((_resolve, reject) => {
        meta.signal.addEventListener('abort', () => reject(new Error('stopped')));
        shutdown.abort();
      });
    const [job] = await claim(t.ctx.db, { workerId: 'w1', now: t.clock.now(), limit: 1, leaseMs: 60_000 });
    if (job === undefined) throw new Error('nothing claimed');
    const outcome = await processClaimedJob(t.ctx, job, {
      handlers: { 'maintenance.sweep': handler },
      signal: shutdown.signal,
    });
    expect(outcome).toMatchObject({ status: 'retry', code: JOB_ERROR.aborted });
    expect(await jobRow(id)).toMatchObject({ status: 'queued', lastError: JOB_ERROR.aborted });
  });

  it('re-claims a job whose lease expired and ignores the late result of the first worker', async () => {
    const { id } = await enqueueSweep();
    const [first] = await claim(t.ctx.db, {
      workerId: 'crashed',
      now: t.clock.now(),
      limit: 1,
      leaseMs: 30_000,
    });
    if (first === undefined) throw new Error('nothing claimed');

    // While the lease is valid nobody else gets the job.
    t.clock.advance(29_000);
    expect(await runOneJob(t.ctx, { handlers: { 'maintenance.sweep': async () => undefined } })).toBe(false);

    t.clock.advance(2_000);
    const attempts: number[] = [];
    const handler: JobHandler = async (_ctx, _payload, meta) => {
      attempts.push(meta.attempt);
    };
    expect(await runOneJob(t.ctx, { handlers: { 'maintenance.sweep': handler }, workerId: 'second' })).toBe(
      true,
    );
    expect(attempts).toEqual([2]);
    expect(await jobRow(id)).toMatchObject({ status: 'succeeded', attempts: 2 });

    // The first worker wakes up and reports: its claim is gone, so nothing changes.
    const late = await processClaimedJob(t.ctx, first, {
      handlers: {
        'maintenance.sweep': async () => {
          throw new Error('late failure');
        },
      },
    });
    expect(late).toEqual({ status: 'lost' });
    expect(await jobRow(id)).toMatchObject({ status: 'succeeded', attempts: 2, lastError: null });
  });

  it('reschedules without counting a failure when the handler asks to run later', async () => {
    const { id } = await enqueueSweep({ maxAttempts: 2 });
    const later = new Date(t.clock.now().getTime() + 3_600_000);
    let calls = 0;
    const handler: JobHandler = async () => {
      calls += 1;
      return calls <= 3 ? { retryAt: new Date(t.clock.now().getTime() + 3_600_000) } : undefined;
    };
    const options = { handlers: { 'maintenance.sweep': handler } };
    expect(await runJobsUntilIdle(t.ctx, options)).toBe(1);
    const row = await jobRow(id);
    expect(row).toMatchObject({ status: 'queued', attempts: 0, lastError: null, lockedBy: null });
    expect(row.runAt.toISOString()).toBe(later.toISOString());
    // More waits than max_attempts: the job is still alive and finally succeeds.
    for (let round = 0; round < 3; round += 1) {
      t.clock.advance(3_600_000);
      expect(await runJobsUntilIdle(t.ctx, options)).toBe(1);
    }
    expect(calls).toBe(4);
    expect(await jobRow(id)).toMatchObject({ status: 'succeeded' });
  });

  it('reports a job buried at claim time because its worker died on the last attempt', async () => {
    const { id } = await enqueueSweep({ maxAttempts: 1 });
    await claim(t.ctx.db, { workerId: 'gone', now: t.clock.now(), limit: 1, leaseMs: 1_000 });
    t.clock.advance(5_000);
    let calls = 0;
    const ran = await runOneJob(t.ctx, {
      handlers: {
        'maintenance.sweep': async () => {
          calls += 1;
        },
      },
    });
    expect(ran).toBe(false);
    expect(calls).toBe(0);
    expect(await jobRow(id)).toMatchObject({ status: 'dead', lastError: 'lease_expired' });
    const dead = t.logger.entries.filter((entry) => entry.message === 'job dead');
    expect(dead.map((entry) => entry.fields)).toEqual([
      expect.objectContaining({ jobId: id, kind: 'maintenance.sweep', code: 'lease_expired' }),
    ]);
  });

  it('never records a result for an earlier claim of the same job (attempt fence)', async () => {
    const { id } = await enqueueSweep();
    const [job] = await claim(t.ctx.db, { workerId: 'w1', now: t.clock.now(), limit: 1, leaseMs: 60_000 });
    if (job === undefined) throw new Error('nothing claimed');
    // The same worker id holds the job again under a later attempt.
    await t.ctx.db
      .update(jobs)
      .set({ attempts: job.attempts + 1 })
      .where(eq(jobs.id, id));
    const outcome = await processClaimedJob(t.ctx, job, {
      handlers: {
        'maintenance.sweep': async () => ({ retryAt: new Date(t.clock.now().getTime() + 60_000) }),
      },
    });
    expect(outcome).toEqual({ status: 'lost' });
    expect(await jobRow(id)).toMatchObject({ status: 'running', attempts: job.attempts + 1 });
    const done = await processClaimedJob(t.ctx, job, {
      handlers: { 'maintenance.sweep': async () => undefined },
    });
    expect(done).toEqual({ status: 'lost' });
    expect((await jobRow(id)).status).toBe('running');
  });

  it('drains jobs enqueued by other jobs and honours the kind filter', async () => {
    await enqueueSweep();
    await t.ctx.queue.enqueue(t.ctx.db, { kind: 'storage.purge', payload: { keys: ['a'] } });
    const ran: string[] = [];
    const sweep: JobHandler = async (ctx) => {
      ran.push('sweep');
      if (ran.length === 1) await ctx.queue.enqueue(ctx.db, { kind: 'maintenance.sweep', payload: {} });
    };
    const purge: JobHandler = async () => {
      ran.push('purge');
    };
    const handlers = { 'maintenance.sweep': sweep, 'storage.purge': purge };
    expect(await runJobsUntilIdle(t.ctx, { handlers, kinds: ['maintenance.sweep'] })).toBe(2);
    expect(ran).toEqual(['sweep', 'sweep']);
    expect(await runJobsUntilIdle(t.ctx, { handlers })).toBe(1);
    expect(ran).toEqual(['sweep', 'sweep', 'purge']);
  });

  it('fails loudly instead of looping forever', async () => {
    await enqueueSweep();
    const handler: JobHandler = async (ctx) => ({ retryAt: ctx.clock.now() });
    await expect(
      runJobsUntilIdle(t.ctx, { handlers: { 'maintenance.sweep': handler }, max: 5 }),
    ).rejects.toThrow(/still busy/);
  });
});
