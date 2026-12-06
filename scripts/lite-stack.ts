// The lite stack: the whole backend in ONE process, with no Docker and no network beyond loopback.
//
//   PGlite (PostgreSQL compiled to WebAssembly, in memory or in a directory) with the migrations applied,
//   the demo seed, in-memory object storage, the fixtures server (job feeds, sample employer, mock
//   OpenID provider), the API and the worker loop.
//
// PGlite belongs to one process, which is why the API and the worker share this one. Development and
// end-to-end tests only: the configuration below is `APP_ENV=development` and production refuses
// every part of it (PGlite, memory storage, dev sign-in, fixtures).
//
//   pnpm exec tsx scripts/lite-stack.ts          (or `pnpm dev`, which adds the extension watch build)
//
// Optional environment:
//   PORT (8787), FIXTURES_PORT (8790), DATABASE_URL=pglite://<directory> to keep the data,
//   ALLOWED_EXTENSION_IDS (added to the local-test id), LOG_LEVEL, and any other configuration key
//   of `.env.example` except the database and storage drivers.

// The CV parser's worker bundle ships no types; its declaration lives beside the parser and is not
// part of the root program unless it is named here (the root typecheck compiles this script).
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an ambient declaration cannot be imported
/// <reference path="../packages/cv/src/pdfjs-worker.d.ts" />
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildApp } from '@jaa/api';
import { createAppContext, DEFAULT_JOB_LEASE_MS, seedDemoData } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { createDb, runMigrations } from '@jaa/db';
import { SAMPLE_EMPLOYER_DEV_API_KEY } from '@jaa/fixtures/sample-employer';
import { FIXTURES_DEFAULT_PORT, FIXTURES_OIDC_DEV_CLIENT, startFixturesServer } from '@jaa/fixtures/server';
import type { FixturesServer } from '@jaa/fixtures/server';
import { ConfigError, ENV_KEYS, loadConfig } from '@jaa/platform';
import type { AppConfig } from '@jaa/platform';
import { startWorker } from '@jaa/worker';
import type { WorkerHandle } from '@jaa/worker';

const LOOPBACK = '127.0.0.1';
const DEFAULT_API_PORT = 8787;
const PGLITE_SCHEME = 'pglite://';
/** A foreground stop should feel immediate: handlers get a few seconds, then they are aborted. */
const WORKER_GRACE_MS = 5_000;
const WORKER_ABORT_WAIT_MS = 2_000;
const HARD_EXIT_MS = 20_000;
/** After a clean stop the process ends by itself; this only covers a handle that lingers. */
const SETTLE_EXIT_MS = 3_000;

type Env = Readonly<Record<string, string | undefined>>;

export interface LiteStackOptions {
  /** Read instead of `process.env`. */
  env?: Env;
  /** Where the "ready" block and notices go. Default: `console.log`. */
  print?: (line: string) => void;
}

export interface LiteStack {
  /** `http://127.0.0.1:<port>`: where the API listens (what the local-test extension calls). */
  readonly apiUrl: string;
  readonly fixturesUrl: string;
  /** The id of the local-test extension build, which is allowed to call this API. */
  readonly extensionId: string;
  readonly config: AppConfig;
  readonly ctx: AppContext;
  readonly fixtures: FixturesServer;
  readonly worker: WorkerHandle;
  /** Resolves once the queue is empty and nothing is running (use it instead of sleeping). */
  idle(): Promise<void>;
  /** Stops the worker, the API and the fixtures server and closes the database. Safe to call twice. */
  stop(): Promise<void>;
}

/** Thrown for a start-up problem the developer can fix; the message is safe to print. */
export class LiteStackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiteStackError';
  }
}

/** The extension id that `apps/extension/keys/local-test.json` fixes for the local-test build. */
export function localTestExtensionId(): string {
  const file = new URL('../apps/extension/keys/local-test.json', import.meta.url);
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const id = (parsed as { extensionId?: unknown } | null)?.extensionId;
  if (typeof id !== 'string' || !/^[a-p]{32}$/.test(id)) {
    throw new LiteStackError('apps/extension/keys/local-test.json has no valid "extensionId".');
  }
  return id;
}

function portFrom(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new LiteStackError(`${key} must be a port number between 1 and 65535.`);
  }
  return port;
}

/**
 * The environment the lite stack is configured from: lite defaults, then whatever the developer set
 * for the ordinary configuration keys, then the values that make it a lite stack and are not up for
 * discussion (development mode, PGlite, in-memory storage, loopback fixtures).
 */
