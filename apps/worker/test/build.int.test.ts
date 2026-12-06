// The production bundle of the worker: the job runner and, next to it, the CV parser child process.
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { parseCvIsolated } from '@jaa/cv';
import { readCvFixture } from '@jaa/fixtures/cv';
import { beforeAll, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const packageDir = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(packageDir, 'dist');

async function node(args: string[], env: NodeJS.ProcessEnv): Promise<{ code: number; stderr: string }> {
  try {
    const { stderr } = await run(process.execPath, args, { cwd: packageDir, env, timeout: 60_000 });
    return { code: 0, stderr };
  } catch (error) {
    const failed = error as { code?: unknown; stderr?: string };
    if (typeof failed.code !== 'number') throw error;
    return { code: failed.code, stderr: failed.stderr ?? '' };
  }
}

describe('production bundle', () => {
  beforeAll(async () => {
    const built = await node(['scripts/build.mjs'], process.env);
    expect(built.code, built.stderr).toBe(0);
  }, 120_000);

  it('puts the CV parser child next to the worker bundle', async () => {
    // The parser host inlined into main.mjs starts `cv-child.mjs` from its own directory.
    for (const file of ['main.mjs', 'cv-child.mjs']) {
      expect((await stat(path.join(dist, file))).size).toBeGreaterThan(10_000);
    }
  });

  it('builds a CV parser child that parses a PDF and a DOCX as a plain node process', async () => {
    const entry = path.join(dist, 'cv-child.mjs');
    const pdf = await parseCvIsolated(readCvFixture('asha-verma-single-column.pdf'), { entry });
    expect(pdf.status).toBe('ok');
    const docx = await parseCvIsolated(readCvFixture('asha-verma.docx'), { entry });
    expect(docx.status).toBe('ok');
    const encrypted = await parseCvIsolated(readCvFixture('encrypted.pdf'), { entry });
    expect(encrypted.status).toBe('encrypted');
  }, 60_000);

  it('exits non-zero on invalid configuration, naming keys only', async () => {
    const started = await node([path.join(dist, 'main.mjs')], {
      PATH: process.env['PATH'],
      APP_ENV: 'production',
      DATABASE_URL: 'postgres://user:top-secret-password@db/jaa',
    });
    expect(started.code).toBe(1);
    expect(started.stderr).toContain('Invalid configuration');
    expect(started.stderr).not.toContain('top-secret-password');
  });
});
