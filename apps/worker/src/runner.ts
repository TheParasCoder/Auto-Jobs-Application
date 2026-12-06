// The worker loop (40-worker section 1): claim due jobs, run each through @jaa/core's
// processClaimedJob (which completes, retries with backoff or buries it), keep the lease of long
// handlers alive, enqueue recurring work on a timer, and stop without abandoning running handlers.
// No business rules live here.
import type { JobKind } from '@jaa/contracts';
import type { AppContext, ProcessJobOptions } from '@jaa/core';
import { processClaimedJob } from '@jaa/core';
import { claim, dbErrorInfo, extendLease } from '@jaa/db';
import type { JobRow } from '@jaa/db';

export interface WorkerOptions {
  /** How many jobs run at the same time. */
  concurrency: number;
  /** How long to wait before looking again when nothing was due. */
  pollMs: number;
  /** How long a claim is valid. Running jobs get their lease extended every third of it. */
  leaseMs: number;
  /** Only claim these kinds. Default: all. */
  kinds?: readonly JobKind[];
  /** Shown in `jobs.locked_by`. Default: `worker-<pid>-<random>`. */
  workerId?: string;
  /** How often recurring jobs are enqueued. 0 switches the scheduler off. Default 60 000. */
  schedulerIntervalMs?: number;
  /** `stop()` lets running handlers finish for this long before aborting them. Default 45 000. */
  shutdownGraceMs?: number;
  /** After the abort, how long `stop()` still waits for handlers to return. Default 10 000. */
  abortWaitMs?: number;
  /** Passed to processClaimedJob (tests: a fake handler set, a short timeout). */
  processOptions?: Omit<ProcessJobOptions, 'signal'>;
  /** Replaces the scheduler tick (tests). Default: `scheduleRecurring` of @jaa/core, when it exists. */
  schedule?: (ctx: AppContext) => Promise<unknown>;
}

export interface WorkerHandle {
  readonly workerId: string;
  /** Stops claiming, waits for running handlers (aborting them after the grace period). Safe to call twice. */
  stop(): Promise<void>;
  /** Resolves the next time the worker finds nothing due and has nothing running. */
  idle(): Promise<void>;
  /** Number of jobs running right now. */
  inFlight(): number;
}

interface Running {
  readonly task: Promise<void>;
  readonly controller: AbortController;
}

const DEFAULT_SCHEDULER_INTERVAL_MS = 60_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 45_000;
const DEFAULT_ABORT_WAIT_MS = 10_000;
const MIN_LEASE_EXTENSION_MS = 250;
/** After a failed claim (database unreachable) wait at least this long, so the log is not flooded. */
const CLAIM_ERROR_BACKOFF_MS = 5_000;

/** A code for the log: SQLSTATE, a Node error code, or the error's type. Never its message. */
function failureCode(error: unknown): string {
  const db = dbErrorInfo(error);
  if (db !== null) return `sqlstate_${db.code}`;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return code;
  return error instanceof Error ? error.name : 'unknown';
}

// The recurring-work scheduler belongs to @jaa/core's maintenance slice. It is looked up at run time
// so the worker also runs against a build of core that does not have it (yet).
async function scheduleFromCore(ctx: AppContext): Promise<void> {
  const core: Record<string, unknown> = await import('@jaa/core');
  const scheduleRecurring = core['scheduleRecurring'];
  if (typeof scheduleRecurring === 'function') {
    await (scheduleRecurring as (ctx: AppContext) => Promise<unknown>)(ctx);
  }
}