export function liteStackEnv(env: Env = process.env): Record<string, string> {
  const databaseUrl = env['DATABASE_URL'];
  if (databaseUrl !== undefined && databaseUrl !== '' && !databaseUrl.startsWith(PGLITE_SCHEME)) {
    throw new LiteStackError(
      'DATABASE_URL names a PostgreSQL server. The lite stack only runs on PGlite ' +
        '(unset DATABASE_URL, or use pglite://<directory>); with PostgreSQL start the API and the worker ' +
        'as separate processes (`pnpm dev` does that).',
    );
  }
  const apiPort = portFrom(env, 'PORT', DEFAULT_API_PORT);
  const fixturesPort = portFrom(env, 'FIXTURES_PORT', FIXTURES_DEFAULT_PORT);
  if (apiPort === fixturesPort) throw new LiteStackError('PORT and FIXTURES_PORT must differ.');
  const fixturesUrl = `http://${LOOPBACK}:${String(fixturesPort)}`;
  const extensionIds = new Set([
    localTestExtensionId(),
    ...(env['ALLOWED_EXTENSION_IDS'] ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id !== ''),
  ]);

  const defaults: Record<string, string> = {
    PUBLIC_API_ORIGIN: `http://${LOOPBACK}:${String(apiPort)}`,
    S3_BUCKET: 'jaa-cv-dev',
    AUTH_DEV_ENABLED: 'true',
    SUBMISSIONS_ENABLED: 'true',
    SAMPLE_EMPLOYER_API_KEY: SAMPLE_EMPLOYER_DEV_API_KEY,
    // "Sign in with Google" works against the mock OpenID provider of the fixtures server.
    GOOGLE_CLIENT_ID: FIXTURES_OIDC_DEV_CLIENT.clientId,
    GOOGLE_CLIENT_SECRET: FIXTURES_OIDC_DEV_CLIENT.clientSecret,
    OIDC_ISSUER_OVERRIDE: `${fixturesUrl}/oidc`,
    LOG_LEVEL: 'info',
    // One process, one PGlite connection: jobs are picked up quickly instead of in parallel.
    WORKER_POLL_MS: '250',
  };
  const provided: Record<string, string> = {};
  for (const key of ENV_KEYS) {
    const value = env[key];
    if (value !== undefined && value !== '') provided[key] = value;
  }
  return {
    ...defaults,
    ...provided,
    APP_ENV: 'development',
    HOST: LOOPBACK,
    PORT: String(apiPort),
    DATABASE_URL: databaseUrl === undefined || databaseUrl === '' ? `${PGLITE_SCHEME}memory` : databaseUrl,
    STORAGE_DRIVER: 'memory',
    ALLOWED_EXTENSION_IDS: [...extensionIds].join(','),
    FIXTURES_BASE_URL: fixturesUrl,
  };
}

function describeDatabase(url: string): string {
  const target = url.slice(PGLITE_SCHEME.length);
  return target === '' || target === 'memory'
    ? 'PGlite in memory (data is lost when this process stops)'
    : `PGlite in ${path.resolve(target)}`;
}

function errorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : error instanceof Error ? error.name : 'unknown';
}

/**
 * Starts everything and resolves when the API answers. Nothing is left running when it rejects.
 */
