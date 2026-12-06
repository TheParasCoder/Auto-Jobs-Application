// The worker process: validated configuration -> context -> job loop. Exits non-zero on bad
// configuration; otherwise it runs until SIGTERM/SIGINT and lets running jobs finish first.
import { createAppContext, DEFAULT_JOB_LEASE_MS } from '@jaa/core';
import { ConfigError, loadConfigFromProcess } from '@jaa/platform';
import type { AppConfig } from '@jaa/platform';

import { startWorker } from './runner';

// The production host is small (under 1 GB of memory) and the CV parser runs as a child process on
// top of this one: few jobs at a time on purpose.
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_POLL_MS = 1_000;
/** The container is given 60 s to stop: 45 s for handlers to finish, the rest to abort and close. */
const SHUTDOWN_GRACE_MS = 45_000;
const HARD_EXIT_MS = 58_000;

function loadConfigOrExit(): AppConfig {
  try {
    return loadConfigFromProcess();
  } catch (error) {
    if (error instanceof ConfigError) {
      // Key names and reasons only: values may be secrets.
      console.error('Invalid configuration:');
      for (const problem of error.problems) console.error(`  ${problem.key}: ${problem.reason}`);
      process.exit(1);
    }
    throw error;
  }
}

/** Optional tuning without a config key of its own; anything that is not a sane integer is ignored. */
function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || !/^\d{1,7}$/.test(raw)) return fallback;
  const value = Number(raw);
  return value >= min && value <= max ? value : fallback;
}

async function main(): Promise<void> {
  const config = loadConfigOrExit();
  const created = await createAppContext(config);
  const ctx = created.ctx;
  const close = (): Promise<void> => created.close();
  const log = ctx.logger.child({ service: 'worker' });

  const worker = startWorker(ctx, {
    concurrency: intFromEnv('WORKER_CONCURRENCY', DEFAULT_CONCURRENCY, 1, 16),
    pollMs: intFromEnv('WORKER_POLL_MS', DEFAULT_POLL_MS, 100, 60_000),
    leaseMs: DEFAULT_JOB_LEASE_MS,
    shutdownGraceMs: SHUTDOWN_GRACE_MS,
  });

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), HARD_EXIT_MS);
    force.unref();
    void worker
      .stop()
      .then(() => close())
      .then(
        () => process.exit(0),
        () => process.exit(1),
      );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  console.error(
    `Worker failed to start: ${typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown'}`,
  );
  process.exit(1);
});
