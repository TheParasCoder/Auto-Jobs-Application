// date, then optionally a time (seconds and a fraction optional) and an offset (`Z`, `+05:30`, `+0530`, `+05`).
const ISO_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)? ?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/i;

/** 9999-12-31T23:59:59.999Z: the last instant that still prints as a four-digit year. */
const MAX_EPOCH_MS = 253_402_300_799_999;

// Also false for NaN. A posting date before 1970 or after 9999 is noise, and would not print as ISO.
const inRange = (ms: number): boolean => ms >= 0 && ms <= MAX_EPOCH_MS;

function offsetOf(zone: string | undefined): string {
  if (zone === undefined || zone.toUpperCase() === 'Z') return 'Z';
  const digits = zone.replace(':', '');
  return `${digits.slice(0, 3)}:${digits.slice(3).padEnd(2, '0')}`;
}

/**
 * A provider timestamp as a Date; null when it is absent or unusable. A timestamp only ever fills
 * an optional field, so this is deliberately forgiving about the spelling and never throws:
 * - a string in ISO-8601 shape with any offset spelling (`-05:00`, `-0500`, `-05`, `Z`); without an
 *   offset, or with a date only, it is read as UTC so the result does not depend on the machine;
 * - a number as epoch milliseconds (Lever).
 * Only instants from 1970 up to the year 9999 are kept.
 * Anything else (free text, a bare number in a string, another type) is null rather than a guess.
 */
export function parseTimestamp(value: unknown): Date | null {
  if (typeof value === 'number') {
    return inRange(value) ? new Date(Math.trunc(value)) : null;
  }
  if (typeof value !== 'string') return null;
  const match = ISO_TIMESTAMP.exec(value.trim());
  if (match === null) return null;
  const [, day, minutes, seconds, fraction, zone] = match;
  const time = `${minutes ?? '00:00'}:${seconds ?? '00'}.${(fraction ?? '').slice(0, 3).padEnd(3, '0')}`;
  const date = new Date(`${day}T${time}${offsetOf(zone)}`);
  return inRange(date.getTime()) ? date : null;
}
