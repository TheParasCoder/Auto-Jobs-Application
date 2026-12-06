import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EXPECTATIONS,
  INJECTION_TEXT,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  readCvFixture,
} from '@jaa/fixtures/cv';
import { afterEach, describe, expect, it } from 'vitest';

import { ParseFailure } from './errors';
import {
  checkChildEntry,
  childPermissionFlags,
  defaultChildEntry,
  parseCvIsolated,
  ParserUnavailableError,
  runIsolated,
} from './host';
import type { IsolationOptions } from './host';
import { DEFAULT_LIMITS } from './limits';
import { parseCv } from './parse';
import { structuralScan } from './scan';
import { firstExtraObject, makeRawPdf } from './testing/pdf-builder';
import { documentText } from './text';

// Every test here starts real child processes.

const MIB = 1024 * 1024;
const standIn = (name: string): string =>
  fileURLToPath(new URL(`./testing/children/${name}.mjs`, import.meta.url));

async function failureOf(bytes: Uint8Array, options: IsolationOptions = {}): Promise<ParseFailure> {
  try {
    await runIsolated(bytes, options);
  } catch (error) {
    if (error instanceof ParseFailure) return error;
    throw error;
  }
  throw new Error('expected the isolated parser to refuse the file');
}

describe('parseCvIsolated: committed fixtures through the process boundary', () => {
  it('runs the TypeScript child next to the host when started from source', () => {
    expect(defaultChildEntry().replace(/\\/g, '/')).toMatch(/packages\/cv\/src\/child\.ts$/);
  });

  it('returns exactly what the in-process parser returns for a PDF and a DOCX', async () => {
    for (const name of ['asha-verma-two-column.pdf', 'asha-verma.docx'] as const) {
      const run = await runIsolated(readCvFixture(name));
      expect(run.document).toEqual(await parseCv(readCvFixture(name)));
      expect(run.document.lines[0]?.text).toBe(EXPECTATIONS[name].fullName);
      // Legitimate files stay far below the memory budget.
      expect(run.childPeakRssBytes).toBeLessThan(250 * MIB);
    }
  });

  it('maps every other fixture to its outcome', async () => {
    // One child at a time, as in production.
    const outcomes = [];
    for (const name of ['encrypted.pdf', 'scanned.pdf', 'corrupt.pdf', 'not-a-cv.pdf'] as const) {
      outcomes.push(await parseCvIsolated(readCvFixture(name)));
    }
    expect(outcomes).toEqual([
      { status: 'encrypted' },
      { status: 'scanned', pageCount: 2 },
      // corrupt.pdf: unreadable for the parser; the structural scan refuses it first as rejected / corrupt.
      { status: 'unreadable', reason: 'corrupt' },
      { status: 'rejected', reason: 'unrecognized_type' },
    ]);
  });
});

describe('parseCvIsolated: hostile files', () => {
  it('refuses a zip bomb early and without inflating it', async () => {
    const bomb = await makeZipBombDocx();
    const started = performance.now();
    const failure = await failureOf(bomb);
    expect(failure.code).toBe('too_large');
    expect(failure.detail.limit).toBe('archive');
    // 300 MiB declared: the child never came near it, and the RSS watchdog did not have to step in.
    expect(failure.detail.reason).toBeUndefined();
    expect(failure.detail.childPeakRssBytes).toBeLessThan(200 * MIB);
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it('survives a zip bomb that lies about its size', async () => {
    const failure = await failureOf(await makeZipBombDocx({ lieAboutSize: true }));
    expect(failure.code).toBe('corrupt');
    expect(failure.detail.childPeakRssBytes).toBeLessThan(200 * MIB);
  });

  it('reports macros, locked Office files and oversized files', async () => {
    const macro = await parseCvIsolated(makeMacroDocx());
    const locked = await parseCvIsolated(makeOleEncryptedFile());
    const oversized = await parseCvIsolated(makeOversizedPdf(DEFAULT_LIMITS.maxFileBytes + 1));
    expect(macro).toEqual({ status: 'rejected', reason: 'macro_enabled' });
    expect(locked).toEqual({ status: 'encrypted' });
    expect(oversized).toEqual({ status: 'rejected', reason: 'too_large' });
  });

  it('enforces the page limit', async () => {
    const limits = { ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, maxPages: 1 } };
    expect(await parseCvIsolated(readCvFixture('asha-verma-single-column.pdf'), { limits })).toEqual({
      status: 'limits_exceeded',
      limit: 'pages',
    });
  });

  it('ends a parser that outgrows its memory budget', async () => {
    // A budget below what Node itself needs: the watchdog must fire as soon as it starts.
    const failure = await failureOf(readCvFixture('asha-verma-single-column.pdf'), { maxRssMb: 8 });
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'memory', reason: 'rss' } });
  });
});

