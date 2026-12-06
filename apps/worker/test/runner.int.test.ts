// The worker loop against a real queue, with a fake handler set: jobs are processed, failures are
// retried with backoff, leases are kept alive and stopping never abandons a running handler.
import type { JobHandler } from '@jaa/core';
import { createTestContext } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import { countByStatus, jobs } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { startWorker } from '../src/index';
import type { WorkerHandle, WorkerOptions } from '../src/index';

let t: TestContext;
const workers: WorkerHandle[] = [];

const BASE: WorkerOptions = {
  concurrency: 2,
  pollMs: 10,
  leaseMs: 60_000,
  // Off unless a test is about it.
  schedulerIntervalMs: 0,
};

function start(options: Partial<WorkerOptions> & { handlers?: Record<string, JobHandler> }): WorkerHandle {
  const { handlers, ...rest } = options;
  const worker = startWorker(t.ctx, {
    ...BASE,
    ...rest,
    processOptions: { ...rest.processOptions, ...(handlers === undefined ? {} : { handlers }) },
  });
  workers.push(worker);
  return worker;
}

async function enqueueSweep(options: { maxAttempts?: number } = {}): Promise<string> {
  const { id } = await t.ctx.queue.enqueue(t.ctx.db, { kind: 'maintenance.sweep', payload: {}, ...options });
  return id;
}

async function enqueuePurge(key: string): Promise<string> {
  const { id } = await t.ctx.queue.enqueue(t.ctx.db, { kind: 'storage.purge', payload: { keys: [key] } });
  return id;
}

