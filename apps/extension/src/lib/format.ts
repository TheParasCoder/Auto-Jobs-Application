// Numbers, money and dates through Intl with the browser locale. Currency CODES are always shown
// (never a bare symbol: "$" is ambiguous) and amounts are never converted between currencies.

type DateInput = string | number | Date;

const toDate = (value: DateInput): Date | null => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export function formatNumber(value: number, locale?: string): string {
  return new Intl.NumberFormat(locale).format(value);
}

/** "AED 15,000" / "15.000 AED" depending on the locale; the ISO code is always present. */
export function formatMoney(amount: number, currency: string, locale?: string): string {
  const code = currency.toUpperCase();
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      currencyDisplay: 'code',
      maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);
  } catch {
    // Not an ISO 4217 code Intl knows: still show the amount with the code as given.
    return `${code} ${formatNumber(amount, locale)}`;
  }
}

export function formatMoneyRange(min: number, max: number, currency: string, locale?: string): string {
  return min === max
    ? formatMoney(min, currency, locale)
    : `${formatMoney(min, currency, locale)} – ${formatMoney(max, currency, locale)}`;
}

export function formatPercent(fraction: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }).format(fraction);
}

export function formatDate(value: DateInput, locale?: string): string {
  const date = toDate(value);
  return date === null ? '' : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(date);
}

export function formatDateTime(value: DateInput, locale?: string): string {
  const date = toDate(value);
  return date === null
    ? ''
    : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

const RELATIVE_STEPS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 60 * 60_000],
  ['month', 30 * 24 * 60 * 60_000],
  ['day', 24 * 60 * 60_000],
  ['hour', 60 * 60_000],
  ['minute', 60_000],
];

/** "3 hours ago", "in 2 days". `now` is a parameter so callers (and tests) control the clock. */
export function formatRelativeTime(value: DateInput, now: DateInput, locale?: string): string {
  const date = toDate(value);
  const reference = toDate(now);
  if (date === null || reference === null) return '';
  const difference = date.getTime() - reference.getTime();
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(difference) >= size) return formatter.format(Math.round(difference / size), unit);
  }
  return formatter.format(0, 'minute');
}

export function formatBytes(bytes: number, locale?: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
  let value = Math.max(0, bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit',
    unit: units[index] ?? 'byte',
    unitDisplay: index === 0 ? 'long' : 'short',
    maximumFractionDigits: value < 10 && index > 0 ? 1 : 0,
  }).format(value);
}

/** Experience and notice periods: "2 years 3 months". */
export function formatMonths(totalMonths: number, locale?: string): string {
  const months = Math.max(0, Math.round(totalMonths));
  const unit = (value: number, name: 'year' | 'month'): string =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'long' }).format(value);
  const years = Math.floor(months / 12);
  const rest = months % 12;
  if (years === 0) return unit(rest, 'month');
  return rest === 0 ? unit(years, 'year') : `${unit(years, 'year')} ${unit(rest, 'month')}`;
}