describe('parseCvIsolated: nothing in a file is executed or fetched', () => {
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await close?.();
    close = undefined;
  });

  it('reads script, open-action and link targets as data and contacts nobody', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    close = () => new Promise((resolve) => server.close(() => resolve()));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const extra = firstExtraObject(1);
    const pdf = makeRawPdf({
      pages: [['Asha Verma', 'Portfolio and published work samples', INJECTION_TEXT.slice(0, 66)]],
      catalogExtra: `/OpenAction ${extra} 0 R`,
      firstPageExtra: `/Annots [${extra + 1} 0 R ${extra + 2} 0 R]`,
      extraObjects: [
        `<< /Type /Action /S /JavaScript /JS (app.launchURL\\("${origin}/from-script", true\\);) >>`,
        `<< /Type /Annot /Subtype /Link /Rect [70 700 400 716] /Border [0 0 0] /A << /S /URI /URI (${origin}/from-link) >> >>`,
        '<< /Type /Annot /Subtype /Link /Rect [70 680 400 696] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>',
      ],
    });

    expect(await structuralScan(pdf, 'pdf')).toEqual({
      status: 'ok',
      type: 'pdf',
      flags: ['pdf_javascript', 'pdf_open_action'],
    });
    const outcome = await parseCvIsolated(pdf);
    if (outcome.status !== 'ok') throw new Error(`unexpected outcome ${outcome.status}`);
    expect(outcome.document.lines.map((line) => line.text)).toEqual([
      'Asha Verma',
      'Portfolio and published work samples',
      INJECTION_TEXT.slice(0, 66),
    ]);
    // The link is reported with the text under it; the script URL scheme is dropped.
    expect(outcome.document.links).toEqual([
      { text: 'Portfolio and published work samples', url: `${origin}/from-link` },
    ]);
    expect(requests).toEqual([]);
  });

  it('hands back the injection CV as text only', async () => {
    const outcome = await parseCvIsolated(readCvFixture('asha-verma-injection.pdf'));
    if (outcome.status !== 'ok') throw new Error(`unexpected outcome ${outcome.status}`);
    expect(documentText(outcome.document).replace(/\s+/g, ' ')).toContain(INJECTION_TEXT);
    expect(outcome.document.links).toEqual([]);
    expect(Object.keys(outcome)).toEqual(['status', 'document']);
  });
});

describe('parseCvIsolated: the process boundary', () => {
  const pdf = (): Uint8Array => readCvFixture('asha-verma-single-column.pdf');

  it('gives the child none of the parent environment', async () => {
    const secrets = {
      DATABASE_URL: 'postgres://user:secret@db.example.test/app',
      JAA_CV_TEST_SECRET: 'top-secret',
    };
    const previous = Object.fromEntries(Object.keys(secrets).map((name) => [name, process.env[name]]));
    Object.assign(process.env, secrets);
    try {
      const run = await runIsolated(pdf(), { entry: standIn('env-probe') });
      const names = run.document.lines.map((line) => line.text.toUpperCase());
      expect(names).not.toContain('DATABASE_URL');
      expect(names).not.toContain('JAA_CV_TEST_SECRET');
      expect(names).not.toContain('NODE_OPTIONS');
      // Whatever is there was put there by the operating system (Windows adds SYSTEMROOT and friends), not by us.
      const inherited = names.filter(
        (name) =>
          !/^(SYSTEM|WIN|HOME|USER|LOGON|TEMP|TMP|PATH|COMSPEC|OS$|PROCESSOR|NUMBER_OF|COMPUTERNAME|APPDATA|LOCALAPPDATA|PROGRAM|COMMONPROGRAM|ALLUSERSPROFILE|PUBLIC|PSMODULEPATH|DRIVERDATA)/.test(
            name,
          ),
      );
      expect(inherited).toEqual([]);
    } finally {
      for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it('kills a parser that hangs', async () => {
    const started = performance.now();
    const failure = await failureOf(pdf(), { entry: standIn('hang'), timeoutMs: 400 });
    expect(failure.code).toBe('timeout');
    expect(performance.now() - started).toBeLessThan(8_000);
    expect(await parseCvIsolated(pdf(), { entry: standIn('hang'), timeoutMs: 400 })).toEqual({
      status: 'unreadable',
      reason: 'timeout',
    });
  });

  it('treats garbage and wrong shapes on stdout as a crash', async () => {
    for (const name of ['garbage', 'wrong-shape']) {
      expect((await failureOf(pdf(), { entry: standIn(name) })).code).toBe('internal');
      expect(await parseCvIsolated(pdf(), { entry: standIn(name) })).toEqual({
        status: 'unreadable',
        reason: 'crashed',
      });
    }
  });

  it('caps what the child may write', async () => {
    const failure = await failureOf(pdf(), {
      entry: standIn('flood'),
      maxOutputBytes: MIB,
      timeoutMs: 10_000,
    });
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'output' } });
  });

  it('refuses more lines than the limit, whatever the child claims', async () => {
    const failure = await failureOf(pdf(), { entry: standIn('many-lines') });
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'text', lines: 20_000 } });
    expect(await parseCvIsolated(pdf(), { entry: standIn('many-lines') })).toEqual({
      status: 'limits_exceeded',
      limit: 'text',
    });
  });
});