async function jobRow(id: string) {
  const [row] = await t.ctx.db.select().from(jobs).where(eq(jobs.id, id));
  if (row === undefined) throw new Error('job not found');
  return row;
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeAll(async () => {
  t = await createTestContext({ seed: false });
});

beforeEach(async () => {
  await t.ctx.db.delete(jobs);
});

afterEach(async () => {
  await Promise.all(workers.splice(0).map((worker) => worker.stop()));
});

afterAll(async () => {
  await t.close();
});

describe('worker runner', () => {
  it('processes queued jobs with the handler of their kind', async () => {
    const seen: string[] = [];
    const ids = [
      await enqueueSweep(),
      await enqueuePurge('quarantine/a'),
      await enqueuePurge('quarantine/b'),
    ];
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          seen.push('sweep');
        },
        'storage.purge': async (_ctx, payload) => {
          seen.push(`purge:${(payload as { keys: string[] }).keys.join(',')}`);
        },
      },
    });
    await worker.idle();

    expect(seen.sort()).toEqual(['purge:quarantine/a', 'purge:quarantine/b', 'sweep']);
    for (const id of ids) {
      const row = await jobRow(id);
      expect(row.status).toBe('succeeded');
      expect(row.attempts).toBe(1);
      expect(row.lockedBy).toBeNull();
    }
    expect(worker.inFlight()).toBe(0);
  });

  it('picks up jobs that arrive while it is running, including follow-up jobs', async () => {
    let purged = 0;
    const worker = start({
      handlers: {
        // A handler that enqueues more work, as real ones do.
        'maintenance.sweep': async (ctx) => {
          await ctx.queue.enqueue(ctx.db, { kind: 'storage.purge', payload: { keys: ['quarantine/x'] } });
        },
        'storage.purge': async () => {
          purged += 1;
        },
      },
    });
    await worker.idle();
    expect(purged).toBe(0);

    await enqueueSweep();
    await worker.idle();
    expect(purged).toBe(1);
    expect(await countByStatus(t.ctx.db)).toMatchObject({ succeeded: 2, queued: 0, running: 0 });
  });

  it('never runs more jobs at once than its concurrency', async () => {
    let running = 0;
    let peak = 0;
    const gate = deferred();
    for (let i = 0; i < 5; i += 1) await enqueueSweep();
    const worker = start({
      concurrency: 2,
      handlers: {
        'maintenance.sweep': async () => {
          running += 1;
          peak = Math.max(peak, running);
          await gate.promise;
          running -= 1;
        },
      },
    });
    await vi.waitFor(() => expect(worker.inFlight()).toBe(2));
    expect((await countByStatus(t.ctx.db)).running).toBe(2);
    gate.resolve();
    await worker.idle();
    expect(peak).toBe(2);
    expect((await countByStatus(t.ctx.db)).succeeded).toBe(5);
  });

  it('only claims the kinds it was started for', async () => {
    const sweep = await enqueueSweep();
    const purge = await enqueuePurge('quarantine/a');
    const worker = start({
      kinds: ['storage.purge'],
      handlers: { 'storage.purge': async () => undefined, 'maintenance.sweep': async () => undefined },
    });
    await worker.idle();
    expect((await jobRow(purge)).status).toBe('succeeded');
    expect((await jobRow(sweep)).status).toBe('queued');
  });

  it('retries a failed job after a backoff and records the error code, not the message', async () => {
    let calls = 0;
    const id = await enqueueSweep();
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          calls += 1;
          if (calls === 1) throw new AppError('source_unavailable', 'Feed of Acme Networks timed out');
        },
      },
    });
    await worker.idle();

    const failed = await jobRow(id);
    expect(failed.status).toBe('queued');
    expect(failed.attempts).toBe(1);
    expect(failed.lastError).toBe('source_unavailable');
    expect(failed.runAt.getTime()).toBeGreaterThan(t.clock.now().getTime());
    expect(calls).toBe(1);

    // Not due yet: nothing happens until the clock passes the retry time.
    await worker.idle();
    expect(calls).toBe(1);

    t.clock.advance(60 * 60_000);
    await worker.idle();
    const done = await jobRow(id);
    expect(done.status).toBe('succeeded');
    expect(done.attempts).toBe(2);
    expect(calls).toBe(2);
  });

  it('buries a job that keeps failing once its attempts are used up', async () => {
    const id = await enqueueSweep({ maxAttempts: 2 });
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          throw new Error('boom');
        },
      },
    });
    await worker.idle();
    t.clock.advance(60 * 60_000);
    await worker.idle();

    const row = await jobRow(id);
    expect(row.status).toBe('dead');
    expect(row.attempts).toBe(2);
    expect(row.lastError).toBe('handler_error');
  });

  it('keeps the lease of a long-running job alive', async () => {
    const gate = deferred();
    const id = await enqueueSweep();
    const worker = start({
      leaseMs: 900,
      handlers: {
        'maintenance.sweep': async () => {
          await gate.promise;
        },
      },
    });
    await vi.waitFor(() => expect(worker.inFlight()).toBe(1));
    const claimedUntil = (await jobRow(id)).lockedUntil?.getTime() ?? 0;

    // Time passes for the queue; the lease must follow instead of running out.
    t.clock.advance(600);
    await vi.waitFor(async () => expect((await jobRow(id)).lockedUntil?.getTime()).toBe(claimedUntil + 600), {
      timeout: 5_000,
      interval: 50,
    });
    expect((await jobRow(id)).status).toBe('running');

    gate.resolve();
    await worker.idle();
    expect((await jobRow(id)).status).toBe('succeeded');
  });

  it('stops gracefully: no new claims, and it waits for the running job to finish', async () => {
    const started = deferred();
    const gate = deferred();
    const first = await enqueueSweep();
    const worker = start({
      concurrency: 1,
      handlers: {
        'maintenance.sweep': async () => {
          started.resolve();
          await gate.promise;
        },
      },
    });
    await started.promise;
    const second = await enqueueSweep();

    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    // Give the stop every chance to finish early: it must not.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stopped).toBe(false);
    expect((await jobRow(first)).status).toBe('running');

    gate.resolve();
    await stopping;
    expect(stopped).toBe(true);
    expect((await jobRow(first)).status).toBe('succeeded');
    // The job that arrived during the shutdown is left for the next worker.
    expect((await jobRow(second)).status).toBe('queued');
    expect(worker.inFlight()).toBe(0);
    // A second stop is harmless.
    await worker.stop();
  });

  it('aborts handlers that outlive the grace period; their jobs are retried later', async () => {
    let aborted = false;
    const id = await enqueueSweep();
    const worker = start({
      shutdownGraceMs: 50,
      abortWaitMs: 2_000,
      handlers: {
        'maintenance.sweep': (_ctx, _payload, meta) =>
          new Promise<void>((_resolve, reject) => {
            meta.signal.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('stopped'));
            });
          }),
      },
    });
    await vi.waitFor(() => expect(worker.inFlight()).toBe(1));
    await worker.stop();

    expect(aborted).toBe(true);
    const row = await jobRow(id);
    expect(row.status).toBe('queued');
    expect(row.lastError).toBe('handler_aborted');
    expect(worker.inFlight()).toBe(0);
  });

  it('runs the scheduler at start and on its interval, and survives a failing tick', async () => {
    let ticks = 0;
    const worker = start({
      schedulerIntervalMs: 20,
      schedule: async (ctx) => {
        ticks += 1;
        if (ticks === 2) throw new Error('database unavailable');
        // Recurring work carries a dedupe key, so repeated ticks keep one job queued.
        await ctx.queue.enqueue(ctx.db, { kind: 'maintenance.sweep', payload: {}, dedupeKey: 'sweep' });
      },
      kinds: ['storage.purge'],
    });
    await vi.waitFor(() => expect(ticks).toBeGreaterThanOrEqual(4), { timeout: 5_000 });
    await worker.stop();
    const after = ticks;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(ticks).toBe(after);
    expect((await countByStatus(t.ctx.db)).queued).toBe(1);
  });

  it('reports a job buried because its worker died on the last attempt', async () => {
    const id = await enqueueSweep({ maxAttempts: 1 });
    // A worker took it and vanished: the lease ran out on the only allowed attempt.
    const now = t.clock.now();
    await t.ctx.db
      .update(jobs)
      .set({
        status: 'running',
        attempts: 1,
        lockedBy: 'worker-gone',
        lockedUntil: new Date(now.getTime() - 1_000),
        updatedAt: now,
      })
      .where(eq(jobs.id, id));
    t.logger.clear();
    let ran = false;
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          ran = true;
        },
      },
    });
    await worker.idle();

    const row = await jobRow(id);
    expect(row.status).toBe('dead');
    expect(row.lastError).toBe('lease_expired');
    expect(ran).toBe(false);
    const dead = t.logger.entries.filter((entry) => entry.message === 'job dead');
    expect(dead).toHaveLength(1);
    expect(dead[0]?.fields).toMatchObject({ jobId: id, kind: 'maintenance.sweep', code: 'lease_expired' });
  });

  it('fences results by the attempt it claimed', async () => {
    const id = await enqueueSweep();
    const gate = deferred();
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          await gate.promise;
        },
      },
    });
    await vi.waitFor(() => expect(worker.inFlight()).toBe(1));
    // Same worker id, but the row now belongs to a later claim (another attempt).
    const claimed = await jobRow(id);
    await t.ctx.db
      .update(jobs)
      .set({ attempts: claimed.attempts + 1 })
      .where(eq(jobs.id, id));
    gate.resolve();
    await vi.waitFor(() => expect(worker.inFlight()).toBe(0));
    // The late result of the earlier claim changed nothing.
    expect((await jobRow(id)).status).toBe('running');
    await t.ctx.db.delete(jobs).where(eq(jobs.id, id));
  });

  it('runs the recurring-work scheduler of @jaa/core by default', async () => {
    // The default scheduler is `scheduleRecurring` of @jaa/core.
    t.logger.clear();
    const worker = startWorker(t.ctx, { ...BASE, schedulerIntervalMs: 60_000, kinds: ['storage.purge'] });
    workers.push(worker);
    await worker.idle();
    await worker.stop();
    expect(t.logger.entries.some((entry) => entry.message === 'scheduler tick failed')).toBe(false);
  });

  it('logs ids and codes only', async () => {
    t.logger.clear();
    await enqueueSweep();
    const worker = start({
      handlers: {
        'maintenance.sweep': async () => {
          throw new Error('row of asha.verma@example.com could not be updated');
        },
      },
    });
    await worker.idle();
    await worker.stop();
    expect(t.logger.rawText()).not.toContain('asha.verma');
    expect(t.logger.entries.some((entry) => entry.message === 'worker started')).toBe(true);
    expect(t.logger.entries.some((entry) => entry.message === 'worker stopped')).toBe(true);
  });
});
