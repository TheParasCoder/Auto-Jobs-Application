import { foldText } from '../text/fold';

// Seniority and level words carry no information about what the job is.
const SENIORITY = new Set([
  'senior',
  'sr',
  'snr',
  'junior',
  'jr',
  'jnr',
  'lead',
  'principal',
  'staff',
  'associate',
  'trainee',
  'mid',
  'i',
  'ii',
  'iii',
  'iv',
]);
const LEVEL_WORDS = new Set(['level', 'tier', 'grade']);

// Same token shape as the skill matcher: words, with `c++`, `c#` and `.net` kept whole.
const TITLE_TOKEN = /(?<![\p{L}\p{N}])\.net(?![\p{L}\p{N}])|[\p{L}\p{N}]+[+#]*/gu;

function titleTokens(title: string): string[] {
  const text = foldText(title)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/&/g, ' and ');
  return text.match(TITLE_TOKEN) ?? [];
}

/**
 * Comparable form of a job title: lower-case, without bracketed notes, seniority words
 * (senior, sr, junior, jr, lead, principal, staff, i/ii/iii, "level 2", L2), punctuation or extra
 * spaces. "Sr. Network Engineer II (Night Shift)" -> "network engineer".
 */
export function normalizeTitle(title: string): string {
  const all = titleTokens(title);
  const kept: string[] = [];
  for (let i = 0; i < all.length; i += 1) {
    const token = all[i];
    if (token === undefined) continue;
    if (SENIORITY.has(token)) continue;
    if (/^l[1-9]$/.test(token)) continue;
    const next = all[i + 1];
    if (LEVEL_WORDS.has(token) && next !== undefined && /^\d$/.test(next)) {
      i += 1;
      continue;
    }
    kept.push(token);
  }
  // A title made only of seniority words ("Lead", "Associate") keeps them rather than vanish.
  return (kept.length > 0 ? kept : all).join(' ');
}

/** The distinct words of a normalised title. */
export function titleTokenSet(title: string): Set<string> {
  const normalized = normalizeTitle(title);
  return new Set(normalized === '' ? [] : normalized.split(' '));
}

/** A title as shown to the candidate: bracketed notes removed, whitespace tidied, casing kept. */
export function displayTitle(title: string): string {
  return title
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,;:])/g, '$1')
    .replace(/^[\s,;:|–—-]+|[\s,;:|–—-]+$/g, '');
}
