// Limits and their defaults. No imports: the host loads this file without pulling in pdf.js, yauzl or saxes.

export interface PdfLimits {
  /** Documents with more pages are refused (too_many_pages) before any page is loaded. */
  maxPages: number;
  /** Text items over the whole document; checked while the text stream is being read. */
  maxItems: number;
  /** Characters over the whole document. */
  maxChars: number;
  /** Cooperative deadline in ms, checked between text chunks and pages (the host also has a kill timer). */
  deadlineMs: number;
  /** Fewer non-whitespace characters than this over the whole document means "no text". */
  minTextChars: number;
  /** Indirect objects visible to the structural scan; more is refused without parsing. */
  maxObjects: number;
  /** Link annotations kept per document. */
  maxLinks: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = {
  maxPages: 30,
  maxItems: 60_000,
  maxChars: 400_000,
  deadlineMs: 8_000,
  minTextChars: 40,
  maxObjects: 200_000,
  maxLinks: 200,
};

export interface DocxLimits {
  /** Entries in the ZIP central directory. */
  maxEntries: number;
  /** Uncompressed bytes of one entry (declared), and of one XML part while it is inflated. */
  maxPartBytes: number;
  /** Uncompressed bytes over all parts that are read. */
  maxTotalBytes: number;
  /** Declared uncompressed bytes over every entry of the archive (structural scan). */
  maxArchiveBytes: number;
  /** Uncompressed / compressed, checked once a part is larger than ratioFloorBytes. */
  maxRatio: number;
  ratioFloorBytes: number;
  /** Extracted characters over body, headers and footers. */
  maxChars: number;
  /** Paragraphs + tables + table cells. */
  maxBlocks: number;
  /** XML element nesting depth. */
  maxDepth: number;
  /** Header and footer parts to read. */
  maxHeaderFooterParts: number;
  /** Hyperlinks kept per document. */
  maxLinks: number;
  deadlineMs: number;
}

export const DEFAULT_DOCX_LIMITS: DocxLimits = {
  maxEntries: 2_000,
  maxPartBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  maxArchiveBytes: 64 * 1024 * 1024,
  maxRatio: 100,
  ratioFloorBytes: 1024 * 1024,
  maxChars: 400_000,
  maxBlocks: 20_000,
  maxDepth: 256,
  maxHeaderFooterParts: 6,
  maxLinks: 200,
  deadlineMs: 8_000,
};

export interface CvLimits {
  /** Bytes of the uploaded file. */
  maxFileBytes: number;
  pdf: PdfLimits;
  docx: DocxLimits;
}

export const DEFAULT_LIMITS: CvLimits = {
  maxFileBytes: 10 * 1024 * 1024,
  pdf: DEFAULT_PDF_LIMITS,
  docx: DEFAULT_DOCX_LIMITS,
};
