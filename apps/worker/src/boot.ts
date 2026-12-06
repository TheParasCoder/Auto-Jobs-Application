// What the worker process does before its loop starts, kept apart from main.ts so it can be tested:
// the tuning taken from validated configuration, the storage bucket, and the CV parser self-check.
import { DEFAULT_JOB_LEASE_MS, ensureStorageBucket } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { checkChildEntry, ParserUnavailableError } from '@jaa/cv';
import type { AppConfig } from '@jaa/platform';

import type { WorkerOptions } from './runner';

/** The container is given 60 s to stop: 45 s for handlers to finish, the rest to abort and close. */
export const WORKER_SHUTDOWN_GRACE_MS = 45_000;

/** Loop options from configuration (`WORKER_CONCURRENCY`, `WORKER_POLL_MS`, validated by platform). */
export function workerOptionsFromConfig(config: AppConfig): WorkerOptions {
  return {
    concurrency: config.worker.concurrency,
    pollMs: config.worker.pollMs,
    leaseMs: DEFAULT_JOB_LEASE_MS,
    shutdownGraceMs: WORKER_SHUTDOWN_GRACE_MS,
  };
}

export type BootCheckResult =
  { ok: true; storageBucket: boolean } | { ok: false; reason: string; detail: Record<string, unknown> };

export interface BootCheckDeps {
  /** Replaces the parser self-check (tests). Default: `checkChildEntry` of @jaa/cv. */
  checkParser?: () => Promise<unknown>;
}

/**
 * Start-up checks. The bucket is created when missing (a failure is only a warning: storage may come
 * back, and every storage step of a job retries). A CV parser that cannot run is fatal: a deploy that
 * broke the child process must fail at start, not turn every upload into "unreadable".
 */
export async function runBootChecks(
  ctx: Pick<AppContext, 'storage' | 'logger'>,
  deps: BootCheckDeps = {},
): Promise<BootCheckResult> {
  const storageBucket = await ensureStorageBucket(ctx);
  try {
    await (deps.checkParser ?? checkChildEntry)();
  } catch (error) {
    if (error instanceof ParserUnavailableError) {
      ctx.logger.error('cv parser unavailable', { reason: error.reason, detail: error.detail });
      return { ok: false, reason: error.reason, detail: { ...error.detail } };
    }
    throw error;
  }
  return { ok: true, storageBucket };
}
