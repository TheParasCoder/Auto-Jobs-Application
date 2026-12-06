// Optional external helpers. Interfaces only: nothing in this repository implements them and the
// pipeline works without them. They are wired by configuration and are off by default.
import type { SniffedFileType } from './sniff';
import type { TextLine } from './types';

export type ScannerVerdict = { clean: true } | { clean: false; signature: string };

/**
 * An external malware scanner (for example clamd over a local socket). It runs in addition to
 * `structuralScan`, never instead of it. An adapter must not send the file to a third party.
 */
export interface ScannerAdapter {
  readonly name: string;
  scan(bytes: Uint8Array, file: { type: SniffedFileType }): Promise<ScannerVerdict>;
}

export interface OcrResult {
  pageCount: number;
  lines: TextLine[];
}

/**
 * Text recognition for scanned PDFs (parse outcome `scanned`). Without an adapter such a file goes
 * back to the candidate as `needs_manual / scanned_no_text`.
 */
export interface OcrAdapter {
  readonly name: string;
  recognize(bytes: Uint8Array, options: { maxPages: number; timeoutMs: number }): Promise<OcrResult>;
}
