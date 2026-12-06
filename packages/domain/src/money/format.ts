import type { Money, PayBasis, PayComponent, PayPeriod } from '@jaa/contracts';

const PERIOD_LABEL: Readonly<Record<PayPeriod, string>> = {
  hour: 'per hour',
  day: 'per day',
  week: 'per week',
  month: 'per month',
  year: 'per year',
};
const BASIS_LABEL: Readonly<Record<PayBasis, string>> = { gross: 'gross', net: 'net' };
const COMPONENT_LABEL: Readonly<Record<PayComponent, string>> = {
  base: 'base pay',
  total: 'total compensation',
};

/** Groups digits for a locale ("en-IN" gives 18,00,000). At most two decimals, no currency symbol. */
export function formatAmount(amount: number, locale = 'en-US'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(amount);
}

/**
 * Money as text that can never be misread: always the ISO currency code, the period, gross/net and
 * base/total, e.g. "AED 15,000 per month (gross, base pay)" or
 * "INR 1,800,000 - 2,200,000 per year (gross, total compensation)".
 */
export function formatMoney(money: Money, locale = 'en-US'): string {
  const figure =
    money.type === 'amount'
      ? formatAmount(money.amount, locale)
      : `${formatAmount(money.min, locale)} - ${formatAmount(money.max, locale)}`;
  return `${money.currency} ${figure} ${PERIOD_LABEL[money.period]} (${BASIS_LABEL[money.basis]}, ${COMPONENT_LABEL[money.component]})`;
}
