// Pure helpers over the saved answer records: finding the record of a scope, mapping the five-state
// choice to a record, and putting a saved value into words.
import type { AnswerInput, AnswerRecord, AnswerRecordOf, CompensationValue } from '@jaa/contracts';
import type {
  AnswerKey,
  AnswerState,
  PayBasis,
  PayComponent,
  PayPeriod,
  TriState,
} from '@jaa/contracts/enums';
import { formatDate, formatMonths, formatNumber } from '../../lib/format';
import { CURRENCY_CODE } from './countries';
import { ANSWER_STATE_LABELS, describeMoney, TRI_STATE_LABELS } from './labels';

export interface ScopeFilter {
  country?: string | undefined;
  city?: string | undefined;
  skillId?: string | undefined;
}

const same = (a: string | undefined, b: string | undefined): boolean =>
  (a ?? '').toLowerCase() === (b ?? '').toLowerCase();

/** The record for exactly this key and scope (a country record is not a city record). */
export function findRecord<K extends AnswerKey>(
  answers: readonly AnswerRecord[],
  key: K,
  scope: ScopeFilter = {},
): AnswerRecordOf<K> | null {
  const matches = answers.filter((record): record is AnswerRecordOf<K> => {
    if (record.key !== key) return false;
    const recordScope = record.scope as ScopeFilter;
    return (
      same(recordScope.country, scope.country) &&
      same(recordScope.city, scope.city) &&
      (recordScope.skillId ?? '') === (scope.skillId ?? '')
    );
  });
  // The API returns one active record per scope; if it ever returns more, the newest speaks.
  return matches.sort((a, b) => b.approvedAt.localeCompare(a.approvedAt))[0] ?? null;
}

export function recordsOf<K extends AnswerKey>(
  answers: readonly AnswerRecord[],
  key: K,
): AnswerRecordOf<K>[] {
  return answers.filter((record): record is AnswerRecordOf<K> => record.key === key);
}

/** What the five-state control shows for a record: the answer, or the withheld / unsure state. */
export function triChoiceOf(
  record: { state: AnswerState; value: { answer: TriState } | null } | null,
): TriState | null {
  if (record === null) return null;
  if (record.state === 'answered') return record.value?.answer ?? null;
  return record.state;
}

/** "Prefer not to say" and "Not sure yet" are states of the record, not answers inside it. */
export function stateOfTriChoice(choice: TriState): AnswerState {
  return choice === 'prefer_not_to_say' || choice === 'unknown' ? choice : 'answered';
}

export function isExpired(record: Pick<AnswerRecord, 'expiresAt'>, now: number): boolean {
  if (record.expiresAt === null) return false;
  const at = Date.parse(record.expiresAt);
  return Number.isNaN(at) || at <= now;
}

/** A saved answer in words, with every unit spelled out. */
export function describeAnswer(record: AnswerRecord): string {
  if (record.state !== 'answered' || record.value === null) return ANSWER_STATE_LABELS[record.state];
  switch (record.key) {
    case 'relocation': {
      const { answer, conditions } = record.value;
      return conditions === null || conditions === ''
        ? TRI_STATE_LABELS[answer]
        : `${TRI_STATE_LABELS[answer]}: ${conditions}`;
    }
    case 'compensation.expected':
    case 'compensation.current':
      return `${describeMoney(record.value.money)}; ${
        record.value.allowPeriodConversion
          ? 'month and year figures may be converted'
          : 'no month/year conversion'
      }`;
    case 'notice_period':
      return `${formatNumber(record.value.days)} days`;
    case 'earliest_start':
      return 'date' in record.value ? formatDate(record.value.date) : 'When the notice period ends';
    case 'experience.total':
    case 'experience.skill':
      return `${formatMonths(record.value.months)} (${formatNumber(record.value.months)} months)`;
    case 'work_authorization': {
      const { answer, detail } = record.value;
      return detail === null || detail === ''
        ? TRI_STATE_LABELS[answer]
        : `${TRI_STATE_LABELS[answer]}: ${detail}`;
    }
    case 'sponsorship_required':
      return TRI_STATE_LABELS[record.value.answer];
    case 'custom':
      return record.value.text;
    default:
      return '';
  }
}

// --- durations -------------------------------------------------------------------------------

export const MAX_EXPERIENCE_MONTHS = 960;
export const MAX_NOTICE_DAYS = 730;
export const MAX_MONEY_AMOUNT = 1_000_000_000_000;

