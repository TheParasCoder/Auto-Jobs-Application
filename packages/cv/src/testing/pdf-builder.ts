// Hand-written PDFs for tests: exact control over the objects, with a correct cross-reference table.

export interface RawPdfOptions {
  /** Lines of text per page (Helvetica 12 pt, 72 pt from the left, starting 720 pt from the bottom). */
  pages: readonly (readonly string[])[];
  /** Extra entries for the catalog dictionary, e.g. `/OpenAction 9 0 R`. */
  catalogExtra?: string;
  /** Extra entries for the first page dictionary, e.g. `/Annots [9 0 R]`. */
  firstPageExtra?: string;
  /** Additional object bodies; `nextObject()` tells which number the first one gets. */
  extraObjects?: readonly string[];
}

const escapeText = (text: string): string => text.replace(/([\\()])/g, '\\$1');

/** Object number of the first entry of `extraObjects` for a document with `pageCount` pages. */
export const firstExtraObject = (pageCount: number): number => 4 + pageCount * 2;

export function makeRawPdf(options: RawPdfOptions): Uint8Array {
  const pageCount = options.pages.length;
  // 1 catalog, 2 pages, 3 font, then (page, content) pairs, then the extras.
  const pageObject = (index: number): number => 4 + index * 2;
  const bodies: string[] = [
    `<< /Type /Catalog /Pages 2 0 R ${options.catalogExtra ?? ''} >>`,
    `<< /Type /Pages /Kids [${options.pages.map((_, index) => `${pageObject(index)} 0 R`).join(' ')}] /Count ${pageCount} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  options.pages.forEach((lines, index) => {
    const content =
      'BT /F1 12 Tf 72 720 Td 16 TL ' + lines.map((line) => `(${escapeText(line)}) Tj T*`).join(' ') + ' ET';
    bodies.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${pageObject(index) + 1} 0 R ` +
        `/Resources << /Font << /F1 3 0 R >> >> ${index === 0 ? (options.firstPageExtra ?? '') : ''} >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    );
  });
  bodies.push(...(options.extraObjects ?? []));

  let file = '%PDF-1.4\n';
  const offsets: number[] = [];
  bodies.forEach((body, index) => {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = file.length;
  file +=
    `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, 'latin1'));
}

export interface PositionedRun {
  text: string;
  /** Left edge in points from the left of an A4 page. */
  x: number;
  /** Baseline in points from the TOP of the page (the parser's coordinate system). */
  y: number;
  /** Font size in points (default 10). */
  size?: number;
  bold?: boolean;
}

/** One A4 page of Helvetica runs at exact positions: full control over columns and baselines. */
export function makePositionedPdf(runs: readonly PositionedRun[]): Uint8Array {
  const content = runs
    .map(
      (run) =>
        `BT /${run.bold === true ? 'F2' : 'F1'} ${run.size ?? 10} Tf 1 0 0 1 ${run.x} ${842 - run.y} Tm (${escapeText(run.text)}) Tj ET`,
    )
    .join('\n');
  const bodies = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 6 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let file = '%PDF-1.4\n';
  const offsets: number[] = [];
  bodies.forEach((body, index) => {
    offsets.push(file.length);
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = file.length;
  file +=
    `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n` +
    offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('') +
    `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(file, 'latin1'));
}
