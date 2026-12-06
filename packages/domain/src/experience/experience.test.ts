import { describe, expect, it } from 'vitest';

import {
  computeExperience,
  countMergedMonths,
  formatMonths,
  isYearMonth,
  mergeMonthRanges,
  monthIndex,
  monthsBetween,
  monthsToYears,
  NOT_COUNTED_REASONS,
  parseDateRange,
  parseYearMonth,
  yearMonthFromIndex,
} from './index';

describe('parseYearMonth', () => {
  it.each<[string, string | null]>([
    ['Mar 2021', '2021-03'],
    ['March 2021', '2021-03'],
    ['MARCH 2021', '2021-03'],
    ['Sept. 2019', '2019-09'],
    ['Sep 2019', '2019-09'],
    ['Mar-2021', '2021-03'],
    ['Mar, 2021', '2021-03'],
    ["Mar '21", '2021-03'],
    ["Jun '98", '1998-06'],
    ['03/2019', '2019-03'],
    ['3/2019', '2019-03'],
    ['03.2019', '2019-03'],
    ['12-2019', '2019-12'],
    ['2019-03', '2019-03'],
    ['2019/03', '2019-03'],
    ['15 Mar 2021', '2021-03'],
    ['1st June 2018', '2018-06'],
    ['2021-03-15', '2021-03'],
    ['  June 2018  ', '2018-06'],
    ['2018', null],
    ['13/2019', null],
    ['00/2019', null],
    ['Smarch 2021', null],
    ['Mar 1821', null],
    ['15/03/2019', null],
    ['Present', null],
    ['', null],
  ])('%j -> %j', (text, expected) => {
    expect(parseYearMonth(text)).toBe(expected);
  });

  it('accepts a bare year as a range edge on request', () => {
    expect(parseYearMonth('2018', 'start')).toBe('2018-01');
    expect(parseYearMonth('2018', 'end')).toBe('2018-12');
    expect(parseYearMonth('Mar 2018', 'end')).toBe('2018-03');
  });
});

describe('month arithmetic', () => {
  it('converts to and from a month index', () => {
    expect(monthIndex('2021-03')).toBe(2021 * 12 + 2);
    expect(monthIndex('2021-13')).toBeNull();
    expect(monthIndex('March 2021')).toBeNull();
    expect(yearMonthFromIndex(2021 * 12 + 2)).toBe('2021-03');
    expect(yearMonthFromIndex(2021 * 12 + 11)).toBe('2021-12');
    expect(isYearMonth('2021-03')).toBe(true);
    expect(isYearMonth('2021-3')).toBe(false);
  });

  it.each<[string, string, number]>([
    ['2021-03', '2021-03', 1],
    ['2018-06', '2021-02', 33],
    ['2021-03', '2026-12', 70],
    ['2019-01', '2019-12', 12],
    ['2021-03', '2021-02', 0],
    ['nope', '2021-02', 0],
  ])('monthsBetween(%j, %j) counts both ends -> %i', (start, end, expected) => {
    expect(monthsBetween(start, end)).toBe(expected);
  });
});

