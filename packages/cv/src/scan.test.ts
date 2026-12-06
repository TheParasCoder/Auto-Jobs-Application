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

  it('flags a script entry whatever form its value has, and not the bare letters', async () => {
    for (const entry of [
      '/JS (app.alert\\(1\\))',
      '/JS<6170702e616c657274283129>',
      '/JS 9 0 R',
      '/JS\n9 0 R',
    ]) {
      const pdf = makeRawPdf({ pages: [text], extraObjects: [`<< /Type /Action ${entry} >>`] });
      expect(await scan(pdf), entry).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
    }
    const harmless = makeRawPdf({ pages: [text], extraObjects: ['<< /Kind /JS /JS /None >>'] });
    expect(await scan(harmless)).toEqual({ status: 'ok', type: 'pdf', flags: [] });
  });

  describe('stream data', () => {
    /** Reproducible bytes: the same "random" megabyte on every run. */
    function noise(length: number, alphabet?: string): string {
      let state = 0x2545f491;
      let out = '';
      for (let i = 0; i < length; i++) {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        const value = state >>> 16;
        out +=
          alphabet === undefined
            ? String.fromCharCode(value & 0xff)
            : alphabet.charAt(value % alphabet.length);
      }
      return out;
    }
    const streamObject = (dictionary: string, data: string): string =>
      `<< ${dictionary} /Length ${data.length} >>\nstream\n${data}\nendstream`;
    /** Every name the scanner flags, as it would turn up by chance in megabytes of compressed data. */
    const NAMES =
      '/JS (x) /JS<00> /JS 1 0 R /JavaScript /Launch /EmbeddedFile /EmbeddedFiles /OpenAction /Encrypt ';

    it('is not searched for names: a megabyte of image data with every flagged name in it is clean', async () => {
      const binary = noise(1024 * 1024).replace(/endstream|endobj/g, 'XXXXXXXXX');
      const data = Array.from({ length: 16 }, (_, part) =>
        binary.slice(part * 65536, (part + 1) * 65536),
      ).join(NAMES);
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: [streamObject('/Type /XObject /Subtype /Image /Width 1 /Height 1', data)],
      });
      expect(data).toContain('/JS (x)');
      expect(await scan(pdf)).toEqual({ status: 'ok', type: 'pdf', flags: [] });
    });

    it('is not searched for names when it is ASCII85 text either', async () => {
      const alphabet = Array.from({ length: 85 }, (_, index) => String.fromCharCode(33 + index)).join('');
      // 85 printable characters with "/", "J", "S", "(" and "<" among them: in a megabyte "/JS(" turns
      // up by chance in a few files out of a hundred. Here it is put in, so that every run has it.
      const encoded = noise(1024 * 1024, alphabet).replace(/endstream|endobj/g, 'XXXXXXXXX');
      const data = `${encoded.slice(0, 400_000)}/JS(${encoded.slice(400_000, 800_000)}/JS<${encoded.slice(800_000)}`;
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: [streamObject('/Filter [/ASCII85Decode /FlateDecode]', `${data}~>`)],
      });
      expect(await scan(pdf)).toEqual({ status: 'ok', type: 'pdf', flags: [] });
    });

    it('still reads the dictionary of a stream', async () => {
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: [streamObject('/Type /EmbeddedFile', NAMES), streamObject('/S /JavaScript', 'x')],
      });
      expect(await scan(pdf)).toMatchObject({ flags: ['pdf_javascript', 'pdf_embedded_file'] });
    });

    it('cannot be faked to hide a script: a "stream" inside a string hides nothing', async () => {
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: ['<< /A (>>\nstream\n) /S /JavaScript /JS (app.alert\\(1\\)) /B (endstream) >>'],
      });
      expect(await scan(pdf)).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
    });

    it('cannot be faked to hide a script: a "stream" inside a comment hides nothing', async () => {
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: ['<< /A 1 % >> stream\n/JS (app.alert\\(1\\)) /B (endstream) >>'],
      });
      expect(await scan(pdf)).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
    });

    it('cannot be faked to hide a script: a "stream" that runs over other objects hides nothing', async () => {
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: ['<< /Length 5 >>\nstream\nhello', '<< /JS (app.alert\\(1\\)) >>', '(endstream)'],
      });
      expect(await scan(pdf)).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
    });

    it('keeps everything when the structure cannot be followed', async () => {
      const pdf = makeRawPdf({
        pages: [text],
        extraObjects: ['<< /T (this string never closes >>', streamObject('', '/JS (x)')],
      });
      // Doubt leads to a flag, never to silence.
      expect(await scan(pdf)).toMatchObject({ status: 'ok', flags: ['pdf_javascript'] });
    });

    it.each([
      ['empty streams', '>>stream\nendstream ', ''],
      ['stream keywords that all run to one far end', '>>stream\nendobj ', ' endstream'],
      ['comments', '%\n', ''],
      ['strings', '()', ''],
    ])('stays linear on a file that is nothing but %s', async (_name, filler, last) => {
      // The scan runs in the worker process: four megabytes of structure must not cost more than data.
      const size = 4 * 1024 * 1024;
      const head = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
      const tail = `${last}\nstartxref\n0\n%%EOF\n`;
      const body = filler.repeat(Math.ceil(size / filler.length)).slice(0, size);
      const started = performance.now();
      const result = await scan(new Uint8Array(Buffer.from(head + body + tail, 'latin1')));
      expect(result).toEqual({ status: 'ok', type: 'pdf', flags: [] });
      expect(performance.now() - started).toBeLessThan(5_000);
    });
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
