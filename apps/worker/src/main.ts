// The worker process: validated configuration -> context -> start-up checks -> job loop. Exits
// non-zero on bad configuration or a CV parser that cannot run; otherwise it runs until SIGTERM/SIGINT
// and lets running jobs finish first.
import { createAppContext } from '@jaa/core';
import { ConfigError, loadConfigFromProcess } from '@jaa/platform';
import type { AppConfig } from '@jaa/platform';

import { runBootChecks, workerOptionsFromConfig } from './boot';
import { startWorker } from './runner';

/** Ends a process that something keeps alive after shutdown (unref'd: never delays a clean exit). */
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

/**
 * Sets the exit code and lets the event loop drain instead of calling `process.exit()` while handles
 * (database pool, PGlite, S3 sockets) are still closing: that crashes Node on Windows (libuv
 * `UV_HANDLE_CLOSING` assertion). The unref'd timer only ends a process something keeps alive.
 */
function exitWhenDrained(code: number, graceMs = 5_000): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), graceMs).unref();
}

async function main(): Promise<void> {
  const config = loadConfigOrExit();
  const created = await createAppContext(config);
  const ctx = created.ctx;
  const close = (): Promise<void> => created.close();
  const log = ctx.logger.child({ service: 'worker' });

  const boot = await runBootChecks({ storage: ctx.storage, logger: log });
  if (!boot.ok) {
    console.error(`Worker failed to start: cv parser unavailable (${boot.reason})`);
    await close().catch(() => undefined);
    exitWhenDrained(1);
    return;
  }

  const worker = startWorker(ctx, workerOptionsFromConfig(config));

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
        () => exitWhenDrained(0),
        () => exitWhenDrained(1),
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
