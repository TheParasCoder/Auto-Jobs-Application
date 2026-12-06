import type { QuestionOption, QuestionUnit } from '@jaa/contracts';

import { foldKey } from '../text/fold';

// What a candidate reads decides: an option is chosen by its LABEL. Its value is an internal code
// ("0", "1", "a", "30") that may mean anything, so a value is only read when it is a real word.
const YES_LABELS: ReadonlySet<string> = new Set(['yes', 'y', 'true']);
const NO_LABELS: ReadonlySet<string> = new Set(['no', 'n', 'false']);
const YES_VALUES: ReadonlySet<string> = new Set(['yes', 'true']);
const NO_VALUES: ReadonlySet<string> = new Set(['no', 'false']);

/** Words that turn "Yes, ..." / "No, ..." into a different statement than a plain yes or no. */
const QUALIFIED =
  /\b(if|only|but|unless|provided|depend\w*|subject|maybe|perhaps|later|after|within|sometimes|partly|partially|prefer\w*|preference|sure|decided|applicable|except|however|temporar\w*|short term|remote\w*)\b/;
const NEGATION = /\b(not|no|never|cannot|can t|won t|don t|unable|unwilling|decline)\b/;

type Polarity = 'yes' | 'no' | null;

/** What an option label says: "Yes", "Yes, I am willing to relocate", "No, I am not". */
function labelPolarity(label: string): { polarity: Polarity; exact: boolean } {
  const key = foldKey(label);
  if (YES_LABELS.has(key)) return { polarity: 'yes', exact: true };
  if (NO_LABELS.has(key)) return { polarity: 'no', exact: true };
  if (QUALIFIED.test(key)) return { polarity: null, exact: false };
  if (key.startsWith('yes ')) return { polarity: 'yes', exact: false };
  if (key.startsWith('no ')) return { polarity: 'no', exact: false };
  return { polarity: null, exact: false };
}

function single<T>(hits: readonly T[]): T | null {
  return hits.length === 1 ? (hits[0] ?? null) : null;
}

/** A bare number or a single letter: an index or a code, never a statement. */
function isCodeLike(value: string): boolean {
  const key = foldKey(value);
  return key === '' || /^\d+$/.test(key) || /^\p{L}$/u.test(key);
}

/**
 * The one option that says yes (or no). Decided on the labels: exactly "Yes" / "No" first, then a
 * label that starts with the word and adds no condition. Only when no label says either is the
 * value read, and then only the words `yes` / `no` / `true` / `false` (never `1`, `0`, `y`, `n`)
 * and never against a label that says the opposite. Null when none or several options qualify.
 */
export function optionForYesNo(options: readonly QuestionOption[], wanted: boolean): QuestionOption | null {
  const want: Polarity = wanted ? 'yes' : 'no';
  const read = options.map((option) => ({ option, ...labelPolarity(option.label) }));

  const exact = read.filter((r) => r.exact && r.polarity === want);
  if (exact.length > 0) return single(exact)?.option ?? null;
  const prefixed = read.filter((r) => r.polarity === want);
  if (prefixed.length > 0) return single(prefixed)?.option ?? null;

  const values = wanted ? YES_VALUES : NO_VALUES;
  const hit = single(read.filter((r) => values.has(foldKey(r.option.value))));
  if (hit === null) return null;
  const label = foldKey(hit.option.label);
  // A label that says yes or no was decided above, so a polarity here is the opposite one; and a
  // qualified label ("Yes, if costs are covered") is not the plain answer either.
  if (hit.polarity !== null || QUALIFIED.test(label)) return null;
  // "true" behind the label "I am not willing" is not a yes we can vouch for.
  if (wanted && NEGATION.test(label)) return null;
  return hit.option;
}

/**
 * The one option whose label is `wanted` (folded). The value is read only when no label matches and
 * the value is a word rather than a code. Null when none or several match.
 */
export function optionMatching(
  options: readonly QuestionOption[],
  wanted: readonly string[],
): QuestionOption | null {
  const keys = new Set(wanted.map((w) => foldKey(w)).filter((key) => key !== ''));
  const byLabel = options.filter((o) => keys.has(foldKey(o.label)));
  if (byLabel.length > 0) return single(byLabel);
  return single(options.filter((o) => !isCodeLike(o.value) && keys.has(foldKey(o.value))));
}

const NUMBER = String.raw`(\d+(?:\.\d+)?)`;

type TimeUnit = NonNullable<QuestionUnit['timeUnit']>;

// Not `\b`: "3yrs" and "6months" are written without a space.
const TIME_WORDS: readonly (readonly [TimeUnit | 'hours', RegExp])[] = [
  ['years', /(?<![a-z])(?:years?|yrs?|yearly|annum|annual|annually|pa|lpa)(?![a-z])/],
  ['months', /(?<![a-z])(?:months?|mos?|mths?|monthly|pm)(?![a-z])/],
  ['weeks', /(?<![a-z])(?:weeks?|wks?|weekly)(?![a-z])/],
  ['days', /(?<![a-z])(?:days?|daily)(?![a-z])/],
  // Named so that an hourly band never agrees with anything: hours are not a unit we answer in.
  ['hours', /(?<![a-z])(?:hours?|hrs?|hourly)(?![a-z])/],
];
// "10k", "1.5m", "5 lakh", "15+ lakh": a magnitude the number alone does not carry.
const MAGNITUDE =
  /\d\s?\+?\s?(?:k|m|mn|bn|l|lpa|lacs?|lakhs?|cr|crores?|millions?|thousands?|hundreds?)(?![a-z])/;

/** False when the label names a time unit other than the question's ("0-6 months" asked in years). */
function unitAgrees(text: string, timeUnit: TimeUnit | undefined): boolean {
  const named = TIME_WORDS.filter(([, pattern]) => pattern.test(text)).map(([unit]) => unit);
  if (named.length === 0) return true;
  return timeUnit !== undefined && named.length === 1 && named[0] === timeUnit;
}

/** Whether an option label such as "3-5 years", "10+", "Less than 1 year" or "4" contains `n`. */
function labelCovers(label: string, n: number, timeUnit: TimeUnit | undefined): boolean {
  const text = label.toLowerCase().replace(/(\d),(?=\d{3}(?!\d))/g, '$1');
  if (!unitAgrees(text, timeUnit) || MAGNITUDE.test(text)) return false;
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
  const exact = new RegExp(`^\\D*${NUMBER}\\D*$`).exec(text);
  return exact !== null && Number(exact[1]) === n;
}

/**
 * The one option whose LABEL covers the number, in the question's time unit when it has one.
 * Option values are never read: "30" behind the label "Immediate" is a code, not thirty days.
 * Overlapping bands ("1-3", "3-5" for 3) match nothing.
 */
export function optionForNumber(
  options: readonly QuestionOption[],
  n: number,
  timeUnit?: TimeUnit,
): QuestionOption | null {
  return single(options.filter((o) => labelCovers(o.label, n, timeUnit)));
}
