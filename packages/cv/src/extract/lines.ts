import type { Evidence } from '@jaa/contracts';
import { MAX_EVIDENCE_PER_FIELD, MAX_EVIDENCE_TEXT } from '@jaa/contracts';

import type { TextLine } from '../types';

/**
 * A view of one source line. `text` is always `src.text.slice(offset, offset + text.length)`, so a
 * value read from a view can be traced back to the verbatim line it came from.
 */
export interface Ln {
  text: string;
  src: TextLine;
  offset: number;
}

export function lnOf(src: TextLine): Ln {
  return { text: src.text, src, offset: 0 };
}

const SPACE = /\s/u;

/** A narrower view of the same source line, without surrounding white space. */
export function sub(ln: Ln, start: number, end: number = ln.text.length): Ln {
  let from = Math.max(0, Math.min(start, ln.text.length));
  let to = Math.max(from, Math.min(end, ln.text.length));
  while (from < to && SPACE.test(ln.text.charAt(from))) from += 1;
  while (to > from && SPACE.test(ln.text.charAt(to - 1))) to -= 1;
  return { text: ln.text.slice(from, to), src: ln.src, offset: ln.offset + from };
}

/** Drops the characters matched at the start and at the end of a view. */
export function trimLn(ln: Ln, leading: RegExp, trailing: RegExp): Ln {
  const head = leading.exec(ln.text);
  const from = head?.index === 0 ? head[0].length : 0;
  const rest = ln.text.slice(from);
  const tail = trailing.exec(rest);
  const to =
    tail !== null && tail.index + tail[0].length === rest.length ? from + tail.index : ln.text.length;
  return sub(ln, from, to);
}

/** The parts of a view between the matches of a (global) separator pattern; empty parts are dropped. */
export function splitLn(ln: Ln, separator: RegExp): Ln[] {
  const parts: Ln[] = [];
  let from = 0;
  for (const match of ln.text.matchAll(separator)) {
    if (match[0].length === 0) continue;
    const part = sub(ln, from, match.index);
    if (part.text !== '') parts.push(part);
    from = match.index + match[0].length;
  }
  const last = sub(ln, from);
  if (last.text !== '') parts.push(last);
  return parts;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * The evidence for a value found in a view: the verbatim source line, or a window of it around the
 * value when the line is longer than an evidence snippet may be.
 */
export function evidenceAt(
  ln: Ln,
  cvAssetId: string | null,
  index = 0,
  length: number = ln.text.length,
): Evidence {
  const source = ln.src.text;
  let start = 0;
  let end = source.length;
  if (source.length > MAX_EVIDENCE_TEXT) {
    const at = ln.offset + index;
    const lead = Math.floor((MAX_EVIDENCE_TEXT - Math.min(Math.max(length, 0), MAX_EVIDENCE_TEXT)) / 2);
    start = Math.max(0, Math.min(at - lead, source.length - MAX_EVIDENCE_TEXT));
    end = start + MAX_EVIDENCE_TEXT;
    if (isLowSurrogate(source.charCodeAt(start))) start += 1;
    if (isHighSurrogate(source.charCodeAt(end - 1))) end -= 1;
  }
  return {
    text: source.slice(start, end),
    page: Number.isInteger(ln.src.page) && ln.src.page >= 1 ? ln.src.page : null,
    line: Number.isInteger(ln.src.lineNo) && ln.src.lineNo >= 1 ? ln.src.lineNo : null,
    cvAssetId,
  };
}

/** Appends evidence without repeating a line and without exceeding the per-field cap. */
export function addEvidence(
  target: Evidence[],
  extra: readonly Evidence[],
  cap = MAX_EVIDENCE_PER_FIELD,
): Evidence[] {
  const limit = Math.min(cap, MAX_EVIDENCE_PER_FIELD);
  for (const item of extra) {
    if (target.length >= limit) break;
    if (target.some((have) => have.line === item.line && have.page === item.page && have.text === item.text))
      continue;
    target.push(item);
  }
  return target;
}

/** One evidence entry per distinct source line of the given views. */
export function evidenceOfLines(lines: readonly Ln[], cvAssetId: string | null, cap = 3): Evidence[] {
  const out: Evidence[] = [];
  const seen = new Set<TextLine>();
  for (const ln of lines) {
    if (seen.has(ln.src)) continue;
    seen.add(ln.src);
    addEvidence(out, [evidenceAt(ln, cvAssetId)], cap);
  }
  return out;
}

/** Several views joined into one searchable text that remembers where each view starts. */
export interface Block {
  text: string;
  starts: number[];
  lines: Ln[];
}

export function joinBlock(lines: readonly Ln[], separator = ' '): Block {
  const starts: number[] = [];
  let text = '';
  lines.forEach((ln, i) => {
    if (i > 0) text += separator;
    starts.push(text.length);
    text += ln.text;
  });
  return { text, starts, lines: [...lines] };
}

/** The view that holds position `index` of a block, and the position inside that view. */
export function locateInBlock(block: Block, index: number): { ln: Ln; index: number } | null {
  for (let i = block.lines.length - 1; i >= 0; i -= 1) {
    const start = block.starts[i];
    const ln = block.lines[i];
    if (start === undefined || ln === undefined) continue;
    if (index >= start) return { ln, index: Math.min(index - start, ln.text.length) };
  }
  return null;
}

const BULLET = /^\s*(?:[-–—•●▪■◦○*·‣➢►✓»]|\(?\d{1,2}[.)])\s+/u;

/** Removes a list marker ("- ", "• ", "1. ") from the start of a view. */
export function stripBullet(ln: Ln): { ln: Ln; bullet: boolean } {
  const match = BULLET.exec(ln.text);
  if (match === null) return { ln: sub(ln, 0), bullet: false };
  return { ln: sub(ln, match[0].length), bullet: true };
}

export function collapse(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

export function wordCount(text: string): number {
  const trimmed = collapse(text);
  return trimmed === '' ? 0 : trimmed.split(' ').length;
}

const LETTER = /\p{L}/u;
const LOWER = /\p{Ll}/u;

export function hasLetter(text: string): boolean {
  return LETTER.test(text);
}

/** True for "EXPERIENCE" and "WORK HISTORY": at least two letters and none in lower case. */
export function isAllCaps(text: string): boolean {
  const letters = text.match(/\p{L}/gu);
  return letters !== null && letters.length >= 2 && !LOWER.test(text);
}

export function truncateTo(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max;
  if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  return text.slice(0, end).trimEnd();
}

/** Hands out ids that are unique within one profile. */
export function createIdAllocator(): (prefix: string, key: string) => string {
  const used = new Set<string>();
  return (prefix, key) => {
    const base = `${prefix}:${key === '' ? 'item' : key}`.slice(0, 110);
    let id = base;
    let n = 2;
    while (used.has(id)) {
      id = `${base}-${String(n)}`;
      n += 1;
    }
    used.add(id);
    return id;
  };
}
