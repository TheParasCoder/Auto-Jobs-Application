import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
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
import { defaultChildEntry, parseCvIsolated, runIsolated } from './host';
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

  it('reports a missing child entry instead of throwing something else', async () => {
    expect(await parseCvIsolated(pdf(), { entry: standIn('does-not-exist') })).toEqual({
      status: 'unreadable',
      reason: 'crashed',
    });
  });
});
