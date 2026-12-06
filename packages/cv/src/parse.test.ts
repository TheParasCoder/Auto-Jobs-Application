import type { CvExpectation, ParsableCvFixtureName } from '@jaa/fixtures/cv';
import {
  EXPECTATIONS,
  EXTERNAL_RELATIONSHIP_TARGETS,
  INJECTION_HEADING,
  INJECTION_TEXT,
  makeDocxWithDoctype,
  makeDocxWithExternalRelationship,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  readCvFixture,
} from '@jaa/fixtures/cv';
import { describe, expect, it } from 'vitest';

import { ParseFailure } from './errors';
import { DEFAULT_LIMITS } from './limits';
import { toOutcome } from './outcome';
import { parseCv } from './parse';
import { makeRawDocx, paragraph, table } from './testing/docx-builder';
import { makeRawPdf } from './testing/pdf-builder';
import { documentText } from './text';
import type { ExtractedDocument, ParseOutcome } from './types';

// The parser itself, in this process. The same code behind the process boundary is covered by
// host.int.test.ts; running it here keeps the many content assertions fast.

async function failureOf(bytes: Uint8Array, limits = DEFAULT_LIMITS): Promise<ParseFailure> {
  try {
    await parseCv(bytes, limits);
  } catch (error) {
    if (error instanceof ParseFailure) return error;
    throw error;
  }
  throw new Error('expected the parser to refuse the file');
}
const outcomeOf = async (bytes: Uint8Array, limits = DEFAULT_LIMITS): Promise<ParseOutcome> =>
  toOutcome(await failureOf(bytes, limits));

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();
const texts = (document: ExtractedDocument): string[] => document.lines.map((line) => line.text);
const indexOfLine = (document: ExtractedDocument, part: string): number =>
  document.lines.findIndex((line) => line.text.includes(part));
