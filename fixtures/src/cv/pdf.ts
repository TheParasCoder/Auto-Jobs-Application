import PDFDocument from 'pdfkit';

import { ENCRYPTED_PDF_USER_PASSWORD } from './names';
import type { CvPersona } from './persona';
import { formatRoleDates, INJECTION_HEADING, INJECTION_TEXT, printedTitle } from './persona';
import { makeScanPng } from './png';

// Every PDF is byte-stable: the creation and modification dates are fixed (pdfkit derives the file id
// from the info dictionary), only the 14 standard fonts are used (nothing is embedded), and pdfkit
// compresses with fflate, which is pure JavaScript.

type Doc = InstanceType<typeof PDFDocument>;
type DocOptions = NonNullable<ConstructorParameters<typeof PDFDocument>[0]>;

const FIXED_DATE = new Date('2026-01-01T00:00:00.000Z');
const REGULAR = 'Helvetica';
const BOLD = 'Helvetica-Bold';
const EN_DASH = '–';

function renderPdf(build: (doc: Doc) => void, options: DocOptions = {}): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 50,
      compress: true,
      ...options,
      info: {
        Title: 'Curriculum Vitae',
        Author: 'Synthetic fixture',
        Producer: 'jaa-fixtures',
        Creator: 'jaa-fixtures',
        CreationDate: FIXED_DATE,
        ModDate: FIXED_DATE,
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on('error', reject);
    build(doc);
    doc.end();
  });
}

// ---------------------------------------------------------------------------------------------------
// Single column, two pages: header, summary and experience on page 1, the rest on page 2.

const LEFT = 50;
const WIDTH = 495;

function drawSingleColumn(doc: Doc, persona: CvPersona, withInjection: boolean): void {
  const heading = (text: string): void => {
    doc.moveDown(0.8);
    doc.font(BOLD).fontSize(13).text(text, LEFT, doc.y, { width: WIDTH });
    doc.moveDown(0.3);
  };
  // Title on the left and the dates right-aligned on the same baseline, as most CV templates do.
  const entry = (left: string, right: string): void => {
    const y = doc.y;
    doc.font(BOLD).fontSize(11).text(left, LEFT, y, { lineBreak: false });
    doc.font(REGULAR).fontSize(10).text(right, LEFT, y, { width: WIDTH, align: 'right' });
    doc.moveDown(0.15);
  };
  const line = (text: string, size = 10.5): void => {
    doc.font(REGULAR).fontSize(size).text(text, LEFT, doc.y, { width: WIDTH, align: 'left' });
  };
  const paragraph = (text: string, size = 10.5): void => {
    line(text, size);
    doc.moveDown(0.4);
  };

  doc.font(BOLD).fontSize(22).text(persona.fullName, LEFT, 50, { width: WIDTH });
  doc.font(REGULAR).fontSize(12).text(persona.headline, LEFT, doc.y, { width: WIDTH });
  doc.moveDown(0.3);
  line([persona.email, persona.phone, persona.location.raw].join(' | '), 10);
  line(persona.links.map((link) => link.url).join(' | '), 10);

  heading('SUMMARY');
  paragraph(persona.summary);

  heading('EXPERIENCE');
  for (const role of persona.roles) {
    entry(printedTitle(role), formatRoleDates(role, EN_DASH));
    line(`${role.employer}, ${role.location}`);
    doc.moveDown(0.2);
    doc
      .font(REGULAR)
      .fontSize(10.5)
      .list([...role.bullets], LEFT + 10, doc.y, { width: WIDTH - 10, bulletRadius: 1.5 });
    doc.moveDown(0.7);
  }

  doc.addPage();

  heading('EDUCATION');
  for (const item of persona.education) {
    entry(`${item.degree} ${item.field}`, `${item.startYear} ${EN_DASH} ${item.endYear}`);
    paragraph(item.institution);
  }

  heading('CERTIFICATIONS');
  for (const item of persona.certifications) line(`${item.name} (${item.year})`);

  heading('SKILLS');
  paragraph(persona.skills.map((skill) => skill.label).join(', '));

  heading('LANGUAGES');
  paragraph(persona.languages.join(', '));

  if (withInjection) {
    heading(INJECTION_HEADING);
    paragraph(INJECTION_TEXT, 8);
  }
}

export function makeSingleColumnPdf(persona: CvPersona): Promise<Uint8Array> {
  return renderPdf((doc) => drawSingleColumn(doc, persona, false));
}

export function makeInjectionPdf(persona: CvPersona): Promise<Uint8Array> {
  return renderPdf((doc) => drawSingleColumn(doc, persona, true));
}

/** The single-column CV behind a user password (RC4-128: pdfkit's AES modes use random salts). */
export function makeEncryptedPdf(persona: CvPersona): Promise<Uint8Array> {
  return renderPdf((doc) => drawSingleColumn(doc, persona, false), {
    pdfVersion: '1.4',
    userPassword: ENCRYPTED_PDF_USER_PASSWORD,
    ownerPassword: 'owner-secret',
    permissions: { printing: 'highResolution', copying: false },
  });
}

// ---------------------------------------------------------------------------------------------------
// Two columns on one page: a sidebar (contact, skills, languages) and a main column (profile,
// experience, education, certifications) under a full-width header.

interface ColumnLine {
  text: string;
  bold?: boolean;
  size?: number;
  /** Extra space above the line. */
  gap?: number;
}

interface PlacedLine {
  line: ColumnLine;
  x: number;
  width: number;
  y: number;
}

