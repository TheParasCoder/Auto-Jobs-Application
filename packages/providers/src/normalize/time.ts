/** A provider timestamp (ISO-8601 with any offset, or epoch milliseconds) as a Date; null when unusable. */
export function parseTimestamp(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