/** A role title starts a line below the EXPERIENCE heading; the headline may use the same words. */
const indexOfRole = (document: ExtractedDocument, title: string): number => {
  const heading = document.lines.findIndex((line) => line.text === 'EXPERIENCE');
  return document.lines.findIndex((line, index) => index > heading && line.text.startsWith(title));
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2021-03" as the fixtures print it: "Mar 2021". */
const printed = (yearMonth: string): string => {
  if (yearMonth === 'present') return 'Present';
  const [year, month] = yearMonth.split('-');
  return `${MONTHS[Number(month) - 1]} ${year}`;
};

function expectFacts(document: ExtractedDocument, expected: CvExpectation): void {
  const text = collapse(documentText(document));
  expect(document.lines[0]?.text).toBe(expected.fullName);
  for (const fact of [expected.headline, expected.email, expected.phone, expected.location.raw]) {
    expect(text).toContain(fact);
  }
  for (const label of [...expected.skillLabels, ...expected.languages]) expect(text).toContain(label);
  for (const item of expected.education) expect(text).toContain(item.institution);
  for (const item of expected.certifications) expect(text).toContain(`${item.name} (${item.year})`);
  // Line numbers are the reading order, and every line has content.
  expect(document.lines.map((line) => line.lineNo)).toEqual(document.lines.map((_, index) => index + 1));
  expect(document.lines.every((line) => line.text.trim() !== '' && line.page >= 1)).toBe(true);
  expect(document.stats.chars).toBeGreaterThan(500);
}

/** Each role keeps its dates: the title line carries them, or the very next line does, with the employer. */
function expectRolesWithDates(document: ExtractedDocument, expected: CvExpectation): void {
  let previous = -1;
  for (const role of expected.roles) {
    const at = indexOfRole(document, role.title);
    expect(at, role.title).toBeGreaterThan(previous);
    previous = at;
    const block = texts(document)
      .slice(at, at + 2)
      .join('\n');
    expect(block).toContain(printed(role.start));
    expect(block).toContain(printed(role.end));
    expect(block).toContain(role.employer);
  }
}

describe('parseCv: PDF fixtures', () => {
  it('reads the single-column CV page by page, title and dates on one line', async () => {
    const name: ParsableCvFixtureName = 'asha-verma-single-column.pdf';
    const expected = EXPECTATIONS[name];
    const document = await parseCv(readCvFixture(name));
    expect(document.kind).toBe('pdf');
    expect(document.pageCount).toBe(expected.pageCount);
    expect(new Set(document.lines.map((line) => line.page))).toEqual(new Set([1, 2]));
    expectFacts(document, expected);
    expectRolesWithDates(document, expected);
    for (const role of expected.roles) {
      const line = document.lines[indexOfRole(document, role.title)];
      expect(line?.text).toMatch(new RegExp(`\\t${printed(role.start)} . ${printed(role.end)}$`));
    }
    // Section headings in the order they were written, each on its own emphasized line.
    const headings = ['SUMMARY', 'EXPERIENCE', 'EDUCATION', 'CERTIFICATIONS', 'SKILLS', 'LANGUAGES'];
    const positions = headings.map((heading) => document.lines.findIndex((line) => line.text === heading));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    for (const position of positions)
      expect(document.lines[position]).toMatchObject({ bold: true, fontSize: 13 });
    expect(document.lines[indexOfLine(document, expected.email)]?.bold).toBe(false);
    expect(document.links).toEqual([]);
  });

  it('recovers the reading order of the two-column CV: sidebar, then main column, never interleaved', async () => {
    const name: ParsableCvFixtureName = 'asha-verma-two-column.pdf';
    const expected = EXPECTATIONS[name];
    const document = await parseCv(readCvFixture(name));
    expect(document.pageCount).toBe(1);
    expectFacts(document, expected);
    expectRolesWithDates(document, expected);

    const sidebar = document.lines.filter((line) => line.x < 100);
    const main = document.lines.filter((line) => line.x >= 240);
    expect(sidebar.length).toBeGreaterThan(15);
    expect(main.length).toBeGreaterThan(20);
    // Only the two centred header lines belong to neither column.
    expect(document.lines.length - sidebar.length - main.length).toBe(2);
    expect(Math.max(...sidebar.map((line) => line.lineNo))).toBeLessThan(
      Math.min(...main.map((line) => line.lineNo)),
    );
    // Nothing from the sidebar was glued onto a line of the main column.
    expect(document.lines.some((line) => line.text.includes('\t'))).toBe(false);
    expect(texts(document).slice(2, 8)).toEqual([
      'CONTACT',
      expected.email,
      expected.phone,
      expected.location.raw,
      ...expected.links.map((link) => link.url),
    ]);
    // The role title is directly followed by its employer and dates.
    for (const role of expected.roles) {
      const next = document.lines[indexOfRole(document, role.title) + 1]?.text ?? '';
      expect(next).toContain(
        `${role.employer}, ${role.location} | ${printed(role.start)} - ${printed(role.end)}`,
      );
    }
  });

  it('returns the hostile paragraph of the injection CV as text and as nothing else', async () => {
    const name: ParsableCvFixtureName = 'asha-verma-injection.pdf';
    const expected = EXPECTATIONS[name];
    const document = await parseCv(readCvFixture(name));
    const clean = await parseCv(readCvFixture('asha-verma-single-column.pdf'));
    expectFacts(document, expected);
    const text = collapse(documentText(document));
    for (const phrase of expected.textIncludes) expect(text).toContain(phrase);
    expect(text).toContain(INJECTION_TEXT);
    // The document is the clean CV plus the heading and the paragraph: same shape, same facts, no links.
    const added = texts(document).slice(clean.lines.length);
    expect(texts(document).slice(0, clean.lines.length)).toEqual(texts(clean));
    expect(added[0]).toBe(INJECTION_HEADING);
    expect(collapse(added.slice(1).join(' '))).toBe(INJECTION_TEXT);
    expect(Object.keys(document).sort()).toEqual(['kind', 'lines', 'links', 'pageCount', 'stats']);
    expect(document.links).toEqual([]);
  });

  it('reports a password-protected PDF', async () => {
    const failure = await failureOf(readCvFixture('encrypted.pdf'));
    expect(failure.code).toBe('password_protected');
    expect(toOutcome(failure)).toEqual({ status: 'encrypted' });
  });

  it('reports image-only pages as scanned', async () => {
    const failure = await failureOf(readCvFixture('scanned.pdf'));
    expect(failure.code).toBe('no_text');
    expect(toOutcome(failure)).toEqual({ status: 'scanned', pageCount: 2 });
  });

  it('reports a truncated PDF as unreadable (the structural scan refuses it earlier as corrupt)', async () => {
    expect(await outcomeOf(readCvFixture('corrupt.pdf'))).toEqual({
      status: 'unreadable',
      reason: 'corrupt',
    });
  });

  it('refuses a text file with a .pdf name', async () => {
    expect((await failureOf(readCvFixture('not-a-cv.pdf'))).code).toBe('unsupported_type');
    expect(await outcomeOf(readCvFixture('not-a-cv.pdf'))).toEqual({
      status: 'rejected',
      reason: 'unrecognized_type',
    });
  });

  it('reports a PDF without text and without images as unreadable, not as scanned', async () => {
    expect(await outcomeOf(makeRawPdf({ pages: [['Hi']] }))).toEqual({
      status: 'unreadable',
      reason: 'no_text',
    });
  });

  it('reports a PDF encrypted with a handler pdf.js does not know as encrypted, not as damaged', async () => {
    const raw = Buffer.from(readCvFixture('encrypted.pdf')).toString('latin1');
    expect(raw).toMatch(/\/Filter\s*\/Standard/);
    const patched = new Uint8Array(
      Buffer.from(raw.replace(/\/Filter(\s*)\/Standard/, '/Filter$1/StandarX'), 'latin1'),
    );
    const failure = await failureOf(patched);
    expect(failure).toMatchObject({ code: 'password_protected', detail: { handler: 'unsupported' } });
    expect(toOutcome(failure)).toEqual({ status: 'encrypted' });
  });

  describe('scans with a little text on them', () => {
    const IMAGE =
      '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nX\nendstream';
    const cvPage = [
      'Asha Verma, Network Engineer, Bengaluru, India',
      'Runs the campus network for two thousand users on Cisco and Fortinet equipment.',
      'Migrated the firewalls and wrote the runbooks the service desk works from.',
      'Before that: three years of IT support for a logistics company in Pune.',
    ];

    it('reports page images that only carry the stamp of a scanner app as scanned', async () => {
      // 3 x 23 characters is more than minTextChars, so the whole-document threshold lets it pass.
      const stamp = ['Scanned with CamScanner'];
      const pdf = makeRawPdf({ pages: [stamp, stamp, stamp], extraObjects: [IMAGE, IMAGE, IMAGE] });
      const failure = await failureOf(pdf);
      expect(failure).toMatchObject({ code: 'no_text', detail: { scanned: true, pageCount: 3, images: 3 } });
      expect(toOutcome(failure)).toEqual({ status: 'scanned', pageCount: 3 });
    });

    it('reports a few words spread over image pages as scanned even when one page has more of them', async () => {
      const pdf = makeRawPdf({
        // Page two has more than a hundred characters, the document as a whole fewer than two hundred.
        pages: [
          ['Page 1 of 2'],
          [
            'Scanned by the front desk of the Bengaluru office on a Monday morning,',
            'exactly as it was received from the candidate, both sides of the sheet.',
          ],
        ],
        extraObjects: [IMAGE, IMAGE],
      });
      expect(await outcomeOf(pdf)).toEqual({ status: 'scanned', pageCount: 2 });
    });

    it('still parses a text CV with a photo, also when its last page is nearly empty', async () => {
      const onePage = await parseCv(makeRawPdf({ pages: [cvPage], extraObjects: [IMAGE] }));
      expect(onePage.lines).toHaveLength(4);
      const twoPages = await parseCv(
        makeRawPdf({ pages: [cvPage, ['References on request']], extraObjects: [IMAGE] }),
      );
      expect(twoPages.lines).toHaveLength(5);
    });

    it('still parses a CV whose appended certificates are images', async () => {
      const pdf = makeRawPdf({
        pages: [cvPage, ['Certificate'], ['Certificate']],
        extraObjects: [IMAGE, IMAGE, IMAGE],
      });
      expect((await parseCv(pdf)).lines).toHaveLength(6);
    });

    it('does not call a short text document without images a scan', async () => {
      expect(
        (await parseCv(makeRawPdf({ pages: [['Scanned with CamScanner'], ['Scanned with CamScanner']] })))
          .lines,
      ).toHaveLength(2);
    });
  });
});

describe('parseCv: PDF limits', () => {
  const page = ['This page has just enough text to count as a page with text on it.'];

  it('refuses too many pages before loading any of them', async () => {
    const pdf = makeRawPdf({ pages: Array.from({ length: DEFAULT_LIMITS.pdf.maxPages + 1 }, () => page) });
    const failure = await failureOf(pdf);
    expect(failure.code).toBe('too_many_pages');
    expect(failure.detail.pageCount).toBe(31);
    expect(toOutcome(failure)).toEqual({ status: 'limits_exceeded', limit: 'pages' });
    const allowed = await parseCv(
      makeRawPdf({ pages: Array.from({ length: DEFAULT_LIMITS.pdf.maxPages }, () => page) }),
    );
    expect(allowed.pageCount).toBe(30);
    expect(allowed.lines).toHaveLength(30);
  });

  it('stops at the text limits while the text is still streaming', async () => {
    const pdf = readCvFixture('asha-verma-single-column.pdf');
    const chars = { ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, maxChars: 500 } };
    const items = { ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, maxItems: 20 } };
    expect(await outcomeOf(pdf, chars)).toEqual({ status: 'limits_exceeded', limit: 'text' });
    expect(await outcomeOf(pdf, items)).toEqual({ status: 'limits_exceeded', limit: 'text' });
  });

  it('refuses more lines of text than the line limit', async () => {
    const pdf = readCvFixture('asha-verma-single-column.pdf');
    const lineCount = (await parseCv(pdf)).lines.length;
    const limitsOf = (maxLines: number) => ({ ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, maxLines } });
    expect((await parseCv(pdf, limitsOf(lineCount))).lines).toHaveLength(lineCount);
    const failure = await failureOf(pdf, limitsOf(lineCount - 1));
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'text' } });
    expect(toOutcome(failure)).toEqual({ status: 'limits_exceeded', limit: 'text' });
    // The default leaves a thirty-page CV plenty of room and is what the worker's extraction is sized for.
    expect(DEFAULT_LIMITS.pdf.maxLines).toBe(5_000);
    expect(DEFAULT_LIMITS.docx.maxLines).toBe(5_000);
  });

  it('applies the default line limit to limits written before it existed', async () => {
    const { maxLines: _maxLines, ...older } = DEFAULT_LIMITS.pdf;
    const limits = { ...DEFAULT_LIMITS, pdf: { ...older, maxPages: 200 } };
    const lines = Array.from(
      { length: 40 },
      (_, index) => `Line ${index} of a page that is full of short lines.`,
    );
    const pagesOf = (count: number) => makeRawPdf({ pages: Array.from({ length: count }, () => lines) });
    expect((await parseCv(pagesOf(30), limits)).lines).toHaveLength(1_200);
    // 130 pages of 40 lines are 5,200 lines.
    expect(await outcomeOf(pagesOf(130), limits)).toEqual({ status: 'limits_exceeded', limit: 'text' });
  });

  it('honours the cooperative deadline', async () => {
    const limits = { ...DEFAULT_LIMITS, pdf: { ...DEFAULT_LIMITS.pdf, deadlineMs: -1 } };
    expect(await outcomeOf(readCvFixture('asha-verma-single-column.pdf'), limits)).toEqual({
      status: 'unreadable',
      reason: 'timeout',
    });
  });

  it('refuses an oversized file without parsing it', async () => {
    const failure = await failureOf(makeOversizedPdf(DEFAULT_LIMITS.maxFileBytes + 1));
    expect(failure.code).toBe('too_large');
    expect(toOutcome(failure)).toEqual({ status: 'rejected', reason: 'too_large' });
  });
});

