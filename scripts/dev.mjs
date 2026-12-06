#!/usr/bin/env node
// `pnpm dev`: everything a developer needs running, with one prefixed output stream and one Ctrl+C.
//
//   Without DATABASE_URL (or with DATABASE_URL=pglite://<directory>):
//     the lite stack (scripts/lite-stack.ts: PGlite, in-memory storage, fixtures, API and worker in
//     one process) + the watch build of the local-test extension. No Docker.
//   With DATABASE_URL=postgres://...:
//     migrations and demo seed, then the API (`tsx watch`), the worker (`tsx watch`), the fixtures
//     server and the extension watch build as separate processes. Separate processes cannot share
//     in-memory storage, so this mode needs the S3 settings too (`docker compose up -d --wait`
//     provides both; the values are in `.env.example`).
//
//   pnpm dev -- --no-extension     skip the extension watch build
//   pnpm dev -- --no-seed          do not migrate and seed first (PostgreSQL mode)
//
// Stops on Ctrl+C (SIGINT), SIGTERM and Ctrl+Break. A parent process that cannot deliver a signal
// (Windows) sets JAA_DEV_STOP_ON_STDIN_EOF=1 and closes this script's standard input instead.
//
// A `.env` file in the repository root is read when present; variables that are already set win.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const IS_WINDOWS = process.platform === 'win32';
const DEFAULT_API_PORT = '8787';
const DEFAULT_FIXTURES_PORT = '8790';
/** The fixtures server's development key (fixtures/src/sample-employer): not a secret. */
const SAMPLE_EMPLOYER_DEV_API_KEY = 'se-dev-key-acme-demo-not-a-secret';
/** Children get this long to stop by themselves before their process trees are killed. */
const STOP_GRACE_MS = 15_000;
/** Windows: how long a child may take to act on the console's own Ctrl+C before its tree is ended. */
const WINDOWS_CTRL_C_GRACE_MS = 3_000;

/**
 * @typedef {object} Service
 * @property {string} name       shown as the output prefix
 * @property {string} cwd        relative to the repository root
 * @property {string[]} args     arguments for `node`
 * @property {Record<string, string | undefined>} env
 * @property {boolean} [ipc]     the child understands the `shutdown` message (scripts/lite-stack.ts)
 */

/** @typedef {import('node:child_process').ChildProcess} ChildProcess */

/** @typedef {Readonly<Record<string, string | undefined>>} Env */

const require = createRequire(import.meta.url);

/**
 * The absolute path of a file inside an installed package, looked up from `fromDir`.
 * @param {string} fromDir
 * @param {string} packageName
 * @param {string} file
 * @returns {string}
 */
function packageFile(fromDir, packageName, file) {
  const lookup = createRequire(path.join(ROOT, fromDir, 'package.json'));
  return path.join(path.dirname(lookup.resolve(`${packageName}/package.json`)), file);
}

/** @returns {string} */
function tsxCli() {
  return path.join(path.dirname(require.resolve('tsx/package.json')), 'dist', 'cli.mjs');
}

/** @returns {string} */
function localTestExtensionId() {
  const file = path.join(ROOT, 'apps', 'extension', 'keys', 'local-test.json');
  const id = /** @type {{ extensionId?: unknown }} */ (JSON.parse(readFileSync(file, 'utf8'))).extensionId;
  if (typeof id !== 'string') throw new Error('apps/extension/keys/local-test.json has no "extensionId".');
  return id;
}

/**
 * Which mode the environment asks for.
 * @param {Env} env
 * @returns {'lite' | 'processes'}
 */
export function devMode(env) {
  const url = (env['DATABASE_URL'] ?? '').trim();
  return url === '' || url.startsWith('pglite://') ? 'lite' : 'processes';
}

/**
 * What stops the multi-process mode from working, as sentences for the developer (no values).
 * @param {Env} env
 * @returns {string[]}
 */
