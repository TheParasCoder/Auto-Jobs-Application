// Stable failure codes shared by the parser child and its host.

export const PARSE_FAILURE_CODES = [
  /** Magic bytes are neither PDF nor a ZIP-based DOCX. */
  'unsupported_type',
  /** OLE compound file that is not an encrypted OOXML package (.doc, .xls, .msg ...). */
  'legacy_ole_document',
  /** PDF needs a password, or OOXML wrapped in an encrypted OLE container. */
  'password_protected',
  /** vbaProject.bin or a macroEnabled content type. */
  'macro_enabled',
  /** Truncated / malformed PDF, ZIP or XML. */
  'corrupt',
  /** Valid ZIP but no WordprocessingML main part (xlsx, pptx, jar, epub ...). */
  'not_a_docx',
  'too_many_pages',
  /** A size / count / ratio / memory limit was hit (zip bomb, text bomb, oversized file). */
  'too_large',
  'timeout',
  /** Nothing extractable (image-only "scanned" PDF or an empty document). */
  'no_text',
  'internal',
] as const;
export type ParseFailureCode = (typeof PARSE_FAILURE_CODES)[number];

/** Which limit a `too_large` failure hit (in `detail.limit`). */
export type ExceededLimit = 'file_size' | 'pages' | 'text' | 'archive' | 'memory' | 'output';

/** Values are codes, counts and flags only: never file content, entry names or text. */
export type FailureDetail = Record<string, string | number | boolean | null>;

export class ParseFailure extends Error {
  override name = 'ParseFailure';
  readonly code: ParseFailureCode;
  readonly detail: FailureDetail;
  // No parameter properties: the file stays "erasable" so plain `node child.ts` can run it.
  constructor(code: ParseFailureCode, message: string, detail: FailureDetail = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

/**
 * The parser itself is broken: a dependency is missing or cannot be read. Deliberately NOT a
 * ParseFailure: it says nothing about the file, so it must never be reported as one. The child
 * turns it into a start-up failure and the host into a ParserUnavailableError.
 */
export class ParserSetupError extends Error {
  override name = 'ParserSetupError';
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
  }
}

export const tooLarge = (limit: ExceededLimit, message: string, detail: FailureDetail = {}): ParseFailure =>
  new ParseFailure('too_large', message, { ...detail, limit });

export const corrupt = (message: string, detail: FailureDetail = {}): ParseFailure =>
  new ParseFailure('corrupt', message, detail);

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
