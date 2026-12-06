import type { YearMonth } from '@jaa/contracts';

import type { ParsedDate } from './year-month';
import { MONTH_NAME_SOURCE, monthIndex, monthNumberOf, parseDateText, toYearMonth } from './year-month';

export type DatePrecision = 'month' | 'year';

export interface DateRange {
  start: YearMonth;
  /** `YYYY-MM`, or the literal `present` when the range is open ("Present", "Current", "Till date"). */
  end: string;
  /** `year` when the text gave only a year: the start is then January, the end December. */
  startPrecision: DatePrecision;
  endPrecision: DatePrecision | 'present';
  /** The matched text, verbatim, and where it starts in the input. */
  matched: string;
  index: number;
}

const YEAR = String.raw`(?<!\d)(?:19|20)\d{2}(?!\d)`;
const NAMED = String.raw`(?<![a-z])(?:\d{1,2}(?:st|nd|rd|th)?\s+)?${MONTH_NAME_SOURCE}\.?[\s.,'’/-]{0,3}${YEAR}`;
const NAMED_SHORT_YEAR = String.raw`(?<![a-z])${MONTH_NAME_SOURCE}\.?\s?['’]\d{2}(?!\d)`;
const ISO_DAY = String.raw`(?<!\d)(?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?!\d)`;
const YEAR_THEN_MONTH = String.raw`(?<!\d)(?:19|20)\d{2}[-/.](?:0[1-9]|1[0-2])(?!\d)`;
const MONTH_THEN_YEAR = String.raw`(?<!\d)(?:0?[1-9]|1[0-2])[/.](?:19|20)\d{2}(?!\d)`;
const MONTH_DASH_YEAR = String.raw`(?<![\d-])(?:0[1-9]|1[0-2])-(?:19|20)\d{2}(?!\d)`;
// Order matters: the most specific spelling first, a bare year last.
const DATE = `(?:${NAMED}|${NAMED_SHORT_YEAR}|${ISO_DAY}|${YEAR_THEN_MONTH}|${MONTH_THEN_YEAR}|${MONTH_DASH_YEAR}|${YEAR})`;

const SEPARATOR = String.raw`\s*(?:(?:[-–—\u2010\u2011−~]|\b(?:to|till|until|through|thru|upto|up to)\b)\s*){1,2}`;
const PRESENT = String.raw`(?:present|current(?:ly)?|now|date|today|ongoing|continuing)\b`;

const RANGE = new RegExp(`(?<start>${DATE})${SEPARATOR}(?:(?<end>${DATE})|(?<present>${PRESENT}))`, 'i');
// "Jun - Dec 2019": the first month borrows the year of the second.
const SAME_YEAR = new RegExp(
  String.raw`(?<![a-z])(?<m1>${MONTH_NAME_SOURCE})\.?${SEPARATOR}(?<m2>${MONTH_NAME_SOURCE})\.?[\s.,'’/-]{0,3}(?<year>${YEAR})`,
  'i',
);
const SINCE = new RegExp(String.raw`\bsince\s+(?<start>${DATE})`, 'i');
const ONWARDS = new RegExp(String.raw`(?<start>${DATE})\s*(?:onwards?\b|\+(?!\d))`, 'i');

interface Candidate {
  index: number;
  matched: string;
  start: ParsedDate;
  end: ParsedDate | 'present';
}

function candidates(text: string): Candidate[] {
  const found: Candidate[] = [];

  const range = RANGE.exec(text);
  if (range?.groups !== undefined) {
    const start = parseDateText(range.groups.start ?? '');
    const end = range.groups.present !== undefined ? 'present' : parseDateText(range.groups.end ?? '');
    if (start !== null && end !== null) found.push({ index: range.index, matched: range[0], start, end });
  }

  const sameYear = SAME_YEAR.exec(text);
  if (sameYear?.groups !== undefined) {
    const year = Number(sameYear.groups.year);
    const m1 = monthNumberOf(sameYear.groups.m1 ?? '');
    const m2 = monthNumberOf(sameYear.groups.m2 ?? '');
    if (m1 !== null && m2 !== null) {
      found.push({
        index: sameYear.index,
        matched: sameYear[0],
        start: { year, month: m1 },
        end: { year, month: m2 },
      });
    }
  }

  for (const open of [SINCE, ONWARDS]) {
    const match = open.exec(text);
    const start = match?.groups === undefined ? null : parseDateText(match.groups.start ?? '');
    if (match !== null && start !== null)
      found.push({ index: match.index, matched: match[0], start, end: 'present' });
  }
  return found;
}

/**
 * Finds the first date range in a line of CV text. Understands "Mar 2021 - Present",
 * "03/2019 - 08/2021", "2018-2020", "June 2018 to Feb 2021", "2019-03 – 2021-08", "Jun - Dec 2019",
 * en/em dashes, and "Present" / "Current" / "Now" / "Till date" / "To date" / "Ongoing" as an
 * open end. A year without a month counts from January (start) or to December (end).
 * Returns null when there is no range or when it runs backwards.
 */
export function parseDateRange(text: string): DateRange | null {
  const ordered = candidates(text).sort((a, b) => a.index - b.index || b.matched.length - a.matched.length);
  for (const candidate of ordered) {
    const start = toYearMonth(candidate.start.year, candidate.start.month ?? 1);
    const end =
      candidate.end === 'present' ? 'present' : toYearMonth(candidate.end.year, candidate.end.month ?? 12);
    if (end !== 'present' && (monthIndex(end) ?? 0) < (monthIndex(start) ?? 0)) continue;
    return {
      start,
      end,
      startPrecision: candidate.start.month === null ? 'year' : 'month',
      endPrecision: candidate.end === 'present' ? 'present' : candidate.end.month === null ? 'year' : 'month',
      matched: candidate.matched,
      index: candidate.index,
    };
  }
  return null;
}