function timeout(ms: number): { promise: Promise<'timeout'>; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

export function startWorker(ctx: AppContext, options: WorkerOptions): WorkerHandle {
  const concurrency = Math.max(1, Math.floor(options.concurrency));
  const pollMs = Math.max(1, options.pollMs);
  const { leaseMs, kinds } = options;
  const workerId = options.workerId ?? `worker-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  const schedulerIntervalMs = options.schedulerIntervalMs ?? DEFAULT_SCHEDULER_INTERVAL_MS;
  const schedule = options.schedule ?? scheduleFromCore;
  const log = ctx.logger.child({ component: 'worker', workerId });

  const running = new Map<string, Running>();
  let stopping = false;
  let stopped: Promise<void> | undefined;
  let idleWaiters: (() => void)[] = [];
  let wake: (() => void) | undefined;
  /** A wake-up that arrived while the loop was not sleeping: look again instead of sleeping. */
  let poked = false;
  /** Claims started so far. */
  let claimSeq = 0;
  // An empty claim proves the worker is idle only if it STARTED after the last thing that could have
  // added work: a finished job (handlers enqueue follow-up jobs) or the idle() call itself.
  let quietAfter = 0;

  function releaseIdleWaiters(): void {
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  function poke(): void {
    if (wake === undefined) poked = true;
    else wake();
  }

  /** Sleeps up to `ms`; a finished job, `idle()` or `stop()` ends the sleep early. */
  function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      }
      wake = done;
    });
  }

  async function keepLease(job: JobRow, controller: AbortController): Promise<void> {
    try {
      const held = await extendLease(ctx.db, job.id, { workerId, now: ctx.clock.now(), leaseMs });
      if (!held && !controller.signal.aborted) {
        // The claim is gone (it expired and another worker took the job): stop working on it.
        log.warn('job lease lost', { jobId: job.id, kind: job.kind });
        controller.abort();
      }
    } catch (error) {
      log.warn('job lease extension failed', { jobId: job.id, kind: job.kind, code: failureCode(error) });
    }
  }

  function run(job: JobRow): void {
    const controller = new AbortController();
    const leaseTimer = setInterval(
      () => void keepLease(job, controller),
      Math.max(MIN_LEASE_EXTENSION_MS, Math.floor(leaseMs / 3)),
    );
    const task = (async () => {
      try {
        await processClaimedJob(ctx, job, { ...options.processOptions, signal: controller.signal });
      } catch (error) {
        // processClaimedJob records handler failures itself; this is the result not being recorded
        // (database down). The lease expires and the job is claimed again.
        log.error('job result could not be recorded', {
          jobId: job.id,
          kind: job.kind,
          code: failureCode(error),
        });
      } finally {
        clearInterval(leaseTimer);
        running.delete(job.id);
        quietAfter = claimSeq;
        poke();
      }
    })();
    running.set(job.id, { task, controller });
  }

  async function loop(): Promise<void> {
    while (!stopping) {
      const free = concurrency - running.size;
      let claimed = 0;
      let wait = pollMs;
      if (free > 0) {
        claimSeq += 1;
        const seq = claimSeq;
        try {
          const jobs = await claim(ctx.db, {
            workerId,
            now: ctx.clock.now(),
            limit: free,
            leaseMs,
            ...(kinds === undefined ? {} : { kinds }),
          });
          claimed = jobs.length;
          // Jobs claimed while a stop came in are ours all the same: they run and are waited for.
          for (const job of jobs) run(job);
          if (claimed === 0 && running.size === 0 && seq > quietAfter) releaseIdleWaiters();
        } catch (error) {
          log.error('job claim failed', { code: failureCode(error) });
          wait = Math.max(pollMs, CLAIM_ERROR_BACKOFF_MS);
        }
      }
      if (stopping) break;
      // Something was claimed and a slot is still free: look again straight away.
      if (claimed > 0 && running.size < concurrency) continue;
      if (poked) {
        poked = false;
        continue;
      }
      await sleep(wait);
    }
  }

  let schedulerTimer: ReturnType<typeof setInterval> | undefined;
  let scheduling: Promise<void> | undefined;
  function tick(): void {
    if (stopping || scheduling !== undefined) return;
    scheduling = schedule(ctx)
      .then(
        () => undefined,
        (error: unknown) => log.error('scheduler tick failed', { code: failureCode(error) }),
      )
      .finally(() => {
        scheduling = undefined;
        poke();
      });
  }
  if (schedulerIntervalMs > 0) {
    schedulerTimer = setInterval(tick, schedulerIntervalMs);
    // Once at start, so a fresh deployment does not wait a full interval for its first sweep.
    tick();
  }

  const looping = loop().catch((error: unknown) => {
    log.error('worker loop ended unexpectedly', { code: failureCode(error) });
  });
  log.info('worker started', {
    concurrency,
    pollMs,
    leaseMs,
    kinds: kinds === undefined ? 'all' : kinds.join(','),
  });

  async function shutdown(): Promise<void> {
    stopping = true;
    clearInterval(schedulerTimer);
    poke();
    await looping;
    await scheduling;

    const tasks = Promise.allSettled([...running.values()].map((entry) => entry.task));
    if (running.size > 0) {
      log.info('waiting for running jobs', { count: running.size });
      const grace = timeout(options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS);
      const first = await Promise.race([tasks, grace.promise]);
      grace.cancel();
      if (first === 'timeout') {
        // Out of time: tell the handlers to stop. Their jobs are recorded as failed attempts and retried.
        log.warn('aborting running jobs', { count: running.size });
        for (const entry of running.values()) entry.controller.abort();
        const last = timeout(options.abortWaitMs ?? DEFAULT_ABORT_WAIT_MS);
        await Promise.race([tasks, last.promise]);
        last.cancel();
      }
    }
    // Nobody is left to make the worker idle: release whoever is still waiting for it.
    releaseIdleWaiters();
    log.info('worker stopped', { abandoned: running.size });
  }

  return {
    workerId,
    stop: () => (stopped ??= shutdown()),
    idle: () =>
      new Promise<void>((resolve) => {
        if (stopped !== undefined) {
          resolve();
          return;
        }
        // Wait for an empty claim that starts from now: the queue may have changed since the last one.
        quietAfter = claimSeq;
        idleWaiters.push(resolve);
        poke();
      }),
    inFlight: () => running.size,
  };
}
