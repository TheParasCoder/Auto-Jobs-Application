import type { Money, PayPeriod } from '@jaa/contracts';

import { convertPeriodAmount } from './convert';

/** Pay as a posting states it; any part may be missing. */
export interface PostedPay {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: PayPeriod | null;
}

export interface MoneyCompareOptions {
  /** Allow month <-> year conversion of the posting's figures (the candidate's own setting). Default false. */
  allowPeriodConversion?: boolean;
}

/** The lowest figure a candidate's expectation accepts: the amount, or the bottom of the range. */
export function moneyFloor(money: Money): number {
  return money.type === 'amount' ? money.amount : money.min;
}

/**
 * Does the posted pay reach the candidate's expectation? True when the top of the posted range is
 * at or above the candidate's floor (the ranges overlap, or the posting pays more); false when the
 * posting tops out below it. Null when the two cannot be compared honestly: no figures, a missing or
 * different currency (currencies are never converted), a missing period, a period that is not
 * convertible (or conversion not allowed), or only a posted minimum that is below the floor (the
 * real ceiling is unknown).
 */
export function moneyOverlapsOrExceeds(
  candidateExpected: Money,
  postingRange: PostedPay,
  options: MoneyCompareOptions = {},
): boolean | null {
  if (postingRange.currency === null || postingRange.currency !== candidateExpected.currency) return null;
  if (postingRange.period === null) return null;
  if (postingRange.min === null && postingRange.max === null) return null;
  if (postingRange.period !== candidateExpected.period && options.allowPeriodConversion !== true) return null;

  const convert = (value: number | null): number | null =>
    value === null || postingRange.period === null
      ? null
      : convertPeriodAmount(value, postingRange.period, candidateExpected.period);
  const min = convert(postingRange.min);
  const max = convert(postingRange.max);
  if (min === null && max === null) return null;

  const floor = moneyFloor(candidateExpected);
  if (max !== null) return max >= floor;
  if (min !== null && min >= floor) return true;
  return null;
}