describe('parseDateRange', () => {
  it.each<[string, string, string]>([
    ['Mar 2021 - Present', '2021-03', 'present'],
    ['Mar 2021 – Present', '2021-03', 'present'],
    ['Mar 2021 — present', '2021-03', 'present'],
    ['March 2021 to Current', '2021-03', 'present'],
    ['Mar 2021 - Till date', '2021-03', 'present'],
    ['Mar 2021 till date', '2021-03', 'present'],
    ['Mar 2021 to date', '2021-03', 'present'],
    ['Mar 2021 - Now', '2021-03', 'present'],
    ['03/2021 - ongoing', '2021-03', 'present'],
    ['Since Mar 2021', '2021-03', 'present'],
    ['Mar 2021 onwards', '2021-03', 'present'],
    ['03/2019 - 08/2021', '2019-03', '2021-08'],
    ['3/2019-8/2021', '2019-03', '2021-08'],
    ['2019-03 – 2021-08', '2019-03', '2021-08'],
    ['2018-2020', '2018-01', '2020-12'],
    ['2018 – 2020', '2018-01', '2020-12'],
    ['2018 - Present', '2018-01', 'present'],
    ['2014 to 2018', '2014-01', '2018-12'],
    ['June 2018 to Feb 2021', '2018-06', '2021-02'],
    ['Jun 2018 – Feb 2021', '2018-06', '2021-02'],
    ['Jun. 2018 until Feb. 2021', '2018-06', '2021-02'],
    ["Jun '18 - Feb '21", '2018-06', '2021-02'],
    ['Jan 2019 - Dec 2019', '2019-01', '2019-12'],
    ['Jan - Dec 2019', '2019-01', '2019-12'],
    ['Mar 2019 - 2021', '2019-03', '2021-12'],
    ['2018 - 03/2019', '2018-01', '2019-03'],
    ['01 Mar 2019 - 31 Aug 2021', '2019-03', '2021-08'],
    ['2019-03-01 to 2021-08-31', '2019-03', '2021-08'],
    ['Network Engineer, Acme Networks, Bengaluru, Mar 2021 – Present', '2021-03', 'present'],
    ['IT Support Engineer | Globex Systems | Jun 2018 – Feb 2021 | Pune', '2018-06', '2021-02'],
  ])('%j -> %s .. %s', (text, start, end) => {
    const range = parseDateRange(text);
    expect(range).not.toBeNull();
    expect(range).toMatchObject({ start, end });
    expect(text.slice(range!.index, range!.index + range!.matched.length)).toBe(range!.matched);
  });

  it('reports the precision of each end', () => {
    expect(parseDateRange('2018-2020')).toMatchObject({ startPrecision: 'year', endPrecision: 'year' });
    expect(parseDateRange('Mar 2019 - 2021')).toMatchObject({
      startPrecision: 'month',
      endPrecision: 'year',
    });
    expect(parseDateRange('Mar 2021 - Present')).toMatchObject({
      startPrecision: 'month',
      endPrecision: 'present',
    });
  });

  it.each([
    'Mar 2021',
    'CCNA (2020)',
    'Phone: 2018 555 2020',
    'Feb 2021 - Jun 2018',
    '2020-2018',
    'Managed 20-30 switches',
    'Budget 12000-15000 AED',
    'Present',
    '',
  ])('finds no range in %j', (text) => {
    expect(parseDateRange(text)).toBeNull();
  });
});

describe('mergeMonthRanges', () => {
  it('merges overlapping and adjacent ranges and keeps gaps', () => {
    expect(
      mergeMonthRanges([
        { start: '2021-03', end: '2021-06' },
        { start: '2018-06', end: '2021-02' },
        { start: '2019-01', end: '2019-12' },
        { start: '2022-01', end: '2022-03' },
        { start: '2021-13', end: '2022-03' },
      ]),
    ).toEqual([
      { start: '2018-06', end: '2021-06' },
      { start: '2022-01', end: '2022-03' },
    ]);
    expect(mergeMonthRanges([])).toEqual([]);
  });

  it.each<[[string, string][], number]>([
    [[['2020-01', '2020-12']], 12],
    [
      [
        ['2020-01', '2020-12'],
        ['2020-01', '2020-12'],
      ],
      12,
    ],
    [
      [
        ['2020-01', '2020-06'],
        ['2020-04', '2020-12'],
      ],
      12,
    ],
    [
      [
        ['2020-01', '2020-06'],
        ['2020-07', '2020-12'],
      ],
      12,
    ],
    [
      [
        ['2020-01', '2020-06'],
        ['2020-08', '2020-12'],
      ],
      11,
    ],
    [
      [
        ['2020-01', '2022-12'],
        ['2021-01', '2021-03'],
      ],
      36,
    ],
    [[], 0],
  ])('counts %j as %i months', (ranges, expected) => {
    expect(countMergedMonths(ranges.map(([start, end]) => ({ start, end })))).toBe(expected);
  });
});