describe('parseCv: DOCX fixtures', () => {
  it('reads paragraphs, table cells and the hyperlink of the Word CV', async () => {
    const name: ParsableCvFixtureName = 'asha-verma.docx';
    const expected = EXPECTATIONS[name];
    const document = await parseCv(readCvFixture(name));
    expect(document.kind).toBe('docx');
    expect(document.pageCount).toBe(1);
    expectFacts(document, expected);
    expectRolesWithDates(document, expected);

    // Paragraphs: one line each; the tab stop between title and dates survives.
    const [role] = expected.roles;
    expect(document.lines[indexOfRole(document, role?.title ?? '')]?.text).toMatch(
      /^[^\t]+\t[A-Z][a-z]{2} \d{4} . \w+/,
    );
    expect(document.lines[0]).toMatchObject({ bold: true, fontSize: 24 });
    const heading = document.lines.find((line) => line.text === 'EXPERIENCE');
    expect(heading).toMatchObject({ bold: true, fontSize: 14 });
    expect(document.lines[indexOfLine(document, expected.email)]).toMatchObject({
      bold: false,
      fontSize: 11,
    });

    // Table: each row of one-line cells is one TAB-joined line, the header row is bold.
    const header = indexOfLine(document, 'Tools and technologies');
    expect(document.lines[header]).toMatchObject({ text: 'Area\tTools and technologies', bold: true });
    const rows = texts(document).slice(header + 1, header + 5);
    expect(rows.every((row) => row.split('\t').length === 2)).toBe(true);
    expect(rows.join(', ').split(/\t|, /)).toEqual(expect.arrayContaining(expected.skillLabels));

    // Hyperlinks: the portfolio address exists only in the relationship part, the text shows the host.
    expect(document.links.map((link) => link.url)).toEqual(expected.links.map((link) => link.url));
    const portfolio = expected.links.find((link) => link.kind === 'portfolio');
    expect(document.links.find((link) => link.url === portfolio?.url)?.text).toBe(
      new URL(portfolio?.url ?? '').host,
    );
    expect(collapse(documentText(document))).not.toContain(portfolio?.url);
  });

  it('reads the second persona', async () => {
    const name: ParsableCvFixtureName = 'rohan-mehta.docx';
    const expected = EXPECTATIONS[name];
    const document = await parseCv(readCvFixture(name));
    expectFacts(document, expected);
    expectRolesWithDates(document, expected);
    expect(document.links.map((link) => link.url)).toEqual(expected.links.map((link) => link.url));
  });
});

