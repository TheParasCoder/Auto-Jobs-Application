import {
  CV_FIXTURE_NAMES,
  CV_FIXTURES,
  makeDocxWithDoctype,
  makeDocxWithExternalRelationship,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  readCvFixture,
} from '@jaa/fixtures/cv';
import { describe, expect, it } from 'vitest';

import { DEFAULT_LIMITS } from './limits';
import { structuralScan } from './scan';
import { sniffFileType } from './sniff';
import { firstExtraObject, makeRawPdf } from './testing/pdf-builder';

const scan = (bytes: Uint8Array) => structuralScan(bytes, sniffFileType(bytes));

describe('structuralScan on the committed fixtures', () => {
  it.each(CV_FIXTURE_NAMES)('%s', async (name) => {
    const fixture = CV_FIXTURES[name];
    const result = await scan(readCvFixture(name));
    if (name === 'corrupt.pdf') {
      // Decided here: a truncated PDF has no end marker, so the scanner refuses it as corrupt.
      expect(fixture.expected).toEqual({ status: 'rejected', reason: 'corrupt' });
      expect(result).toEqual({ status: 'rejected', reason: 'corrupt', detail: 'pdf_no_eof' });
    } else if (name === 'not-a-cv.pdf') {
      expect(result).toEqual({ status: 'rejected', reason: 'unrecognized_type', detail: 'type_mismatch' });
    } else if (name === 'encrypted.pdf') {
      // The container is sound; the parser reports that it needs a password.
      expect(result).toEqual({ status: 'ok', type: 'pdf', flags: ['pdf_encrypted'] });
    } else {
      expect(result).toEqual({ status: 'ok', type: fixture.content, flags: [] });
    }
  });

  it('refuses a file whose bytes are not what the upload said', async () => {
    expect(await structuralScan(readCvFixture('asha-verma.docx'), 'pdf')).toEqual({
      status: 'rejected',
      reason: 'unrecognized_type',
      detail: 'type_mismatch',
    });
  });
});

describe('structuralScan on PDFs', () => {
  const text = ['A perfectly ordinary line of text for a perfectly ordinary page.'];

  it('flags script, launch, attachment and open actions without refusing the file', async () => {
    const extra = firstExtraObject(1);
    const pdf = makeRawPdf({
      pages: [text],
      catalogExtra: `/OpenAction ${extra} 0 R`,
      extraObjects: [
        '<< /Type /Action /S /JavaScript /JS (app.alert\\(1\\)) >>',
        '<< /Type /Action /S /Launch /F (calc.exe) >>',
        '<< /Type /EmbeddedFile /Length 0 >>\nstream\n\nendstream',
      ],
    });
    expect(await scan(pdf)).toEqual({
      status: 'ok',
      type: 'pdf',
      flags: ['pdf_javascript', 'pdf_launch_action', 'pdf_embedded_file', 'pdf_open_action'],
    });
  });

  it('sees through hex-escaped names', async () => {
    const pdf = makeRawPdf({ pages: [text], extraObjects: ['<< /S /J#61vaScript /J#53 (1) >>'] });
    expect(await scan(pdf)).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
  });

  it('does not mistake ordinary names for flags', async () => {
    const pdf = makeRawPdf({
      pages: [text],
      extraObjects: ['<< /JSON 1 /Launcher 2 /OpenActionX 3 /AAAAAA+Font 4 >>'],
    });
    expect(await scan(pdf)).toEqual({ status: 'ok', type: 'pdf', flags: [] });
  });

  it('refuses a PDF without end marker, cross-reference pointer or objects', async () => {
    const whole = Buffer.from(makeRawPdf({ pages: [text] })).toString('latin1');
    const bytes = (value: string) => new Uint8Array(Buffer.from(value, 'latin1'));
    expect(await scan(bytes(whole.replace('%%EOF', '')))).toMatchObject({
      reason: 'corrupt',
      detail: 'pdf_no_eof',
    });
    expect(await scan(bytes(whole.replace('startxref', 'startxxxx')))).toMatchObject({
      reason: 'corrupt',
      detail: 'pdf_no_xref',
    });
    expect(await scan(bytes('%PDF-1.4\nstartxref\n0\n%%EOF\n'))).toMatchObject({
      reason: 'corrupt',
      detail: 'pdf_no_objects',
    });
  });

  it('refuses an absurd number of objects', async () => {
    const pdf = makeRawPdf({ pages: [text], extraObjects: Array.from({ length: 50 }, () => '<< >>') });
    const limits = { ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, maxObjects: 40 } };
    expect(await structuralScan(pdf, 'pdf', limits)).toEqual({
      status: 'rejected',
      reason: 'limits_exceeded',
      detail: 'pdf_object_count',
    });
  });

  it('refuses an oversized file before looking at it', async () => {
    const pdf = makeOversizedPdf(DEFAULT_LIMITS.maxFileBytes + 1);
    expect(await structuralScan(pdf, 'pdf')).toEqual({
      status: 'rejected',
      reason: 'too_large',
      detail: 'file_size',
    });
    expect(await structuralScan(makeOversizedPdf(DEFAULT_LIMITS.maxFileBytes), 'pdf')).toMatchObject({
      status: 'ok',
    });
  });
});

describe('structuralScan on Office files', () => {
  it('refuses a zip bomb from the central directory alone', async () => {
    const bomb = await makeZipBombDocx();
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    const before = process.memoryUsage();
    const started = performance.now();
    const result = await scan(bomb);
    const after = process.memoryUsage();
    expect(result).toEqual({ status: 'rejected', reason: 'limits_exceeded', detail: 'zip_limits' });
    expect(performance.now() - started).toBeLessThan(2_000);
    // 300 MiB were declared; nothing of that order may have been allocated.
    expect(after.arrayBuffers - before.arrayBuffers).toBeLessThan(32 * 1024 * 1024);
  });

  it('refuses macro-enabled documents, also when the content types are disguised', async () => {
    for (const disguised of [false, true]) {
      expect(await scan(makeMacroDocx({ disguised }))).toEqual({
        status: 'rejected',
        reason: 'macro_enabled',
        detail: 'macro',
      });
    }
  });

  it('refuses a DOCTYPE in a document part', async () => {
    expect(await scan(makeDocxWithDoctype())).toEqual({
      status: 'rejected',
      reason: 'suspicious_content',
      detail: 'xml_doctype',
    });
  });

  it.each(['attachedTemplate', 'image'] as const)('flags an external %s relationship', async (kind) => {
    expect(await scan(makeDocxWithExternalRelationship(kind))).toEqual({
      status: 'ok',
      type: 'docx',
      flags: ['docx_external_relationship'],
    });
  });

  it('reports a password-protected Office file as encrypted and never parses a compound file', async () => {
    expect(await structuralScan(makeOleEncryptedFile(), 'ole')).toEqual({
      status: 'rejected',
      reason: 'encrypted',
      detail: 'ole_encrypted',
    });
    const legacy = new Uint8Array(512);
    legacy.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(await structuralScan(legacy, 'ole')).toEqual({
      status: 'rejected',
      reason: 'unrecognized_type',
      detail: 'ole_legacy',
    });
  });

  it('refuses a damaged archive', async () => {
    const docx = readCvFixture('asha-verma.docx');
    const cut = docx.slice(0, Math.floor(docx.length * 0.6));
    expect(await structuralScan(cut, sniffFileType(cut))).toMatchObject({ status: 'rejected' });
    expect(await structuralScan(cut, 'docx')).toMatchObject({ status: 'rejected' });
  });
});