export interface DurationDraft {
  years: string;
  months: string;
}

export function durationDraft(totalMonths: number | null | undefined): DurationDraft {
  if (totalMonths === null || totalMonths === undefined) return { years: '', months: '' };
  return { years: String(Math.floor(totalMonths / 12)), months: String(totalMonths % 12) };
}

const WHOLE = /^\d{1,4}$/;

/** Total months, or a message. An empty box counts as 0; both empty is "nothing entered". */
export function parseDuration(draft: DurationDraft): { months: number } | { error: string } {
  const years = draft.years.trim();
  const months = draft.months.trim();
  if (years === '' && months === '') return { error: 'Enter years, months, or both.' };
  if ((years !== '' && !WHOLE.test(years)) || (months !== '' && !WHOLE.test(months))) {
    return { error: 'Use whole numbers, for example 6 years and 3 months.' };
  }
  const monthPart = months === '' ? 0 : Number(months);
  if (monthPart > 11) return { error: 'Months must be between 0 and 11. Add full years to the years box.' };
  const total = (years === '' ? 0 : Number(years)) * 12 + monthPart;
  if (total > MAX_EXPERIENCE_MONTHS) return { error: 'That is more than 80 years. Check the numbers.' };
  return { months: total };
}

// --- money -----------------------------------------------------------------------------------

export interface MoneyDraft {
  type: 'amount' | 'range';
  amount: string;
  min: string;
  max: string;
  currency: string;
  period: PayPeriod | '';
  basis: PayBasis | '';
  component: PayComponent | '';
  allowPeriodConversion: boolean;
}

export type MoneyErrors = Partial<
  Record<'amount' | 'min' | 'max' | 'currency' | 'period' | 'basis' | 'component', string>
>;

/** Nothing is assumed: period, gross/net and base/total start empty and must be chosen. */
export function moneyDraft(value: CompensationValue | null, defaultCurrency: string | null): MoneyDraft {
  if (value === null) {
    return {
      type: 'amount',
      amount: '',
      min: '',
      max: '',
      currency: defaultCurrency ?? '',
      period: '',
      basis: '',
      component: '',
      allowPeriodConversion: false,
    };
  }
  const { money } = value;
  return {
    type: money.type,
    amount: money.type === 'amount' ? String(money.amount) : '',
    min: money.type === 'range' ? String(money.min) : '',
    max: money.type === 'range' ? String(money.max) : '',
    currency: money.currency,
    period: money.period,
    basis: money.basis,
    component: money.component,
    allowPeriodConversion: value.allowPeriodConversion,
  };
}

function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= 0 && value <= MAX_MONEY_AMOUNT ? value : null;
}

export function parseMoneyDraft(
  draft: MoneyDraft,
): { ok: true; value: CompensationValue } | { ok: false; errors: MoneyErrors } {
  const errors: MoneyErrors = {};
  const amount = parseAmount(draft.amount);
  const min = parseAmount(draft.min);
  const max = parseAmount(draft.max);
  if (draft.type === 'amount') {
    if (amount === null) errors.amount = 'Enter the amount as a number, without a currency sign.';
  } else {
    if (min === null) errors.min = 'Enter the lowest amount as a number.';
    if (max === null) errors.max = 'Enter the highest amount as a number.';
    if (min !== null && max !== null && min > max) errors.max = 'The highest amount is below the lowest.';
  }
  if (!CURRENCY_CODE.test(draft.currency)) errors.currency = 'Enter the three-letter currency code, e.g. AED.';
  if (draft.period === '') errors.period = 'Choose the pay period.';
  if (draft.basis === '') errors.basis = 'Choose gross or net.';
  if (draft.component === '') errors.component = 'Choose base pay or total package.';
  if (
    Object.keys(errors).length > 0 ||
    draft.period === '' ||
    draft.basis === '' ||
    draft.component === ''
  ) {
    return { ok: false, errors };
  }
  const units = {
    currency: draft.currency,
    period: draft.period,
    basis: draft.basis,
    component: draft.component,
  };
  const money =
    draft.type === 'amount'
      ? { type: 'amount' as const, amount: amount ?? 0, ...units }
      : { type: 'range' as const, min: min ?? 0, max: max ?? 0, ...units };
  return { ok: true, value: { money, allowPeriodConversion: draft.allowPeriodConversion } };
}

/** The reuse part every `answerPut` body carries. */
export interface AnswerCommon {
  reusePermission: AnswerInput['reusePermission'];
  expiresAt: string | null;
}