export function processModeProblems(env) {
  /** @type {string[]} */
  const problems = [];
  const has = (/** @type {string} */ key) => (env[key] ?? '').trim() !== '';
  if (!/^postgres(ql)?:\/\//.test((env['DATABASE_URL'] ?? '').trim())) {
    problems.push('DATABASE_URL must be a postgres:// URL (or unset it to use the lite stack).');
  }
  if ((env['STORAGE_DRIVER'] ?? '').trim() !== 's3') {
    problems.push(
      'STORAGE_DRIVER must be s3: the API and the worker are separate processes here and cannot share ' +
        'in-memory storage (an uploaded CV would never reach the parser).',
    );
  }
  for (const key of ['S3_ENDPOINT', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) {
    if (!has(key)) problems.push(`${key} is not set.`);
  }
  return problems;
}

/**
 * The environment of the API and worker processes: the developer's values over development defaults.
 * @param {Env} env
 * @returns {Record<string, string | undefined>}
 */
export function backendEnv(env) {
  const port = (env['PORT'] ?? '').trim() || DEFAULT_API_PORT;
  const fixturesPort = (env['FIXTURES_PORT'] ?? '').trim() || DEFAULT_FIXTURES_PORT;
  /** @type {Record<string, string>} */
  const defaults = {
    APP_ENV: 'development',
    PORT: port,
    PUBLIC_API_ORIGIN: `http://127.0.0.1:${port}`,
    ALLOWED_EXTENSION_IDS: localTestExtensionId(),
    AUTH_DEV_ENABLED: 'true',
    SUBMISSIONS_ENABLED: 'true',
    FIXTURES_BASE_URL: `http://127.0.0.1:${fixturesPort}`,
    SAMPLE_EMPLOYER_API_KEY: SAMPLE_EMPLOYER_DEV_API_KEY,
  };
  /** @type {Record<string, string | undefined>} */
  const merged = { ...env };
  for (const [key, value] of Object.entries(defaults)) {
    if ((merged[key] ?? '').trim() === '') merged[key] = value;
  }
  return merged;
}

/**
 * The long-running processes of one mode.
 * @param {'lite' | 'processes'} mode
 * @param {Env} env
 * @param {{ extension: boolean }} options
 * @returns {Service[]}
 */
export function planServices(mode, env, options) {
  const tsx = tsxCli();
  /** @type {Service[]} */
  const services = [];
  if (mode === 'lite') {
    services.push({
      name: 'lite',
      cwd: '.',
      args: [tsx, 'scripts/lite-stack.ts'],
      env: { ...env },
      ipc: true,
    });
  } else {
    const backend = backendEnv(env);
    const fixturesUrl = new URL(backend['FIXTURES_BASE_URL'] ?? `http://127.0.0.1:${DEFAULT_FIXTURES_PORT}`);
    services.push({
      name: 'fixtures',
      cwd: 'fixtures',
      args: [tsx, 'src/server/main.ts'],
      // The fixtures server reads PORT and HOST too: it gets its own, not the API's.
      env: {
        ...backend,
        PORT: fixturesUrl.port || DEFAULT_FIXTURES_PORT,
        HOST: '127.0.0.1',
        APP_ENV: 'development',
        NODE_ENV: undefined,
      },
    });
    services.push({ name: 'api', cwd: 'apps/api', args: [tsx, 'watch', 'src/main.ts'], env: backend });
    services.push({ name: 'worker', cwd: 'apps/worker', args: [tsx, 'watch', 'src/main.ts'], env: backend });
  }
  if (options.extension) {
    services.push({
      name: 'extension',
      cwd: 'apps/extension',
      args: [
        packageFile('apps/extension', 'vite', 'bin/vite.js'),
        'build',
        '--watch',
        '--mode',
        'local-test',
      ],
      env: { ...env },
    });
  }
  return services;
}

const COLOURS = ['36', '35', '33', '32', '34'];
const useColour = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;

/**
 * @param {string} name
 * @param {number} index
 * @param {number} width
 * @returns {string}
 */
function prefixOf(name, index, width) {
  const label = `[${name}]`.padEnd(width + 2);
  return useColour ? `\u001b[${COLOURS[index % COLOURS.length] ?? '36'}m${label}\u001b[0m ` : `${label} `;
}

/**
 * Copies a child's output to ours, one prefixed line at a time.
 * @param {ChildProcess} child
 * @param {string} prefix
 */
function pipeOutput(child, prefix) {
  for (const [stream, target] of /** @type {const} */ ([
    [child.stdout, process.stdout],
    [child.stderr, process.stderr],
  ])) {
    if (stream === null) continue;
    createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
      target.write(`${prefix}${line}\n`);
    });
  }
}

/**
 * @param {Service} service
 * @param {string} prefix
 * @returns {ChildProcess}
 */
function start(service, prefix) {
  const child = spawn(process.execPath, service.args, {
    cwd: path.join(ROOT, service.cwd),
    env: /** @type {NodeJS.ProcessEnv} */ (service.env),
    stdio: service.ipc === true ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
    // POSIX: a process group of its own, so the whole tree (tsx watch starts a second process) can
    // be signalled at once and a terminal Ctrl+C reaches only this script, which then stops the
    // children in order. Windows has no such groups: there the tree is ended with taskkill.
    detached: !IS_WINDOWS,
    windowsHide: true,
  });
  pipeOutput(child, prefix);
  return child;
}

/**
 * Asks a child to stop: the lite stack over IPC (it closes the database properly), anything else by
 * a signal to its process group. On Windows a console Ctrl+C has already reached every child, so
 * each gets a moment to act on it; a child that is still there afterwards (the stop did not come
 * from the console) has its process tree ended.
 * @param {ChildProcess} child
 * @param {Service} service
 */
