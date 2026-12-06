// Public shapes of the CV text layer. Types only: nothing here exists at run time.
import type { CvManualReason, CvRejectReason } from '@jaa/contracts';

import type { ExceededLimit } from './errors.ts';

/**
 * One line of text in reading order.
 *
 * PDF: `x` is the left edge and `y` the baseline in points, origin at the top-left corner of the page
 * and y growing downward; `fontSize` is in points. A gap wider than two font sizes inside a line is a
 * TAB ("title<TAB>dates"). `bold` is an emphasis signal, not a font fact: pdf.js does not expose font
 * names for text, so it is true when every run of the line is set in a font other than the one that
 * carries most of the document's text (bold and italic faces both qualify).
 *
 * DOCX: there is no geometry. `page` is always 1, `x` is the table column of the first cell on the
 * line (0 outside tables), `y` equals `lineNo`, `fontSize` is in points or 0 when the document does
 * not state one, and `bold` is true when every character of the line is bold (run or style).
 */
export interface TextLine {
  text: string;
  /** 1-based. */
  page: number;
  /** 1-based, counted over the whole document in reading order. */
  lineNo: number;
  x: number;
  y: number;
  fontSize: number;
  bold: boolean;
}

/** A hyperlink target that is carried outside the text (PDF link annotation, DOCX relationship or field). */
export interface ExtractedLink {
  /** The text the link is attached to; the URL itself when none was found. */
  text: string;
  /** http:, https: or mailto: only. Stored as data, never fetched. */
  url: string;
}

export interface ExtractedDocument {
  kind: 'pdf' | 'docx';
  /** DOCX has no fixed pagination: always 1. */
  pageCount: number;
  lines: TextLine[];
  links: ExtractedLink[];
  stats: {
    /** Characters of extracted text. */
    chars: number;
    /** PDF: text runs. DOCX: paragraphs, tables and table cells. */
    items: number;
    /** PDF: image XObjects. DOCX: files under word/media. Counted, never decoded. */
    images: number;
  };
}

export type UnreadableReason = 'corrupt' | 'no_text' | 'timeout' | 'crashed';

export type ParseOutcome =
  | { status: 'ok'; document: ExtractedDocument }
  /** Password-protected PDF or Office file. */
  | { status: 'encrypted' }
  /** Pages are images without a text layer. */
  | { status: 'scanned'; pageCount: number }
  | { status: 'unreadable'; reason: UnreadableReason }
  | { status: 'limits_exceeded'; limit: ExceededLimit }
  | { status: 'rejected'; reason: CvRejectReason };

/** What the CV pipeline does with an outcome, in contracts vocabulary. */
export type OutcomeDisposition =
  | { status: 'parsed' }
  | { status: 'needs_manual'; reason: CvManualReason }
  | { status: 'rejected'; reason: CvRejectReason };

export type { ExceededLimit };
