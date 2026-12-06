function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** "8 years 7 months", "1 year", "7 months", "0 months". Fractions are floored, negatives are 0. */
export function formatMonths(months: number): string {
  const total = Number.isFinite(months) ? Math.max(0, Math.floor(months)) : 0;
  const years = Math.floor(total / 12);
  const rest = total % 12;
  if (years === 0) return plural(rest, 'month');
  if (rest === 0) return plural(years, 'year');
  return `${plural(years, 'year')} ${plural(rest, 'month')}`;
}

/** Months as years with one decimal (30 -> 2.5), the form most application forms ask for. */
export function monthsToYears(months: number): number {
  return Math.round((months / 12) * 10) / 10;
}