describe('computeExperience', () => {
  const asha = [
    { id: 'acme', start: '2021-03', end: 'present' },
    { id: 'globex', start: '2018-06', end: '2021-02' },
    { id: 'initech', start: '2019-01', end: '2019-12' },
  ];

  it('gives the Asha Verma persona 103 months at snapshot 2026-12-01', () => {
    const result = computeExperience(asha, '2026-12-01');
    expect(result.suggestedTotalMonths).toBe(103);
    expect(result.snapshotDate).toBe('2026-12-01');
    expect(result.intervals).toEqual([
      { roleId: 'acme', start: '2021-03', end: '2026-12' },
      { roleId: 'globex', start: '2018-06', end: '2021-02' },
      { roleId: 'initech', start: '2019-01', end: '2019-12' },
    ]);
    expect(result.notCounted).toEqual([]);
  });

  it('accepts a Date snapshot (read in UTC) and is independent of the day of the month', () => {
    expect(computeExperience(asha, new Date('2026-12-01T00:00:00.000Z')).suggestedTotalMonths).toBe(103);
    expect(computeExperience(asha, '2026-12-31').suggestedTotalMonths).toBe(103);
    expect(computeExperience(asha, '2027-01-01').suggestedTotalMonths).toBe(104);
    expect(computeExperience(asha, new Date('2026-12-15T10:00:00.000Z')).snapshotDate).toBe('2026-12-15');
  });

  it('does not double count overlapping jobs', () => {
    const result = computeExperience(
      [
        { id: 'a', start: '2020-01', end: '2020-12' },
        { id: 'b', start: '2020-06', end: '2021-06' },
      ],
      '2026-12-01',
    );
    expect(result.suggestedTotalMonths).toBe(18);
  });

  it('keeps gaps out of the total', () => {
    const result = computeExperience(
      [
        { id: 'a', start: '2020-01', end: '2020-03' },
        { id: 'b', start: '2020-06', end: '2020-06' },
      ],
      '2026-12-01',
    );
    expect(result.suggestedTotalMonths).toBe(4);
  });

  it('lists roles it cannot place, each with a reason', () => {
    const result = computeExperience(
      [
        { id: 'ok', start: '2020-01', end: '2020-12' },
        { id: 'no-start', start: null, end: '2020-12' },
        { id: 'bad-start', start: 'Jan 2020', end: '2020-12' },
        { id: 'no-end', start: '2020-01', end: null },
        { id: 'bad-end', start: '2020-01', end: 'soon' },
        { id: 'backwards', start: '2021-01', end: '2020-12' },
        { id: 'future', start: '2027-06', end: 'present' },
      ],
      '2026-12-01',
    );
    expect(result.suggestedTotalMonths).toBe(12);
    expect(result.intervals.map((i) => i.roleId)).toEqual(['ok']);
    expect(result.notCounted).toEqual([
      { roleId: 'no-start', reason: NOT_COUNTED_REASONS.noStart },
      { roleId: 'bad-start', reason: NOT_COUNTED_REASONS.badStart },
      { roleId: 'no-end', reason: NOT_COUNTED_REASONS.noEnd },
      { roleId: 'bad-end', reason: NOT_COUNTED_REASONS.badEnd },
      { roleId: 'backwards', reason: NOT_COUNTED_REASONS.endBeforeStart },
      { roleId: 'future', reason: NOT_COUNTED_REASONS.future },
    ]);
  });

  it('clamps an end after the snapshot to the snapshot month', () => {
    const result = computeExperience([{ id: 'a', start: '2026-10', end: '2027-03' }], '2026-12-01');
    expect(result.intervals).toEqual([{ roleId: 'a', start: '2026-10', end: '2026-12' }]);
    expect(result.suggestedTotalMonths).toBe(3);
  });

  it('returns null, not zero, when nothing can be counted', () => {
    expect(computeExperience([], '2026-12-01').suggestedTotalMonths).toBeNull();
    expect(
      computeExperience([{ id: 'x', start: null, end: null }], '2026-12-01').suggestedTotalMonths,
    ).toBeNull();
  });

  it('rejects a malformed snapshot date', () => {
    expect(() => computeExperience(asha, 'December 2026')).toThrow(RangeError);
    expect(() => computeExperience(asha, new Date(Number.NaN))).toThrow(RangeError);
  });
});

describe('formatMonths', () => {
  it.each<[number, string]>([
    [103, '8 years 7 months'],
    [12, '1 year'],
    [13, '1 year 1 month'],
    [24, '2 years'],
    [7, '7 months'],
    [1, '1 month'],
    [0, '0 months'],
    [-5, '0 months'],
    [30.9, '2 years 6 months'],
    [Number.NaN, '0 months'],
  ])('%d -> %j', (months, expected) => {
    expect(formatMonths(months)).toBe(expected);
  });

  it('converts months to years with one decimal', () => {
    expect(monthsToYears(30)).toBe(2.5);
    expect(monthsToYears(103)).toBe(8.6);
    expect(monthsToYears(0)).toBe(0);
  });
});