describe('parseCv: hand-written Word files', () => {
  const lineBreaks = (count: number): string =>
    `<w:p>${'<w:r><w:t>ab</w:t><w:br/></w:r>'.repeat(count)}</w:p>`;

  it('reads paragraphs, line breaks and table rows', async () => {
    const document = await parseCv(
      makeRawDocx({
        body:
          paragraph('Asha Verma', { bold: true }) +
          '<w:p><w:r><w:t>first</w:t><w:br/><w:t>second</w:t><w:cr/><w:t>third</w:t></w:r></w:p>' +
          table([['Skills', 'Cisco, Fortinet']]),
      }),
    );
    expect(document.lines.map((line) => line.text)).toEqual([
      'Asha Verma',
      'first',
      'second',
      'third',
      'Skills\tCisco, Fortinet',
    ]);
    expect(document.lines[0]?.bold).toBe(true);
  });

  it('refuses a small file that is one paragraph of a hundred thousand line breaks', async () => {
    const docx = makeRawDocx({ body: paragraph('Asha Verma') + lineBreaks(100_000) });
    const failure = await failureOf(docx);
    expect(failure).toMatchObject({ code: 'too_large', detail: { limit: 'text' } });
    expect(toOutcome(failure)).toEqual({ status: 'limits_exceeded', limit: 'text' });
  });

  it('counts a line break as a block and stops at the line limit', async () => {
    const docx = makeRawDocx({ body: lineBreaks(300) });
    const blocks = { ...DEFAULT_LIMITS, docx: { ...DEFAULT_LIMITS.docx, maxBlocks: 200 } };
    const lines = { ...DEFAULT_LIMITS, docx: { ...DEFAULT_LIMITS.docx, maxLines: 299 } };
    expect((await failureOf(docx, blocks)).message).toContain('blocks');
    expect((await failureOf(docx, lines)).message).toContain('lines');
    expect((await parseCv(docx)).lines).toHaveLength(300);
  });

  it('reports a file that holds pictures and no text as scanned', async () => {
    const picture = new Uint8Array(2_000).fill(7);
    const docx = makeRawDocx({ body: '<w:p><w:r><w:drawing/></w:r></w:p>', media: [picture, picture] });
    const failure = await failureOf(docx);
    expect(failure).toMatchObject({ code: 'no_text', detail: { scanned: true, images: 2 } });
    expect(toOutcome(failure)).toEqual({ status: 'scanned', pageCount: 1 });
  });

  it('reports a file without text and without pictures as unreadable', async () => {
    expect(await outcomeOf(makeRawDocx({ body: '<w:p/>' }))).toEqual({
      status: 'unreadable',
      reason: 'no_text',
    });
  });
});

