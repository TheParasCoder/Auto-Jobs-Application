// CV bytes to positioned text, safely. Structured fact extraction (./extract) builds on this layer.
export type { OcrAdapter, OcrResult, ScannerAdapter, ScannerVerdict } from './adapters';
export { PARSE_FAILURE_CODES, ParseFailure } from './errors';
export type { ExceededLimit, FailureDetail, ParseFailureCode } from './errors';
export { DEFAULT_ISOLATION, defaultChildEntry, parseCvIsolated, runIsolated } from './host';
export type { IsolatedRun, IsolationOptions } from './host';
export { DEFAULT_DOCX_LIMITS, DEFAULT_LIMITS, DEFAULT_PDF_LIMITS } from './limits';
export type { CvLimits, DocxLimits, PdfLimits } from './limits';
export { outcomeDisposition, toOutcome } from './outcome';
export { parseCv } from './parse';
export { SCAN_FLAGS, structuralScan } from './scan';
export type { ScanFlag, ScanRejectDetail, ScanResult } from './scan';
export { isEncryptedOfficeFile, SNIFFED_FILE_TYPES, sniffFileType } from './sniff';
export type { SniffedFileType } from './sniff';
export { documentText } from './text';
export type {
  ExtractedDocument,
  ExtractedLink,
  OutcomeDisposition,
  ParseOutcome,
  TextLine,
  UnreadableReason,
} from './types';

// Deterministic fact extraction: positioned text to a ProfileData proposal.
export {
  CONFIDENCE,
  EXTRACTION_WARNINGS,
  extractProfile,
  HEADING_VOCABULARY,
  SECTION_KINDS,
} from './extract/index';
export type {
  ConfidenceLevel,
  ExtractionWarning,
  ExtractProfileOptions,
  ExtractProfileResult,
  SectionKind,
} from './extract/index';
