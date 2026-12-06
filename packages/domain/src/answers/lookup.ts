import type { AnswerKey, AnswerRecord, AnswerRecordOf, AnswerScope } from '@jaa/contracts';

import { canonicalScope } from './scope';

/** An answer whose `expiresAt` has been reached. An unreadable timestamp counts as expired. */
export function isAnswerExpired(record: Pick<AnswerRecord, 'expiresAt'>, now: Date): boolean {
  if (record.expiresAt === null) return false;
  const at = Date.parse(record.expiresAt);
  return Number.isNaN(at) || at <= now.getTime();
}

/** May be reused without asking: an explicit `always`. */
export function isReusable(record: Pick<AnswerRecord, 'reusePermission'>): boolean {
  return record.reusePermission === 'always';
}

/** Approval time as a number: "…10:00:00Z" and "…10:00:00.000Z" are the same instant. Unreadable sorts first. */
function approvedTime(record: AnswerRecord): number {
  const at = Date.parse(record.approvedAt);
  return Number.isNaN(at) ? Number.NEGATIVE_INFINITY : at;
}

function newest<T extends AnswerRecord>(records: readonly T[]): T | null {
  let best: T | null = null;
  for (const record of records) {
    // Later approval wins; the id breaks ties so the result never depends on input order.
    if (
      best === null ||
      approvedTime(record) > approvedTime(best) ||
      (approvedTime(record) === approvedTime(best) && record.id > best.id)
    ) {
      best = record;
    }
  }
  return best;
}

/** All records of one key, typed for that key. */
export function answersOfKey<K extends AnswerKey>(
  answers: readonly AnswerRecord[],
  key: K,
): AnswerRecordOf<K>[] {
  return answers.filter((record): record is AnswerRecordOf<K> => record.key === key);
}

/**
 * The record for exactly this (key, scope), expired or not. Scope matching is exact: a record for a
 * country is not a record for a city in it, and the other way round.
 */
export function findAnswer<K extends AnswerKey>(
  answers: readonly AnswerRecord[],
  key: K,
  scope: AnswerScope,
): AnswerRecordOf<K> | null {
  const wanted = canonicalScope(key, scope);
  return newest(
    answers.filter((r): r is AnswerRecordOf<K> => r.key === key && canonicalScope(key, r.scope) === wanted),
  );
}

/** Like `findAnswer`, but an expired record is treated as absent. */
export function findActiveAnswer<K extends AnswerKey>(
  answers: readonly AnswerRecord[],
  key: K,
  scope: AnswerScope,
  now: Date,
): AnswerRecordOf<K> | null {
  const record = findAnswer(answers, key, scope);
  return record === null || isAnswerExpired(record, now) ? null : record;
}

/**
 * The relocation record that speaks for a destination. A city needs its own record: a "yes" for the
 * country does not approve an unlisted city. Only a country-level "no" also answers for its cities.
 */
export function findRelocationAnswer(
  answers: readonly AnswerRecord[],
  destination: { country: string; city?: string | null },
): AnswerRecordOf<'relocation'> | null {
  const city = destination.city ?? undefined;
  const exact = findAnswer(answers, 'relocation', { country: destination.country, city });
  if (exact !== null || city === undefined) return exact;
  const countryLevel = findAnswer(answers, 'relocation', { country: destination.country });
  if (countryLevel?.state === 'answered' && countryLevel.value?.answer === 'no') return countryLevel;
  return null;
}

export type CompensationKey = 'compensation.expected' | 'compensation.current';
export type CompensationRecord =
  AnswerRecordOf<'compensation.expected'> | AnswerRecordOf<'compensation.current'>;

export interface CompensationLookup {
  record: CompensationRecord;
  /** False when the record was saved for another market than the one asked about. */
  marketMatches: boolean;
}

/**
 * The pay record for a market: the one saved for that country, else the candidate's general one
 * (no country). When neither exists the closest other record is returned with
 * `marketMatches: false` so the caller can explain why it is not reused; it prefers a record in
 * `currency` when given.
 */
export function findCompensationAnswer(
  answers: readonly AnswerRecord[],
  key: CompensationKey,
  market: { country: string | null; currency?: string | null },
): CompensationLookup | null {
  if (market.country !== null) {
    const scoped: CompensationRecord | null = findAnswer(answers, key, { country: market.country });
    if (scoped !== null) return { record: scoped, marketMatches: true };
  }
  const general: CompensationRecord | null = findAnswer(answers, key, {});
  if (general !== null) return { record: general, marketMatches: true };

  const all: CompensationRecord[] = answersOfKey(answers, key);
  const others = all
    .map((record) => ({ record, order: canonicalScope(key, record.scope) }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const sameCurrency = others.find(
    (o) => o.record.state === 'answered' && o.record.value?.money.currency === market.currency,
  );
  const pick = sameCurrency ?? others[0];
  return pick === undefined ? null : { record: pick.record, marketMatches: false };
}
