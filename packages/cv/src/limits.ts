// Limits and their defaults. No imports: the host loads this file without pulling in pdf.js, yauzl or saxes.

/**
 * Lines of text a document may have. A 30-page CV has fewer than 2,500; the bound exists because
 * the lines are handed to fact extraction, which runs in the worker process itself.
 */
export const DEFAULT_MAX_LINES = 5_000;
/** Below this many non-whitespace characters a page that came with images counts as an image of a page. */
export const DEFAULT_MIN_PAGE_TEXT_CHARS = 100;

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
  /** Lines of text over the whole document; more is refused as limits_exceeded / text (default 5,000). */
  maxLines?: number;
  /**
   * A file with images is a scan when every page has fewer non-whitespace characters than this, or
   * when the whole document has fewer than twice this and at least one image per page (default 100).
   * The stamp a scanner app prints on each page ("Scanned with ...") is not a text layer.
   */
  minPageTextChars?: number;
}

export const DEFAULT_PDF_LIMITS: PdfLimits = {
  maxPages: 30,
  maxItems: 60_000,
  maxChars: 400_000,
  deadlineMs: 8_000,
  minTextChars: 40,
  maxObjects: 200_000,
  maxLinks: 200,
  maxLines: DEFAULT_MAX_LINES,
  minPageTextChars: DEFAULT_MIN_PAGE_TEXT_CHARS,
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
  /** Paragraphs + tables + table cells + line breaks inside paragraphs. */
  maxBlocks: number;
  /** XML element nesting depth. */
  maxDepth: number;
  /** Header and footer parts to read. */
  maxHeaderFooterParts: number;
  /** Hyperlinks kept per document. */
  maxLinks: number;
  deadlineMs: number;
  /** Lines of text over body, headers and footers; more is refused as limits_exceeded / text (default 5,000). */
  maxLines?: number;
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
  maxLines: DEFAULT_MAX_LINES,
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