function requestStop(child, service) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (service.ipc === true && child.connected) {
    child.send('shutdown', () => undefined);
    return;
  }
  if (IS_WINDOWS) {
    setTimeout(() => killTree(child), WINDOWS_CTRL_C_GRACE_MS);
    return;
  }
  try {
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGTERM');
  } catch {
    // already gone
  }
}

/**
 * Ends a child and everything it started, without asking.
 * @param {ChildProcess} child
 */
function killTree(child) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (IS_WINDOWS) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
      'error',
      () => child.kill(),
    );
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // already gone
  }
}

/**
 * Runs one command to its end with prefixed output.
 * @param {string} name
 * @param {string} cwd
 * @param {string[]} args
 * @param {Record<string, string | undefined>} env
 * @returns {Promise<number>}
 */
function runOnce(name, cwd, args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: path.join(ROOT, cwd),
      env: /** @type {NodeJS.ProcessEnv} */ (env),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    pipeOutput(child, prefixOf(name, 0, name.length));
    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<number>}
 */
async function main(argv) {
  const known = new Set(['--no-extension', '--no-seed', '--']);
  const unknown = argv.filter((arg) => !known.has(arg));
  if (unknown.length > 0) {
    console.error(`pnpm dev: unknown option ${unknown.join(' ')} (known: --no-extension, --no-seed)`);
    return 2;
  }
  const envFile = path.join(ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const mode = devMode(process.env);
  if (mode === 'processes') {
    const problems = processModeProblems(process.env);
    if (problems.length > 0) {
      console.error(
        'pnpm dev: DATABASE_URL is set, so the API and the worker run as separate processes, but:',
      );
      for (const problem of problems) console.error(`  - ${problem}`);
      console.error(
        'Start the services with `docker compose up -d --wait` and use the values of .env.example,',
      );
      console.error('or unset DATABASE_URL to run the lite stack (no Docker).');
      return 2;
    }
    if (!argv.includes('--no-seed')) {
      const backend = backendEnv(process.env);
      for (const command of ['migrate', 'seed']) {
        const code = await runOnce(command, 'apps/api', [tsxCli(), 'src/cli.ts', command], backend);
        if (code !== 0) {
          console.error(`pnpm dev: "${command}" failed (exit code ${String(code)}); nothing was started.`);
          return code;
        }
      }
    }
  }

  const services = planServices(mode, process.env, { extension: !argv.includes('--no-extension') });
  const width = Math.max(...services.map((service) => service.name.length));
  console.log(
    mode === 'lite'
      ? 'pnpm dev: lite stack (PGlite, in-memory storage, one process) - no DATABASE_URL for a PostgreSQL server is set'
      : 'pnpm dev: API, worker and fixtures as separate processes on DATABASE_URL and S3',
  );

  /** @type {{ service: Service, child: ChildProcess }[]} */
  const running = services.map((service, index) => ({
    service,
    child: start(service, prefixOf(service.name, index, width)),
  }));

  return new Promise((resolve) => {
    let exitCode = 0;
    let stopping = false;
    /** @type {NodeJS.Timeout | undefined} */
    let force;
    const alive = () => running.filter(({ child }) => child.exitCode === null && child.signalCode === null);

    const stopAll = (/** @type {string} */ reason) => {
      if (stopping) return;
      stopping = true;
      console.log(`pnpm dev: stopping (${reason})`);
      // The backend first, the build watcher last; each is only asked here.
      for (const { child, service } of [...running].reverse()) requestStop(child, service);
      force = setTimeout(() => {
        for (const { child, service } of alive()) {
          console.error(`pnpm dev: ${service.name} did not stop in time and was ended.`);
          killTree(child);
        }
      }, STOP_GRACE_MS);
    };

    for (const entry of running) {
      entry.child.once('error', (error) => {
        console.error(`pnpm dev: ${entry.service.name} could not be started (${error.name})`);
        exitCode = 1;
        stopAll(`${entry.service.name} failed to start`);
      });
      entry.child.once('exit', (code, signal) => {
        if (!stopping) {
          // Nothing here is meant to end by itself: one part gone means the stack is broken.
          exitCode = code === null || code === 0 ? 1 : code;
          stopAll(
            `${entry.service.name} exited ${signal === null ? `with code ${String(code)}` : `on ${signal}`}`,
          );
        }
        if (alive().length === 0) {
          clearTimeout(force);
          resolve(exitCode);
        }
      });
    }

    process.on('SIGINT', () => stopAll('Ctrl+C'));
    process.on('SIGTERM', () => stopAll('SIGTERM'));
    if (IS_WINDOWS) process.on('SIGBREAK', () => stopAll('Ctrl+Break'));
    if (process.env['JAA_DEV_STOP_ON_STDIN_EOF'] === '1') {
      process.stdin.on('end', () => stopAll('standard input was closed'));
      process.stdin.resume();
    }
    // Last resort for an exit that skipped the handlers above: leave no process behind.
    process.on('exit', () => {
      for (const { child } of alive()) killTree(child);
    });
  });
}

const entry = process.argv[1];
if (entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