export async function startLiteStack(options: LiteStackOptions = {}): Promise<LiteStack> {
  const print = options.print ?? ((line: string) => console.log(line));
  const env = liteStackEnv(options.env ?? process.env);
  let config: AppConfig;
  try {
    config = loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      // Key names and reasons only: values may be secrets.
      const lines = error.problems.map((problem) => `  ${problem.key}: ${problem.reason}`);
      throw new LiteStackError(`Invalid configuration:\n${lines.join('\n')}`);
    }
    throw error;
  }
  const fixturesPort = Number(new URL(config.fixtures.baseUrl ?? '').port);
  const apiUrl = `http://${LOOPBACK}:${String(config.server.port)}`;
  const extensionId = localTestExtensionId();

  // Each started part registers how to stop it; `stop()` runs them last in, first out.
  const stoppers: (() => Promise<unknown>)[] = [];
  let stopping: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopping ??= (async () => {
      for (const stopper of stoppers.reverse()) {
        await stopper().catch((error: unknown) => {
          print(`lite stack: a part did not stop cleanly (${errorCode(error)})`);
        });
      }
    })());

  try {
    const database = await createDb(config.database.url, { poolMax: config.database.poolMax });
    stoppers.push(() => database.close());
    await runMigrations(database);

    const created = await createAppContext(config, { db: database.db });
    stoppers.push(() => created.close());
    const ctx = created.ctx;
    await ctx.storage.ensureBucket();
    const seeded = await seedDemoData(ctx);

    const fixtures = await startFixturesServer({
      port: fixturesPort,
      host: LOOPBACK,
      sampleEmployerApiKey: config.fixtures.sampleEmployerApiKey ?? SAMPLE_EMPLOYER_DEV_API_KEY,
      // Loopback only, development only: tests may steer the sample employer (fail the next request, ...).
      enableControl: true,
      oidc: {
        clientId: config.auth.google?.clientId ?? FIXTURES_OIDC_DEV_CLIENT.clientId,
        clientSecret: config.auth.google?.clientSecret ?? FIXTURES_OIDC_DEV_CLIENT.clientSecret,
        redirectUris: [
          `${config.server.publicApiOrigin}/v1/auth/google/callback`,
          `${apiUrl}/v1/auth/google/callback`,
        ],
      },
    });
    stoppers.push(() => fixtures.close());

    const app = buildApp(ctx);
    stoppers.push(() => app.close());
    await app.listen({ host: config.server.host, port: config.server.port });

    // Started last: its first scheduler tick enqueues the feed refreshes, which need the fixtures server.
    const worker = startWorker(ctx, {
      concurrency: Math.min(config.worker.concurrency, 2),
      pollMs: config.worker.pollMs,
      leaseMs: DEFAULT_JOB_LEASE_MS,
      shutdownGraceMs: WORKER_GRACE_MS,
      abortWaitMs: WORKER_ABORT_WAIT_MS,
    });
    stoppers.push(() => worker.stop());

    const ready = await fetch(`${apiUrl}/readyz`, {
      // No kept-alive socket: it would hold the process open for a few seconds at shutdown.
      headers: { connection: 'close' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!ready.ok) throw new LiteStackError(`The API started but /readyz answers ${String(ready.status)}.`);

    const accounts = Object.keys(seeded.users).sort().join(', ');
    print(
      [
        '',
        'Job Application Assistant - lite stack ready',
        `  API           ${apiUrl}   (health: ${apiUrl}/readyz)`,
        `  Fixtures      ${fixtures.url}   (sample employer, job feeds, mock sign-in provider)`,
        `  Database      ${describeDatabase(config.database.url)}`,
        '  Storage       in memory (uploaded CVs are lost when this process stops)',
        `  Extension id  ${extensionId}   (local-test build: apps/extension/dist/local-test)`,
        `  Demo sign-in  ${accounts === '' ? 'none seeded' : accounts}`,
        '  Stop          Ctrl+C',
        '',
      ].join('\n'),
    );
    return {
      apiUrl,
      fixturesUrl: fixtures.url,
      extensionId,
      config,
      ctx,
      fixtures,
      worker,
      idle: () => worker.idle(),
      stop,
    };
  } catch (error) {
    await stop();
    const code = errorCode(error);
    if (code === 'EADDRINUSE') {
      throw new LiteStackError(
        `A port is already in use (API ${String(config.server.port)}, fixtures ${String(fixturesPort)}). ` +
          'Stop the other process or set PORT / FIXTURES_PORT.',
      );
    }
    throw error;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  const same = (a: string, b: string) =>
    process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  return same(path.resolve(entry), fileURLToPath(import.meta.url));
}

async function main(): Promise<void> {
  let stack: LiteStack;
  try {
    stack = await startLiteStack();
  } catch (error) {
    // A LiteStackError is written for the developer; anything else is reported by kind only.
    console.error(
      error instanceof LiteStackError ? error.message : `The lite stack failed to start: ${errorCode(error)}`,
    );
    process.exitCode = 1;
    return;
  }

  let stopping = false;
  const shutdown = (reason: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`lite stack: stopping (${reason})`);
    // Only if a part hangs. Otherwise the process ends by itself once every handle is closed, which
    // is what Windows needs: exiting while PGlite is still closing aborts inside libuv.
    const force = setTimeout(() => process.exit(1), HARD_EXIT_MS);
    force.unref();
    void stack
      .stop()
      .then(
        () => {
          console.log('lite stack: stopped');
          process.exitCode = 0;
        },
        () => {
          process.exitCode = 1;
        },
      )
      .finally(() => {
        // The IPC channel to a parent would keep the process alive.
        if (process.connected) process.disconnect();
        setTimeout(() => process.exit(), SETTLE_EXIT_MS).unref();
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  // A parent process that cannot send a signal the child can handle (Windows) asks over the IPC
  // channel, or simply goes away: `scripts/dev.mjs` uses both.
  process.on('message', (message) => {
    if (message === 'shutdown') shutdown('requested by the parent process');
  });
  process.once('disconnect', () => shutdown('the parent process went away'));
}

if (isMainModule()) await main();