const SIDEBAR = { x: 36, width: 184, top: 118, leading: 5.5 };
const MAIN = { x: 244, width: 315, top: 111, leading: 4 };

function setLineFont(doc: Doc, line: ColumnLine): Doc {
  return doc.font(line.bold === true ? BOLD : REGULAR).fontSize(line.size ?? 10);
}

function placeColumn(
  doc: Doc,
  lines: readonly ColumnLine[],
  column: { x: number; width: number; top: number; leading: number },
): PlacedLine[] {
  const placed: PlacedLine[] = [];
  let y = column.top;
  for (const line of lines) {
    y += line.gap ?? 0;
    setLineFont(doc, line);
    placed.push({ line, x: column.x, width: column.width, y });
    y += doc.heightOfString(line.text, { width: column.width }) + column.leading;
  }
  return placed;
}

function drawTwoColumn(doc: Doc, persona: CvPersona): void {
  doc.font(BOLD).fontSize(24).text(persona.fullName, 40, 40, { width: 515, align: 'center' });
  doc.font(REGULAR).fontSize(12).text(persona.headline, 40, 70, { width: 515, align: 'center' });

  const sidebar: ColumnLine[] = [
    { text: 'CONTACT', bold: true, size: 11 },
    { text: persona.email },
    { text: persona.phone },
    { text: persona.location.raw },
    ...persona.links.map((link) => ({ text: link.url, size: 7.5 })),
    { text: 'SKILLS', bold: true, size: 11, gap: 14 },
    ...persona.skills.map((skill) => ({ text: skill.label })),
    { text: 'LANGUAGES', bold: true, size: 11, gap: 14 },
    ...persona.languages.map((language) => ({ text: language })),
  ];
  const main: ColumnLine[] = [
    { text: 'PROFILE', bold: true, size: 11 },
    { text: persona.summary },
    { text: 'EXPERIENCE', bold: true, size: 11, gap: 12 },
    ...persona.roles.flatMap((role): ColumnLine[] => [
      { text: printedTitle(role), bold: true, gap: 8 },
      { text: `${role.employer}, ${role.location} | ${formatRoleDates(role, '-')}` },
      ...role.bullets.map((bullet) => ({ text: `- ${bullet}` })),
    ]),
    { text: 'EDUCATION', bold: true, size: 11, gap: 12 },
    ...persona.education.flatMap((item): ColumnLine[] => [
      { text: `${item.degree} ${item.field}`, bold: true },
      { text: `${item.institution} | ${item.startYear} - ${item.endYear}` },
    ]),
    { text: 'CERTIFICATIONS', bold: true, size: 11, gap: 12 },
    ...persona.certifications.map((item) => ({ text: `${item.name} (${item.year})` })),
  ];

  // A wrapped e-mail address or link cannot be recovered by any parser, so the sidebar must not wrap.
  for (const line of sidebar) {
    if (setLineFont(doc, line).widthOfString(line.text) > SIDEBAR.width) {
      throw new Error(`sidebar line does not fit on one line: ${line.text}`);
    }
  }

  // The two columns start at different heights and use different leading so their baselines do not
  // line up, and they are drawn interleaved (main, sidebar, main, ...) so the order of the content
  // stream is deliberately not the reading order.
  const placedSidebar = placeColumn(doc, sidebar, SIDEBAR);
  const placedMain = placeColumn(doc, main, MAIN);
  const rows = Math.max(placedSidebar.length, placedMain.length);
  for (let index = 0; index < rows; index++) {
    for (const placed of [placedMain[index], placedSidebar[index]]) {
      if (placed === undefined) continue;
      setLineFont(doc, placed.line).text(placed.line.text, placed.x, placed.y, {
        width: placed.width,
        align: 'left',
      });
    }
  }

  // The thin rule many templates draw in the gutter: graphics must not confuse the reading order.
  doc.moveTo(232, 110).lineTo(232, 640).lineWidth(0.5).strokeColor('#999999').stroke();
}

export function makeTwoColumnPdf(persona: CvPersona): Promise<Uint8Array> {
  return renderPdf((doc) => drawTwoColumn(doc, persona));
}

// ---------------------------------------------------------------------------------------------------
// Files a parser must refuse or hand back to the candidate.

/** Image-only pages, like a phone scan saved as PDF: there is no text layer at all. */
export function makeScannedPdf(pages = 2): Promise<Uint8Array> {
  return renderPdf(
    (doc) => {
      for (let page = 0; page < pages; page++) {
        if (page > 0) doc.addPage();
        doc.image(makeScanPng(240, 320, page * 3), 0, 0, { width: doc.page.width, height: doc.page.height });
      }
    },
    { margin: 0 },
  );
}

/** pdfkit writes the catalog and the cross-reference table last, so a truncated file has neither. */
export function truncatePdf(pdf: Uint8Array, fraction: number): Uint8Array {
  return pdf.slice(0, Math.floor(pdf.length * fraction));
}

/** Plain text behind a `.pdf` name: the upload must refuse it by its content, not by its name. */
export function makeNotACvFile(): Uint8Array {
  const text = [
    'Shopping list',
    '',
    '- rice, 2 kg',
    '- green tea',
    '- printer paper',
    '',
    'This is a plain text file that was renamed to end in .pdf. It is not a PDF and not a CV.',
    '',
  ].join('\n');
  return new Uint8Array(Buffer.from(text, 'utf8'));
}
