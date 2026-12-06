#!/usr/bin/env node
// `pnpm test:pg`: the integration tests again, against a real PostgreSQL server.
//
//   TEST_DATABASE_URL=postgres://user:password@host:5432/db pnpm test:pg
//   pnpm test:pg -- apps/api/test/runs          (extra arguments go to Vitest: file filters, -t, ...)
//
// The test harness (`@jaa/db/testing`) creates a private database per test file on that server, so
// the role needs CREATEDB. When TEST_S3_ENDPOINT is set, the object-storage tests also run against
// that S3-compatible server (with TEST_S3_REGION, TEST_S3_ACCESS_KEY_ID, TEST_S3_SECRET_ACCESS_KEY);
// otherwise they keep using the in-process emulator.
//
// Without TEST_DATABASE_URL the tests would silently run on PGlite, which is what `pnpm test` already
// does: this script refuses instead. It never prints the value of a variable.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The Vitest projects whose integration tests touch the database or object storage. */
export const INTEGRATION_PROJECTS = ['db', 'platform', 'core', 'api', 'worker'];
/** Matches `*.int.test.ts`: the unit tests gain nothing from a second run. */
export const INTEGRATION_FILE_FILTER = '.int.test.';
const S3_KEYS = ['TEST_S3_REGION', 'TEST_S3_ACCESS_KEY_ID', 'TEST_S3_SECRET_ACCESS_KEY'];
const CONNECT_TIMEOUT_MS = 5_000;

/**
 * @typedef {{ ok: true, host: string, port: number, s3: { host: string, port: number } | null, notes: string[] }
 *   | { ok: false, problems: string[] }} EnvCheck
 */

/**
 * @param {string} text
 * @returns {URL | null}
 */
function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/**
 * Checks the environment without touching the network. Messages name variables, never values.
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {EnvCheck}
 */
export function checkEnvironment(env) {
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const notes = [];
  let host = '';
  let port = 5432;

  const databaseUrl = env['TEST_DATABASE_URL']?.trim() ?? '';
  if (databaseUrl === '') {
    problems.push(
      'TEST_DATABASE_URL is not set. Point it at a PostgreSQL server whose role may create databases, ' +
        'for example postgres://jaa:<password>@127.0.0.1:5432/jaa (see docker-compose.yml). ' +
        'Without it the tests would run on PGlite, which is what `pnpm test` does.',
    );
  } else {
    const parsed = parseUrl(databaseUrl);
    if (parsed === null || (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:')) {
      problems.push('TEST_DATABASE_URL must be a postgres:// or postgresql:// URL (PGlite is not a server).');
    } else if (parsed.hostname === '') {
      problems.push('TEST_DATABASE_URL has no host name.');
    } else {
      host = parsed.hostname.replace(/^\[|\]$/g, '');
      port = parsed.port === '' ? 5432 : Number(parsed.port);
    }
  }

  /** @type {{ host: string, port: number } | null} */
  let s3 = null;
  const s3Endpoint = env['TEST_S3_ENDPOINT']?.trim() ?? '';
  if (s3Endpoint === '') {
    notes.push('object storage: in-process emulator (TEST_S3_ENDPOINT is not set)');
    const stray = S3_KEYS.filter((key) => (env[key] ?? '') !== '');
    if (stray.length > 0) {
      problems.push(
        `${stray.join(', ')} ${stray.length === 1 ? 'is' : 'are'} set but TEST_S3_ENDPOINT is not.`,
      );
    }
  } else {
    const parsed = parseUrl(s3Endpoint);
    if (parsed === null || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      problems.push('TEST_S3_ENDPOINT must be an http:// or https:// URL.');
    } else {
      const fallback = parsed.protocol === 'https:' ? 443 : 80;
      s3 = {
        host: parsed.hostname.replace(/^\[|\]$/g, ''),
        port: parsed.port === '' ? fallback : Number(parsed.port),
      };
      const missing = S3_KEYS.filter((key) => (env[key] ?? '') === '');
      notes.push(
        missing.length === 0
          ? 'object storage: the server at TEST_S3_ENDPOINT'
          : `object storage: the server at TEST_S3_ENDPOINT (defaults are used for ${missing.join(', ')})`,
      );
    }
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, host, port, s3, notes };
}

/**
 * Resolves when a TCP connection to host:port opens, rejects otherwise.
 * @param {string} host
 * @param {number} port
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
export function canConnect(host, port, timeoutMs = CONNECT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const fail = (/** @type {string} */ reason) => {
      socket.destroy();
      reject(new Error(reason));
    };
    socket.setTimeout(timeoutMs, () => fail('timed out'));
    socket.once('error', (error) =>
      fail(/** @type {NodeJS.ErrnoException} */ (error).code ?? 'connection failed'),
    );
    socket.once('connect', () => {
      socket.end();
      resolve();
    });
  });
}

/**
 * The Vitest arguments: the integration projects and files, unless the caller chose their own.
 * @param {readonly string[]} extra arguments after `pnpm test:pg --`
 * @returns {string[]}
 */
export function vitestArguments(extra) {
  const args = extra.filter((arg) => arg !== '--');
  const choseProject = args.some((arg) => arg === '--project' || arg.startsWith('--project='));
  const choseFiles = args.some((arg, index) => {
    if (arg.startsWith('-')) return false;
    const previous = args[index - 1] ?? '';
    // The value of an option such as `--project api` or `-t "name"` is not a file filter.
    return !(previous.startsWith('-') && !previous.includes('='));
  });
  return [
    'run',
    ...(choseProject ? [] : INTEGRATION_PROJECTS.flatMap((project) => ['--project', project])),
    ...args,
    ...(choseFiles ? [] : [INTEGRATION_FILE_FILTER]),
  ];
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<number>} the exit code
 */
async function main(argv) {
  const check = checkEnvironment(process.env);
  if (!check.ok) {
    console.error('pnpm test:pg cannot run:');
    for (const problem of check.problems) console.error(`  - ${problem}`);
    return 2;
  }
  try {
    await canConnect(check.host, check.port);
  } catch (error) {
    console.error(
      `pnpm test:pg cannot run: no PostgreSQL server answers at the host and port of TEST_DATABASE_URL ` +
        `(${check.host}:${String(check.port)}: ${error instanceof Error ? error.message : 'unreachable'}). ` +
        'Start it first, for example with `docker compose up -d --wait`.',
    );
    return 2;
  }
  if (check.s3 !== null) {
    try {
      await canConnect(check.s3.host, check.s3.port);
    } catch (error) {
      console.error(
        `pnpm test:pg cannot run: nothing answers at TEST_S3_ENDPOINT ` +
          `(${check.s3.host}:${String(check.s3.port)}: ${error instanceof Error ? error.message : 'unreachable'}). ` +
          'Start the storage server, or unset TEST_S3_ENDPOINT to use the in-process emulator.',
      );
      return 2;
    }
  }

  const root = fileURLToPath(new URL('..', import.meta.url));
  const require = createRequire(import.meta.url);
  const vitest = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const args = vitestArguments(argv);
  console.log(`integration tests on PostgreSQL at ${check.host}:${String(check.port)}`);
  for (const note of check.notes) console.log(note);
  console.log(`vitest ${args.join(' ')}`);

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [vitest, ...args], {
      cwd: root,
      stdio: 'inherit',
      env: process.env,
    });
    child.once('error', (error) => {
      console.error(`pnpm test:pg: Vitest could not be started (${error.name})`);
      resolve(1);
    });
    child.once('exit', (code, signal) => resolve(code ?? (signal === null ? 1 : 130)));
  });
}

const entry = process.argv[1];
if (entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
