import type { Money, PayPeriod, PayScale } from '@jaa/contracts';
import { PAY_SCALE_FACTOR } from '@jaa/contracts/enums';

/** Removes binary floating point noise without changing a value people would type. */
function tidy(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/** True when `from` can be turned into `to`: the same period, or month <-> year. */
export function canConvertPeriod(from: PayPeriod, to: PayPeriod): boolean {
  return from === to || (from === 'month' && to === 'year') || (from === 'year' && to === 'month');
}

/** Converts one number between periods (x12 / ÷12, two decimals). Null for any other pair. */
export function convertPeriodAmount(amount: number, from: PayPeriod, to: PayPeriod): number | null {
  if (from === to) return amount;
  if (from === 'month' && to === 'year') return tidy(amount * 12, 2);
  if (from === 'year' && to === 'month') return tidy(amount / 12, 2);
  return null;
}

/**
 * Converts money to another pay period. Only month <-> year exists (x12 / ÷12); hour, day and week
 * are never converted because that would need assumptions about working time. Returns null when
 * the conversion is not allowed. Currency, basis and component are never changed.
 */
export function convertPeriod(money: Money, to: PayPeriod): Money | null {
  if (money.period === to) return money;
  if (!canConvertPeriod(money.period, to)) return null;
  if (money.type === 'amount') {
    const amount = convertPeriodAmount(money.amount, money.period, to);
    return amount === null ? null : { ...money, amount, period: to };
  }
  const min = convertPeriodAmount(money.min, money.period, to);
  const max = convertPeriodAmount(money.max, money.period, to);
  return min === null || max === null ? null : { ...money, min, max, period: to };
}

/** What one unit of a display scale is worth: thousand = 1e3, lakh = 1e5, million = 1e6, crore = 1e7. */
export function scaleFactor(scale: PayScale): number {
  return PAY_SCALE_FACTOR[scale];
}

/** A major-unit amount as the number printed in a scale: 1,800,000 in lakh is 18. */
export function toScaledNumber(amount: number, scale: PayScale): number {
  return tidy(amount / scaleFactor(scale), 6);
}

/** The inverse of `toScaledNumber`: 18 lakh is 1,800,000. */
export function fromScaledNumber(value: number, scale: PayScale): number {
  return tidy(value * scaleFactor(scale), 2);
}
