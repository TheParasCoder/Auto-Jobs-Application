import type { Money, PayPeriod } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  canConvertPeriod,
  convertPeriod,
  convertPeriodAmount,
  CURRENCY_CODES,
  formatAmount,
  formatMoney,
  fromScaledNumber,
  isKnownCurrency,
  moneyFloor,
  moneyOverlapsOrExceeds,
  scaleFactor,
  toScaledNumber,
  validateMoney,
} from './index';

const aed15k: Money = {
  type: 'amount',
  amount: 15000,
  currency: 'AED',
  period: 'month',
  basis: 'gross',
  component: 'base',
};
const inrRange: Money = {
  type: 'range',
  min: 1_800_000,
  max: 2_200_000,
  currency: 'INR',
  period: 'year',
  basis: 'gross',
  component: 'total',
};

describe('validateMoney', () => {
  it('accepts an amount and a range', () => {
    expect(validateMoney(aed15k)).toEqual({ ok: true, money: aed15k });
    expect(validateMoney(inrRange)).toEqual({ ok: true, money: inrRange });
    expect(validateMoney({ ...aed15k, amount: 0 }).ok).toBe(true);
  });

  it.each<[string, unknown, string[]]>([
    ['null', null, ['not_an_object']],
    ['a string', 'AED 15000', ['not_an_object']],
    ['an array', [aed15k], ['not_an_object']],
    ['no type', { ...aed15k, type: undefined }, ['invalid_type']],
    ['negative amount', { ...aed15k, amount: -1 }, ['invalid_amount']],
    ['NaN amount', { ...aed15k, amount: Number.NaN }, ['invalid_amount']],
    ['infinite amount', { ...aed15k, amount: Number.POSITIVE_INFINITY }, ['invalid_amount']],
    ['amount as text', { ...aed15k, amount: '15000' }, ['invalid_amount']],
    ['amount over the ceiling', { ...aed15k, amount: 1e13 }, ['invalid_amount']],
    ['range upside down', { ...inrRange, min: 5, max: 4 }, ['invalid_range']],
    ['range without max', { ...inrRange, max: undefined }, ['invalid_amount']],
    ['lower-case currency', { ...aed15k, currency: 'aed' }, ['invalid_currency']],
    ['currency symbol', { ...aed15k, currency: '$' }, ['invalid_currency']],
    ['unknown period', { ...aed15k, period: 'fortnight' }, ['invalid_period']],
    ['missing basis', { ...aed15k, basis: undefined }, ['invalid_basis']],
    ['unknown component', { ...aed15k, component: 'bonus' }, ['invalid_component']],
    ['extra key', { ...aed15k, note: 'negotiable' }, ['unknown_key']],
    ['range keys on an amount', { ...aed15k, min: 1 }, ['unknown_key']],
    [
      'everything wrong',
      { type: 'amount' },
      ['invalid_amount', 'invalid_currency', 'invalid_period', 'invalid_basis', 'invalid_component'],
    ],
  ])('rejects %s', (_name, input, issues) => {
    expect(validateMoney(input)).toEqual({ ok: false, issues });
  });
});

describe('currencies', () => {
  it('knows the codes in use and nothing else', () => {
    expect(CURRENCY_CODES.length).toBeGreaterThan(140);
    expect(new Set(CURRENCY_CODES).size).toBe(CURRENCY_CODES.length);
    for (const code of ['AED', 'INR', 'USD', 'EUR', 'GBP', 'SAR', 'QAR'])
      expect(isKnownCurrency(code)).toBe(true);
    for (const code of ['aed', 'XXX', 'RS', 'DHS', '']) expect(isKnownCurrency(code)).toBe(false);
  });
});

describe('convertPeriod', () => {
  it('multiplies month to year and divides year to month', () => {
    expect(convertPeriod(aed15k, 'year')).toEqual({ ...aed15k, amount: 180000, period: 'year' });
    expect(convertPeriod(inrRange, 'month')).toEqual({
      ...inrRange,
      min: 150000,
      max: 183333.33,
      period: 'month',
    });
    expect(convertPeriod({ ...aed15k, amount: 100000, period: 'year' }, 'month')).toMatchObject({
      amount: 8333.33,
    });
  });

  it('returns the same money for the same period', () => {
    expect(convertPeriod(aed15k, 'month')).toBe(aed15k);
  });

  it.each<[PayPeriod, PayPeriod]>([
    ['hour', 'month'],
    ['hour', 'year'],
    ['day', 'month'],
    ['week', 'month'],
    ['week', 'year'],
    ['month', 'hour'],
    ['month', 'week'],
    ['year', 'day'],
    ['day', 'week'],
  ])('refuses %s -> %s', (from, to) => {
    expect(convertPeriod({ ...aed15k, period: from }, to)).toBeNull();
    expect(convertPeriodAmount(100, from, to)).toBeNull();
    expect(canConvertPeriod(from, to)).toBe(false);
  });

  it('never touches currency, basis or component', () => {
    expect(convertPeriod(aed15k, 'year')).toMatchObject({
      currency: 'AED',
      basis: 'gross',
      component: 'base',
    });
    expect(canConvertPeriod('month', 'year')).toBe(true);
    expect(canConvertPeriod('year', 'month')).toBe(true);
    expect(canConvertPeriod('week', 'week')).toBe(true);
  });
});