describe('parseCvIsolated: a parser that cannot run is not a fault of the file', () => {
  const pdf = (): Uint8Array => readCvFixture('asha-verma-single-column.pdf');

  async function unavailable(run: Promise<unknown>): Promise<ParserUnavailableError> {
    try {
      await run;
    } catch (error) {
      if (error instanceof ParserUnavailableError) return error;
      throw error;
    }
    throw new Error('expected the parser to be reported as unavailable');
  }

  it('rejects when the child entry does not exist: no outcome is made up for the file', async () => {
    const error = await unavailable(parseCvIsolated(pdf(), { entry: standIn('does-not-exist') }));
    expect(error.reason).toBe('entry_missing');
    expect(error).not.toBeInstanceOf(ParseFailure);
  });

  it('rejects when the process cannot be started', async () => {
    // The child is started with process.execPath: pointing it at nothing makes spawn itself fail,
    // as it does when the machine is out of memory or of process slots.
    const previous = process.execPath;
    process.execPath = standIn('no-such-node-binary');
    try {
      const error = await unavailable(parseCvIsolated(pdf(), { entry: standIn('garbage') }));
      expect(error.reason).toBe('spawn_failed');
      expect(error.detail.errno).toBe('ENOENT');
    } finally {
      process.execPath = previous;
    }
  });

  it('rejects when the entry cannot be loaded', async () => {
    const error = await unavailable(parseCvIsolated(pdf(), { entry: standIn('missing-import') }));
    expect(error.reason).toBe('startup_failed');
  });

  it('rejects when the child reports that a parser dependency is missing', async () => {
    const error = await unavailable(parseCvIsolated(pdf(), { entry: standIn('setup-failure') }));
    expect(error).toMatchObject({
      reason: 'startup_failed',
      detail: { exitCode: 71, cause: 'ERR_MODULE_NOT_FOUND' },
    });
  });

  it('rejects when the real child cannot load pdf.js, yauzl or saxes', async () => {
    // Read access to the source files only: every package the parser imports is out of reach, as it
    // is in an image that was built without them.
    const execArgv = [
      '--permission',
      `--allow-fs-read=${join(dirname(defaultChildEntry()), '*')}`,
      '--allow-worker',
    ];
    for (const name of ['asha-verma-single-column.pdf', 'asha-verma.docx'] as const) {
      const error = await unavailable(parseCvIsolated(readCvFixture(name), { execArgv }));
      expect(error, name).toMatchObject({ reason: 'startup_failed', detail: { exitCode: 71 } });
    }
    const check = await unavailable(checkChildEntry({ execArgv }));
    expect(check.reason).toBe('startup_failed');
  });

  it('still reports a parser that died while reading the file as a crash of that file', async () => {
    expect(await parseCvIsolated(pdf(), { entry: standIn('garbage') })).toEqual({
      status: 'unreadable',
      reason: 'crashed',
    });
  });
});

