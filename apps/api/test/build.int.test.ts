// The production bundles and the operator CLI: the build script must produce runnable files (the
// image runs exactly these), and the CLI must behave as the deploy script expects.
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { TEST_ENV } from '@jaa/platform/testing';
import { beforeAll, describe, expect, it } from 'vitest';

import { CLI_COMMANDS, runCli } from '../src/index';
import type { CliCommand, CliIo } from '../src/index';

const run = promisify(execFile);
const packageDir = fileURLToPath(new URL('..', import.meta.url));
const cliBundle = path.join(packageDir, 'dist', 'cli.mjs');

interface Finished {
  code: number;
  stdout: string;
  stderr: string;
}

async function node(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<Finished> {
  try {
    const { stdout, stderr } = await run(process.execPath, args, {
      cwd: options.cwd ?? packageDir,
      env: options.env ?? process.env,
      timeout: 90_000,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stdout?: string; stderr?: string };
    if (typeof failed.code !== 'number') throw error;
    return { code: failed.code, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
  }
}

function capture(
  env: Record<string, string | undefined> = {},
): CliIo & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return { lines, errors, out: (line) => lines.push(line), err: (line) => errors.push(line), env };
}

describe('runCli', () => {
  it('lists every operator command in the help', async () => {
    const io = capture();
    expect(await runCli(['--help'], io)).toBe(0);
    const help = io.lines.join('\n');
    for (const name of ['migrate', 'seed', 'boards:sync', 'grants:add', 'grants:revoke', 'kill-switch:set']) {
      expect(help).toContain(name);
      expect(CLI_COMMANDS.some((command) => command.name === name)).toBe(true);
    }
  });

  it('exits with a usage error for no command and for an unknown one', async () => {
    expect(await runCli([], capture())).toBe(2);
    const io = capture();
    expect(await runCli(['drop-everything'], io)).toBe(2);
    expect(io.errors.join('\n')).toContain('Unknown command');
  });

  it('returns the exit code of the command and passes its arguments', async () => {
    const seen: string[][] = [];
    const commands: CliCommand[] = [
      {
        name: 'echo',
        summary: 'Test command.',
        run: async (args) => {
          seen.push([...args]);
          return 7;
        },
      },
    ];
    expect(await runCli(['echo', '--flag', 'value'], capture(), commands)).toBe(7);
    expect(seen).toEqual([['--flag', 'value']]);
  });

  it('prints the kind of an unexpected failure, never its message', async () => {
    const commands: CliCommand[] = [
      {
        name: 'explode',
        summary: 'Test command.',
        run: async () => {
          throw new Error('password=hunter2 for asha.verma@example.com');
        },
      },
    ];
    const io = capture();
    expect(await runCli(['explode'], io, commands)).toBe(1);
    expect(io.errors.join('\n')).toBe('explode failed: Error');
  });

  it('reports invalid configuration by key name and exits non-zero', async () => {
    const io = capture({ APP_ENV: 'production', DATABASE_URL: 'postgres://user:top-secret-password@db/jaa' });
    expect(await runCli(['migrate'], io)).toBe(1);
    const output = io.errors.join('\n');
    expect(output).toContain('Invalid configuration');
    expect(output).not.toContain('top-secret-password');
  });
});

describe('production bundle', () => {
  beforeAll(async () => {
    const built = await node(['scripts/build.mjs']);
    expect(built.code, built.stderr).toBe(0);
  }, 120_000);

  it('contains the server and the CLI', async () => {
    for (const file of ['main.mjs', 'cli.mjs']) {
      expect((await stat(path.join(packageDir, 'dist', file))).size).toBeGreaterThan(10_000);
    }
  });

  it('runs the CLI help with plain node and no configuration', async () => {
    const help = await node([cliBundle, '--help'], { env: { PATH: process.env['PATH'] } });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('migrate');
    expect(help.stdout).toContain('kill-switch:set');
  });

  it('exits non-zero for an unknown command', async () => {
    const unknown = await node([cliBundle, 'nope']);
    expect(unknown.code).toBe(2);
  });

  it('exits non-zero on invalid configuration, naming keys only', async () => {
    const started = await node([path.join(packageDir, 'dist', 'main.mjs')], {
      env: {
        PATH: process.env['PATH'],
        APP_ENV: 'production',
        DATABASE_URL: 'postgres://user:top-secret-password@db/jaa',
      },
    });
    expect(started.code).toBe(1);
    expect(started.stderr).toContain('Invalid configuration');
    expect(started.stderr).not.toContain('top-secret-password');
  });

  it('migrates from the bundle, whatever the working directory', async () => {
    // An empty in-memory database: the bundle must find packages/db/migrations relative to itself.
    const migrated = await node([cliBundle, 'migrate'], {
      cwd: os.tmpdir(),
      env: { ...process.env, ...TEST_ENV },
    });
    expect(migrated.code, migrated.stderr).toBe(0);
    expect(migrated.stdout).toContain('Migrations applied');
  }, 120_000);
});
