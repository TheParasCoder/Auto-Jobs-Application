import { normalizeWhitespace } from './whitespace';

/** Lower-case, accent-free form for comparisons ("Zürich" -> "zurich"). Not for display. */
export function foldText(text: string): string {
  return normalizeWhitespace(text.normalize('NFKD').replace(/\p{M}+/gu, '')).toLowerCase();
}

/**
 * Comparison key: folded, dots dropped ("U.A.E." -> "uae"), every other non-alphanumeric run
 * turned into one space.
 */
export function foldKey(text: string): string {
  return foldText(text)
    .replace(/\./g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** URL- and id-safe slug ("Q-SYS Designer" -> "q-sys-designer"). Empty when nothing usable is left. */
export function slugify(text: string, maxLength = 80): string {
  return foldText(text)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLength)
    .replace(/-+$/, '');
}

/** True when `needle` occurs in `haystack` as a whole run of words (both already `foldKey`ed). */
export function containsWords(haystack: string, needle: string): boolean {
  if (needle === '' || haystack === '') return false;
  return ` ${haystack} `.includes(` ${needle} `);
}
