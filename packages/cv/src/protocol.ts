// Wire protocol between the host and the parser child. Free of side effects: both sides import it.
import { PARSE_FAILURE_CODES } from './errors.ts';
import type { FailureDetail, ParseFailureCode } from './errors.ts';
import type { CvLimits } from './limits.ts';
import type { ExtractedDocument, ExtractedLink, TextLine } from './types.ts';

export interface ChildRequest {
  v: 1;
  /** Number of raw bytes that follow the header line. */
  size: number;
  limits: CvLimits;
  /** Kill the process when its resident set exceeds this many bytes (0 = off). */
  maxRssBytes: number;
}

/** `ms` is milliseconds since the child process started. */
export type ChildResponse =
  | { ok: true; ms: number; peakRssBytes: number; result: ExtractedDocument }
  | {
      ok: false;
      ms: number;
      peakRssBytes: number;
      error: { code: ParseFailureCode; message: string; detail: FailureDetail };
    };

/** Written to stderr by the RSS watchdog right before it kills the child. */
export const RSS_MARKER = 'JAA_CHILD_RSS_LIMIT';

/**
 * Written to stderr by the child when it cannot load the parser at all (a missing or unreadable
 * dependency). The child then exits with STARTUP_EXIT_CODE and without a response: this is a broken
 * installation, not a property of the file.
 */
export const STARTUP_MARKER = 'JAA_CHILD_STARTUP_FAILED';
export const STARTUP_EXIT_CODE = 71;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const isFinite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function readLine(value: unknown): TextLine | null {
  if (!isRecord(value)) return null;
  const { text, page, lineNo, x, y, fontSize, bold } = value;
  if (typeof text !== 'string' || typeof bold !== 'boolean') return null;
  if (!isCount(page) || !isCount(lineNo) || !isFinite(x) || !isFinite(y) || !isCount(fontSize)) return null;
  return { text, page, lineNo, x, y, fontSize, bold };
}

function readLink(value: unknown): ExtractedLink | null {
  if (!isRecord(value)) return null;
  const { text, url } = value;
  return typeof text === 'string' && typeof url === 'string' ? { text, url } : null;
}

function readList<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const item of value) {
    const parsed = read(item);
    if (parsed === null) return null;
    items.push(parsed);
  }
  return items;
}

/**
 * The child has just parsed a hostile file, so its answer is rebuilt field by field: nothing but the
 * declared shape crosses into the host.
 */
function readDocument(value: unknown): ExtractedDocument | null {
  if (!isRecord(value) || !isRecord(value.stats)) return null;
  const { kind, pageCount, stats } = value;
  const lines = readList(value.lines, readLine);
  const links = readList(value.links, readLink);
  if ((kind !== 'pdf' && kind !== 'docx') || !isCount(pageCount) || lines === null || links === null)
    return null;
  const { chars, items, images } = stats;
  if (!isCount(chars) || !isCount(items) || !isCount(images)) return null;
  return { kind, pageCount, lines, links, stats: { chars, items, images } };
}

function readDetail(value: unknown): FailureDetail {
  const detail: FailureDetail = {};
  if (!isRecord(value)) return detail;
  for (const [key, entry] of Object.entries(value).slice(0, 20)) {
    if (entry === null || typeof entry === 'number' || typeof entry === 'boolean') detail[key] = entry;
    else if (typeof entry === 'string') detail[key] = entry.slice(0, 200);
  }
  return detail;
}

/**
 * Returns null for anything that is not exactly one well-formed response.
 *
 * `maxLines` is the host's own check of the line limit: the child enforces it too, but the child has
 * just parsed a hostile file, and what it returns is handed to code that runs in the worker process.
 */
export function readChildResponse(text: string, maxLines = Number.POSITIVE_INFINITY): ChildResponse | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isCount(value.ms) || !isCount(value.peakRssBytes)) return null;
  const { ms, peakRssBytes } = value;
  if (value.ok === true) {
    const lines = isRecord(value.result) ? value.result.lines : undefined;
    if (Array.isArray(lines) && lines.length > maxLines) {
      return {
        ok: false,
        ms,
        peakRssBytes,
        error: {
          code: 'too_large',
          message: `Parser returned more than ${maxLines} lines of text`,
          detail: { limit: 'text', lines: lines.length },
        },
      };
    }
    const result = readDocument(value.result);
    return result === null ? null : { ok: true, ms, peakRssBytes, result };
  }
  if (value.ok !== false || !isRecord(value.error)) return null;
  const code = PARSE_FAILURE_CODES.find((known) => known === (value.error as Record<string, unknown>).code);
  const message = value.error.message;
  if (code === undefined || typeof message !== 'string') return null;
  return {
    ok: false,
    ms,
    peakRssBytes,
    error: { code, message: message.slice(0, 300), detail: readDetail(value.error.detail) },
  };
}
