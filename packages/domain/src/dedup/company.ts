import { foldText } from '../text/fold';

// Legal-form words that follow a company name. Dots are removed before the comparison, so
// "L.L.C." is `llc` and "S.A." is `sa`. Only trailing words are stripped.
const LEGAL_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'llc',
  'llp',
  'lp',
  'ltd',
  'limited',
  'pvt',
  'private',
  'plc',
  'corp',
  'corporation',
  'co',
  'company',
  'gmbh',
  'ag',
  'kg',
  'sa',
  'sas',
  'sarl',
  'srl',
  'spa',
  'bv',
  'nv',
  'oy',
  'ab',
  'as',
  'aps',
  'pte',
  'pty',
  'fze',
  'fzc',
  'fzco',
  'fz',
  'dmcc',
  'wll',
  'psc',
  'pjsc',
  'kk',
  'sdn',
  'bhd',
  'jsc',
  'ooo',
]);

/**
 * Comparable form of an employer name: lower-case, accent-free, "&" as "and", punctuation removed,
 * a leading "the" and trailing legal forms dropped ("Acme Networks Pvt. Ltd." -> "acme networks",
 * "ACME Networks FZ-LLC" -> "acme networks"). Never empty unless the input has no letters or digits.
 */
export function normalizeCompany(name: string): string {
  const words = foldText(name)
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((word) => word !== '');
  if (words.length > 1 && words[0] === 'the') words.shift();
  while (words.length > 1) {
    const last = words[words.length - 1];
    if (last === undefined || !LEGAL_SUFFIXES.has(last)) break;
    words.pop();
  }
  // "Smith and Co" -> "smith", not "smith and".
  if (words.length > 1 && words[words.length - 1] === 'and') words.pop();
  return words.join(' ');
}

/** True when both names normalise to the same non-empty company. */
export function sameCompany(a: string, b: string): boolean {
  const normalized = normalizeCompany(a);
  return normalized !== '' && normalized === normalizeCompany(b);
}
