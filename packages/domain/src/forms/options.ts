import type { QuestionOption } from '@jaa/contracts';

import { foldKey } from '../text/fold';

export const YES_WORDS: readonly string[] = ['yes', 'y', 'true', '1'];
export const NO_WORDS: readonly string[] = ['no', 'n', 'false', '0'];

/** The one option whose value or label is one of `wanted` (folded). Null when none or several match. */
export function optionMatching(
  options: readonly QuestionOption[],
  wanted: readonly string[],
): QuestionOption | null {
  const keys = new Set(wanted.map((w) => foldKey(w)));
  const hits = options.filter((o) => keys.has(foldKey(o.value)) || keys.has(foldKey(o.label)));
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;

/** Whether an option label such as "3-5 years", "10+", "Less than 1 year" or "4" contains `n`. */
function labelCovers(label: string, n: number): boolean {
  const text = label.toLowerCase().replace(/,/g, '');
  const range = new RegExp(`${NUMBER}\\s*(?:-|–|—|to)\\s*${NUMBER}`).exec(text);
  if (range !== null) return n >= Number(range[1]) && n <= Number(range[2]);
  const atLeast = new RegExp(`${NUMBER}\\s*(?:\\+|or more|and above|and over)`).exec(text);
  if (atLeast !== null) return n >= Number(atLeast[1]);
  const moreThan = new RegExp(`(?:more than|over|above|greater than|>)\\s*${NUMBER}`).exec(text);
  if (moreThan !== null) return n > Number(moreThan[1]);
  const lessThan = new RegExp(`(?:less than|under|below|fewer than|<)\\s*${NUMBER}`).exec(text);
  if (lessThan !== null) return n < Number(lessThan[1]);
  const upTo = new RegExp(`(?:up to|at most)\\s*${NUMBER}`).exec(text);
  if (upTo !== null) return n <= Number(upTo[1]);
  const single = new RegExp(`^\\D*${NUMBER}\\D*$`).exec(text);
  return single !== null && Number(single[1]) === n;
}

/** The one option that covers the number. Overlapping bands ("1-3", "3-5" for 3) match nothing. */
export function optionForNumber(options: readonly QuestionOption[], n: number): QuestionOption | null {
  const hits = options.filter((o) => labelCovers(o.label, n) || labelCovers(o.value, n));
  return hits.length === 1 ? (hits[0] ?? null) : null;
}