describe('checkChildEntry', () => {
  it('passes for the real child, started exactly as a parse would start it', async () => {
    const result = await checkChildEntry();
    expect(result.entry).toBe(defaultChildEntry());
    expect(result.ms).toBeGreaterThan(0);
  });

  it('rejects for a missing entry, a child that cannot load and a child that does not parse', async () => {
    const reasons = [];
    for (const name of ['does-not-exist', 'missing-import', 'setup-failure', 'garbage', 'env-probe']) {
      try {
        await checkChildEntry({ entry: standIn(name) });
        reasons.push('passed');
      } catch (error) {
        reasons.push(error instanceof ParserUnavailableError ? error.reason : 'other error');
      }
    }
    expect(reasons).toEqual([
      'entry_missing',
      'startup_failed',
      'startup_failed',
      'self_check_failed',
      'self_check_failed',
    ]);
  });
});

describe('parseCvIsolated: the permission model', () => {
  let directory: string | undefined;
  afterEach(() => {
    if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    directory = undefined;
  });

  /** A file that stands for anything the worker can read: configuration, another candidate's CV. */
  function outsideFile(): string {
    directory = mkdtempSync(join(tmpdir(), 'jaa-cv-sandbox-'));
    const path = join(directory, 'secret.txt');
    writeFileSync(path, 'not for the parser');
    return path;
  }
  const probe = async (path: string, options: IsolationOptions = {}): Promise<Record<string, string>> => {
    const run = await runIsolated(new TextEncoder().encode(JSON.stringify({ outside: path })), {
      ...options,
      entry: standIn('fs-probe'),
    });
    return Object.fromEntries(
      run.document.lines.map((line) => {
        const at = line.text.indexOf(': ');
        return [line.text.slice(0, at), line.text.slice(at + 2)];
      }),
    );
  };

  it('keeps the child away from files outside its own code, from writing and from starting processes', async () => {
    const path = outsideFile();
    expect(await probe(path)).toEqual({
      read: 'ERR_ACCESS_DENIED',
      write: 'ERR_ACCESS_DENIED',
      spawn: 'ERR_ACCESS_DENIED',
      // What pdf.js loads from its package directory is still there.
      assets: 'ok',
    });
    expect(existsSync(`${path}.written`)).toBe(false);
  });

  it('is what holds the child back: without it the same child reads the file', async () => {
    const path = outsideFile();
    const result = await probe(path, { sandbox: false });
    expect(result.read).toBe('read 18 characters');
    expect(result.spawn).toBe('spawned');
  });

  it('leaves the flags to a caller who passes its own permission flags', async () => {
    const path = outsideFile();
    const result = await probe(path, {
      execArgv: ['--permission', `--allow-fs-read=${join(dirname(standIn('fs-probe')), '*')}`],
    });
    // Only the stand-in's own directory: not even node_modules.
    expect(result).toMatchObject({ read: 'ERR_ACCESS_DENIED', assets: 'ERR_ACCESS_DENIED' });
  });

  it('grants read access to the entry directory and the node_modules trees above it, nothing wider', () => {
    const entry = defaultChildEntry();
    const flags = childPermissionFlags(entry);
    expect(flags[0]).toBe('--permission');
    expect(flags).toContain('--allow-worker');
    expect(flags).toContain(`--allow-fs-read=${join(dirname(entry), '*')}`);
    const readable = flags
      .filter((flag) => flag.startsWith('--allow-fs-read='))
      .map((flag) => flag.slice('--allow-fs-read='.length));
    expect(readable.length).toBeGreaterThan(2);
    for (const path of readable) {
      expect(path === join(dirname(entry), '*') || /[\\/]node_modules[\\/]\*$/.test(path), path).toBe(true);
    }
    expect(flags.some((flag) => /^--allow-(?:fs-write|child-process|addons|wasi)/.test(flag))).toBe(false);
  });

  it('does not get in the way of the memory watchdog or of either parser', async () => {
    // The fixture tests above already run under the permission model; this pins that they do.
    const run = await runIsolated(readCvFixture('asha-verma.docx'));
    expect(run.document.kind).toBe('docx');
    const failure = await failureOf(readCvFixture('asha-verma-single-column.pdf'), { maxRssMb: 8 });
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'memory', reason: 'rss' } });
  });
});
