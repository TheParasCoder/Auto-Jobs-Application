import type { ExperienceInterval, ProfileExperience, YearMonth } from '@jaa/contracts';

import { monthIndex, yearMonthFromIndex } from './year-month';

/** The part of a profile role the experience calculation reads. */
export interface ExperienceRoleInput {
  id: string;
  start: string | null;
  /** `present` flags the role as current; null means the end is not known. */
  end: string | null;
}

export interface MonthRange {
  start: YearMonth;
  end: YearMonth;
}

export const NOT_COUNTED_REASONS = {
  noStart: 'No start date',
  badStart: 'Start date is not a valid month',
  noEnd: 'No end date and not marked as current',
  badEnd: 'End date is not a valid month',
  endBeforeStart: 'End date is before the start date',
  future: 'Starts after the snapshot date',
} as const;

function snapshotParts(snapshotDate: string | Date): { index: number; iso: string } {
  if (snapshotDate instanceof Date) {
    if (Number.isNaN(snapshotDate.getTime())) throw new RangeError('snapshotDate is not a valid date');
    const iso = snapshotDate.toISOString().slice(0, 10);
    return { index: snapshotDate.getUTCFullYear() * 12 + snapshotDate.getUTCMonth(), iso };
  }
  const m = /^(\d{4})-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?(?:T.*)?$/.exec(snapshotDate);
  if (m === null) throw new RangeError('snapshotDate must be YYYY-MM-DD');
  return { index: Number(m[1]) * 12 + Number(m[2]) - 1, iso: `${m[1]}-${m[2]}-${m[3] ?? '01'}` };
}

/**
 * Merges month ranges that overlap or touch (one ends in the month before the next starts).
 * Both ends are inclusive. The result is sorted and disjoint.
 */
export function mergeMonthRanges(ranges: readonly MonthRange[]): MonthRange[] {
  const spans: [number, number][] = [];
  for (const range of ranges) {
    const start = monthIndex(range.start);
    const end = monthIndex(range.end);
    if (start !== null && end !== null && end >= start) spans.push([start, end]);
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span[0] <= last[1] + 1) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  return merged.map(([start, end]) => ({ start: yearMonthFromIndex(start), end: yearMonthFromIndex(end) }));
}

/** Total months covered by the ranges, without counting any month twice. */
export function countMergedMonths(ranges: readonly MonthRange[]): number {
  let total = 0;
  for (const range of mergeMonthRanges(ranges)) {
    total += (monthIndex(range.end) ?? 0) - (monthIndex(range.start) ?? 0) + 1;
  }
  return total;
}

/**
 * The *suggested* elapsed experience of a set of roles at `snapshotDate` (`YYYY-MM-DD` or a Date,
 * read in UTC). Every role with a start becomes an inclusive month range; a current role
 * (`end: 'present'`) and any end after the snapshot run to the snapshot month; overlapping and
 * adjacent ranges are merged so no month counts twice. Roles that cannot be placed are listed in
 * `notCounted`. `suggestedTotalMonths` is null when no role could be counted.
 *
 * The candidate-confirmed figure is the `experience.total` answer, never this suggestion.
 */
export function computeExperience(
  roles: readonly ExperienceRoleInput[],
  snapshotDate: string | Date,
): ProfileExperience {
  const snapshot = snapshotParts(snapshotDate);
  const intervals: ExperienceInterval[] = [];
  const notCounted: ProfileExperience['notCounted'] = [];

  for (const role of roles) {
    const skip = (reason: string): void => {
      notCounted.push({ roleId: role.id, reason });
    };
    if (role.start === null || role.start.trim() === '') {
      skip(NOT_COUNTED_REASONS.noStart);
      continue;
    }
    const start = monthIndex(role.start);
    if (start === null) {
      skip(NOT_COUNTED_REASONS.badStart);
      continue;
    }
    if (role.end === null) {
      skip(NOT_COUNTED_REASONS.noEnd);
      continue;
    }
    const statedEnd = role.end === 'present' ? snapshot.index : monthIndex(role.end);
    if (statedEnd === null) {
      skip(NOT_COUNTED_REASONS.badEnd);
      continue;
    }
    if (start > snapshot.index) {
      skip(NOT_COUNTED_REASONS.future);
      continue;
    }
    if (statedEnd < start) {
      skip(NOT_COUNTED_REASONS.endBeforeStart);
      continue;
    }
    intervals.push({
      roleId: role.id,
      start: yearMonthFromIndex(start),
      end: yearMonthFromIndex(Math.min(statedEnd, snapshot.index)),
    });
  }

  return {
    suggestedTotalMonths: intervals.length === 0 ? null : countMergedMonths(intervals),
    snapshotDate: snapshot.iso,
    intervals,
    notCounted,
  };
}
