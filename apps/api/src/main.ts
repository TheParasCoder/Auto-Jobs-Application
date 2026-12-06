// The API process: validated configuration -> context -> listen. Exits non-zero on bad configuration.
import { createAppContext, ensureStorageBucket } from '@jaa/core';
import { ConfigError, loadConfigFromProcess } from '@jaa/platform';
import type { AppConfig } from '@jaa/platform';

import { buildApp } from './app';

/** In-flight requests get this long to finish after SIGTERM before the process exits anyway. */
const SHUTDOWN_TIMEOUT_MS = 15_000;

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

async function main(): Promise<void> {
  const config = loadConfigOrExit();
  const created = await createAppContext(config);
  const ctx = created.ctx;
  const close = (): Promise<void> => created.close();
  const log = ctx.logger.child({ service: 'api' });
  // The CV bucket must exist before the first upload. On a self-hosted S3 server nobody else creates it;
  // on a managed bucket this is a no-op (or a permission error, which is only worth a warning).
  await ensureStorageBucket({ storage: ctx.storage, logger: log });
  const app = buildApp(ctx);

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    log.info('shutting down', { signal });
    const force = setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS);
    force.unref();
    void app
      .close()
      .then(() => close())
      .then(
        () => exitWhenDrained(0),
        () => exitWhenDrained(1),
      );
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  try {
    await app.listen({ host: config.server.host, port: config.server.port });
  } catch (error) {
    log.error('could not start listening', { port: config.server.port, failure: errorName(error) });
    await close().catch(() => undefined);
    exitWhenDrained(1);
    return;
  }
  log.info('api listening', {
    port: config.server.port,
    env: config.env,
    build: process.env['GIT_SHA'] ?? 'dev',
  });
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

function errorName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown';
}

main().catch((error: unknown) => {
  console.error(`API failed to start: ${errorName(error)}`);
  process.exit(1);
});