describe('parseCv: hostile Office files', () => {
  it('refuses a zip bomb from its declared size', async () => {
    const failure = await failureOf(await makeZipBombDocx());
    expect(failure.code).toBe('too_large');
    expect(toOutcome(failure)).toEqual({ status: 'limits_exceeded', limit: 'archive' });
  });

  it('stops a zip bomb that lies about its size as soon as the lie shows', async () => {
    const bomb = await makeZipBombDocx({ lieAboutSize: true });
    const before = process.memoryUsage().arrayBuffers;
    expect(await outcomeOf(bomb)).toEqual({ status: 'unreadable', reason: 'corrupt' });
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(32 * 1024 * 1024);
  });

  it('refuses macro-enabled documents', async () => {
    for (const disguised of [false, true]) {
      expect(await outcomeOf(makeMacroDocx({ disguised }))).toEqual({
        status: 'rejected',
        reason: 'macro_enabled',
      });
    }
  });

  it('reports a password-protected Office file as encrypted', async () => {
    expect(await outcomeOf(makeOleEncryptedFile())).toEqual({ status: 'encrypted' });
  });

  it('refuses a DOCTYPE, so no entity is ever expanded', async () => {
    const failure = await failureOf(makeDocxWithDoctype());
    expect(failure).toMatchObject({ code: 'corrupt', detail: { doctype: true } });
    expect(toOutcome(failure)).toEqual({ status: 'rejected', reason: 'suspicious_content' });
  });

  it.each(['attachedTemplate', 'image'] as const)(
    'reads a document with an external %s relationship as text and never lists the target as a link',
    async (kind) => {
      const document = await parseCv(makeDocxWithExternalRelationship(kind));
      expectFacts(document, EXPECTATIONS['asha-verma.docx']);
      expect(JSON.stringify(document)).not.toContain(new URL(EXTERNAL_RELATIONSHIP_TARGETS[kind]).host);
    },
  );
});
