// Characters that take no space but survive copy/paste from PDFs and web pages.
const INVISIBLE = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;

/** Collapses every run of whitespace (including NBSP and line breaks) to one space and trims. */
export function normalizeWhitespace(text: string): string {
  return text.replace(INVISIBLE, '').replace(/\s+/gu, ' ').trim();
}

/**
 * Cuts `text` to at most `maxLength` UTF-16 units, ellipsis included. Never splits a surrogate pair.
 */
export function truncate(text: string, maxLength: number, ellipsis = '…'): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (ellipsis.length >= maxLength) return ellipsis.slice(0, maxLength);
  let cut = text.slice(0, maxLength - ellipsis.length);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut.trimEnd() + ellipsis;
}

/** Splits on any line break and returns the non-empty lines with their whitespace normalised. */
export function toPlainLines(text: string): string[] {
  const lines: string[] = [];
  for (const line of text.split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/)) {
    const clean = normalizeWhitespace(line);
    if (clean !== '') lines.push(clean);
  }
  return lines;
}

/**
 * The line around a match, whitespace-normalised, cut to roughly `radius` characters on each side.
 * Used as human-readable evidence for a detected fact.
 */
export function snippetAround(text: string, index: number, length: number, radius = 70): string {
  const lineStart = text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
  const nextBreak = text.indexOf('\n', index + length);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const from = Math.max(lineStart, index - radius);
  const to = Math.min(lineEnd, index + length + radius);
  const body = normalizeWhitespace(text.slice(from, to));
  return (from > lineStart ? '…' : '') + body + (to < lineEnd ? '…' : '');
}
