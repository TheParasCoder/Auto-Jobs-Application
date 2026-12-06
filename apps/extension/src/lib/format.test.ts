import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDate,
  formatMoney,
  formatMoneyRange,
  formatMonths,
  formatRelativeTime,
} from './format';

describe('format', () => {
  it('always shows the currency code, never a bare symbol', () => {
    expect(formatMoney(15000, 'AED', 'en-US')).toMatch(/AED\s15,000/);
    expect(formatMoney(1800000, 'inr', 'en-IN')).toMatch(/INR\s18,00,000/);
    expect(formatMoney(99.5, 'USD', 'en-US')).toMatch(/USD\s99\.50/);
    expect(formatMoney(10, 'not-a-code', 'en-US')).toBe('NOT-A-CODE 10');
    expect(formatMoneyRange(10, 20, 'EUR', 'en-US')).toMatch(/EUR\s10 – EUR\s20/);
  });

  it('formats durations, sizes and dates', () => {
    expect(formatMonths(27, 'en-US')).toBe('2 years 3 months');
    expect(formatMonths(12, 'en-US')).toBe('1 year');
    expect(formatMonths(5, 'en-US')).toBe('5 months');
    expect(formatBytes(10 * 1024 * 1024, 'en-US')).toBe('10 MB');
    expect(formatBytes(512, 'en-US')).toBe('512 bytes');
    expect(formatDate('2026-12-06T10:00:00Z', 'en-GB')).toContain('2026');
    expect(formatDate('not a date')).toBe('');
  });

  it('formats relative time against the given clock', () => {
    const now = '2026-12-06T12:00:00Z';
    expect(formatRelativeTime('2026-12-06T09:00:00Z', now, 'en-US')).toBe('3 hours ago');
    expect(formatRelativeTime('2026-12-08T12:00:00Z', now, 'en-US')).toBe('in 2 days');
    expect(formatRelativeTime('2026-12-06T11:59:50Z', now, 'en-US')).toBe('this minute');
  });
});
