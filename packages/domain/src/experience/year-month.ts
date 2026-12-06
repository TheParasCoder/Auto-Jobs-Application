import type { YearMonth } from '@jaa/contracts';

const MIN_YEAR = 1950;
const MAX_YEAR = 2100;

const MONTH_NUMBER: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

/** Regex source for an English month name or its usual abbreviation (no capture groups). */
export const MONTH_NAME_SOURCE = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;

export interface ParsedDate {
  year: number;
  /** 1-12, or null when the text gives only a year. */
  month: number | null;
}

function build(year: number, month: number | null): ParsedDate | null {
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) return null;
  if (month !== null && (!Number.isInteger(month) || month < 1 || month > 12)) return null;
  return { year, month };
}

/** Month number (1-12) of an English month name or abbreviation, else null. */
export function monthNumberOf(name: string): number | null {
  return MONTH_NUMBER[name.trim().toLowerCase().replace(/\.$/, '')] ?? null;
}

/**
 * Reads one date as CVs write it: "Mar 2021", "March 2021", "Sept. 2019", "Mar-2021", "Mar '21",
 * "03/2019", "3.2019", "2019-03", "2019/03", "15 Mar 2021", "2021-03-15", "2018".
 * Purely numeric day/month/year dates are ambiguous and rejected.
 */
export function parseDateText(text: string): ParsedDate | null {
  const t = text.trim().toLowerCase();
  let m = /^(?:\d{1,2}(?:st|nd|rd|th)?[\s.,/-]+)?([a-z]+)[\s.,'’/-]*(\d{4})$/.exec(t);
  if (m !== null) {
    const month = monthNumberOf(m[1] ?? '');
    return month === null ? null : build(Number(m[2]), month);
  }
  m = /^([a-z]+)\.?\s?['’](\d{2})$/.exec(t);
  if (m !== null) {
    const month = monthNumberOf(m[1] ?? '');
    const yy = Number(m[2]);
    // An apostrophe year on a CV is a working-life year: '70-'99 is 19xx, everything else 20xx.
    return month === null ? null : build(yy >= 70 ? 1900 + yy : 2000 + yy, month);
  }
  m = /^(\d{1,2})\s?[/.-]\s?(\d{4})$/.exec(t);
  if (m !== null) return build(Number(m[2]), Number(m[1]));
  m = /^(\d{4})\s?[/.-]\s?(\d{1,2})$/.exec(t);
  if (m !== null) return build(Number(m[1]), Number(m[2]));
  m = /^(\d{4})-(\d{2})-\d{2}$/.exec(t);
  if (m !== null) return build(Number(m[1]), Number(m[2]));
  m = /^(\d{4})$/.exec(t);
  if (m !== null) return build(Number(m[1]), null);
  return null;
}

export function toYearMonth(year: number, month: number): YearMonth {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/**
 * Parses one date into `YYYY-MM`. A year without a month is rejected by default; pass `'start'`
 * (January) or `'end'` (December) to accept it as the edge of a range.
 */
export function parseYearMonth(
  text: string,
  yearOnly: 'reject' | 'start' | 'end' = 'reject',
): YearMonth | null {
  const parsed = parseDateText(text);
  if (parsed === null) return null;
  if (parsed.month !== null) return toYearMonth(parsed.year, parsed.month);
  if (yearOnly === 'reject') return null;
  return toYearMonth(parsed.year, yearOnly === 'start' ? 1 : 12);
}

const YEAR_MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isYearMonth(value: string): value is YearMonth {
  return YEAR_MONTH.test(value);
}

/** Months since year 0 of a `YYYY-MM` value: the arithmetic form used for ranges. Null when malformed. */
export function monthIndex(yearMonth: string): number | null {
  const m = YEAR_MONTH.exec(yearMonth);
  if (m === null) return null;
  return Number(m[1]) * 12 + (Number(m[2]) - 1);
}

export function yearMonthFromIndex(index: number): YearMonth {
  return toYearMonth(Math.floor(index / 12), (((index % 12) + 12) % 12) + 1);
}

/**
 * Number of calendar months from `start` to `end`, counting both ends: 2021-03 to 2021-03 is 1,
 * 2018-06 to 2021-02 is 33. 0 when `end` is before `start` or either value is malformed.
 */
export function monthsBetween(start: string, end: string): number {
  const a = monthIndex(start);
  const b = monthIndex(end);
  if (a === null || b === null || b < a) return 0;
  return b - a + 1;
}