describe('scales', () => {
  it.each([
    ['unit', 1],
    ['thousand', 1_000],
    ['lakh', 100_000],
    ['million', 1_000_000],
    ['crore', 10_000_000],
  ] as const)('scaleFactor(%s) = %i', (scale, factor) => {
    expect(scaleFactor(scale)).toBe(factor);
  });

  it('prints a number in a scale and back', () => {
    expect(toScaledNumber(1_800_000, 'lakh')).toBe(18);
    expect(toScaledNumber(1_850_000, 'lakh')).toBe(18.5);
    expect(toScaledNumber(15000, 'thousand')).toBe(15);
    expect(toScaledNumber(15000, 'unit')).toBe(15000);
    expect(toScaledNumber(25_000_000, 'crore')).toBe(2.5);
    expect(toScaledNumber(1_234_567, 'million')).toBe(1.234567);
    expect(fromScaledNumber(18, 'lakh')).toBe(1_800_000);
    expect(fromScaledNumber(1.1, 'lakh')).toBe(110_000);
    expect(fromScaledNumber(2.5, 'crore')).toBe(25_000_000);
  });
});

describe('formatMoney', () => {
  it('always shows currency, period, basis and component', () => {
    expect(formatMoney(aed15k)).toBe('AED 15,000 per month (gross, base pay)');
    expect(formatMoney(inrRange)).toBe('INR 1,800,000 - 2,200,000 per year (gross, total compensation)');
    expect(formatMoney({ ...aed15k, amount: 62.5, period: 'hour', basis: 'net' })).toBe(
      'AED 62.5 per hour (net, base pay)',
    );
  });

  it('groups digits for the locale', () => {
    expect(formatMoney(inrRange, 'en-IN')).toBe(
      'INR 18,00,000 - 22,00,000 per year (gross, total compensation)',
    );
    expect(formatAmount(1234.567)).toBe('1,234.57');
  });
});

describe('moneyOverlapsOrExceeds', () => {
  const posting = (
    min: number | null,
    max: number | null,
    currency: string | null = 'AED',
    period: PayPeriod | null = 'month',
  ) => ({
    min,
    max,
    currency,
    period,
  });
  const range: Money = { ...aed15k, type: 'range', min: 14000, max: 18000 };

  it.each<[string, Money, ReturnType<typeof posting>, boolean | null]>([
    ['posting above the expectation', aed15k, posting(16000, 20000), true],
    ['posting range containing it', aed15k, posting(12000, 16000), true],
    ['posting topping out exactly at it', aed15k, posting(10000, 15000), true],
    ['posting below it', aed15k, posting(10000, 14999), false],
    ['single posted maximum below', aed15k, posting(null, 12000), false],
    ['single posted maximum above', aed15k, posting(null, 18000), true],
    ['posted minimum above', aed15k, posting(16000, null), true],
    ['posted minimum below: ceiling unknown', aed15k, posting(12000, null), null],
    ['ranges overlapping', range, posting(10000, 14000), true],
    ['ranges not overlapping', range, posting(9000, 13999), false],
    ['no figures', aed15k, posting(null, null), null],
    ['other currency', aed15k, posting(16000, 20000, 'USD'), null],
    ['no currency', aed15k, posting(16000, 20000, null), null],
    ['no period', aed15k, posting(16000, 20000, 'AED', null), null],
    ['yearly posting without conversion', aed15k, posting(200000, 240000, 'AED', 'year'), null],
  ])('%s', (_name, expected, pay, result) => {
    expect(moneyOverlapsOrExceeds(expected, pay)).toBe(result);
  });

  it('converts month <-> year only when allowed', () => {
    const allow = { allowPeriodConversion: true };
    expect(moneyOverlapsOrExceeds(aed15k, posting(200000, 240000, 'AED', 'year'), allow)).toBe(true);
    expect(moneyOverlapsOrExceeds(aed15k, posting(100000, 170000, 'AED', 'year'), allow)).toBe(false);
    expect(moneyOverlapsOrExceeds(inrRange, posting(160000, 200000, 'INR', 'month'), allow)).toBe(true);
    expect(moneyOverlapsOrExceeds(aed15k, posting(100, 200, 'AED', 'hour'), allow)).toBeNull();
  });

  it('uses the bottom of a range as the floor', () => {
    expect(moneyFloor(aed15k)).toBe(15000);
    expect(moneyFloor(range)).toBe(14000);
  });
});
