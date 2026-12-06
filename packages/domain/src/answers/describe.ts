import type { AnswerKey, AnswerRecord, TriState } from '@jaa/contracts';

import { formatMonths, monthsToYears } from '../experience/format';
import { countryName, isCountryCode } from '../location/countries';
import { formatMoney } from '../money/format';
import { skillLabel } from '../skills/find';

const KEY_LABELS: Readonly<Record<AnswerKey, string>> = {
  relocation: 'Relocation',
  'compensation.expected': 'Expected compensation',
  'compensation.current': 'Current compensation',
  notice_period: 'Notice period',
  earliest_start: 'Earliest start',
  'experience.total': 'Total experience',
  'experience.skill': 'Experience',
  work_authorization: 'Work authorization',
  sponsorship_required: 'Sponsorship required',
  custom: 'Saved answer',
};

const TRI_STATE_TEXT: Readonly<Record<TriState, string>> = {
  yes: 'Yes',
  no: 'No',
  conditional: 'Depends',
  prefer_not_to_say: 'Prefer not to say',
  unknown: 'Not sure',
};

export function answerKeyLabel(key: AnswerKey): string {
  return KEY_LABELS[key];
}

export function triStateText(value: TriState): string {
  return TRI_STATE_TEXT[value];
}

function countryText(code: string): string {
  return isCountryCode(code) ? countryName(code) : code;
}

/** "2.5 years (30 months)": both units, so the figure cannot be misread. */
export function describeMonths(months: number): string {
  const years = monthsToYears(months);
  return `${years} ${years === 1 ? 'year' : 'years'} (${months} ${months === 1 ? 'month' : 'months'})`;
}

/** What the answer is about, e.g. "Relocation: Dubai, United Arab Emirates" or "Experience: Fortinet". */
export function describeAnswerLabel(record: AnswerRecord): string {
  const base = KEY_LABELS[record.key];
  switch (record.key) {
    case 'relocation': {
      const country = countryText(record.scope.country);
      return `${base}: ${record.scope.city === undefined ? country : `${record.scope.city}, ${country}`}`;
    }
    case 'compensation.expected':
    case 'compensation.current':
      return record.scope.country === undefined ? base : `${base} (${countryText(record.scope.country)})`;
    case 'experience.skill':
      return `${base}: ${skillLabel(record.scope.skillId)}`;
    case 'work_authorization':
    case 'sponsorship_required':
      return `${base} (${countryText(record.scope.country)})`;
    case 'notice_period':
    case 'earliest_start':
    case 'experience.total':
    case 'custom':
      return base;
  }
}

/** The answer as copy-ready text. A withheld or unknown answer says so; nothing is invented. */
export function describeAnswerValue(record: AnswerRecord): string {
  if (record.state === 'prefer_not_to_say') return TRI_STATE_TEXT.prefer_not_to_say;
  if (record.state === 'unknown' || record.value === null) return TRI_STATE_TEXT.unknown;
  switch (record.key) {
    case 'relocation': {
      const text = TRI_STATE_TEXT[record.value.answer];
      const conditions = record.value.conditions?.trim() ?? '';
      return conditions === '' ? text : `${text}: ${conditions}`;
    }
    case 'compensation.expected':
    case 'compensation.current':
      return formatMoney(record.value.money);
    case 'notice_period':
      return record.value.days === 0 ? 'Available immediately' : `${record.value.days} days`;
    case 'earliest_start':
      return 'date' in record.value ? record.value.date : 'After the notice period';
    case 'experience.total':
      return formatMonths(record.value.months);
    case 'experience.skill':
      return describeMonths(record.value.months);
    case 'work_authorization': {
      const text = TRI_STATE_TEXT[record.value.answer];
      const detail = record.value.detail?.trim() ?? '';
      return detail === '' ? text : `${text}: ${detail}`;
    }
    case 'sponsorship_required':
      return TRI_STATE_TEXT[record.value.answer];
    case 'custom':
      return record.value.text;
  }
}

export interface AnswerDescription {
  label: string;
  display: string;
}

export function describeAnswer(record: AnswerRecord): AnswerDescription {
  return { label: describeAnswerLabel(record), display: describeAnswerValue(record) };
}

/** Preference-grade answers: they power search and ranking and are never sent as an attestation. */
export function isPreferenceGradeKey(key: AnswerKey): key is 'work_authorization' | 'sponsorship_required' {
  return key === 'work_authorization' || key === 'sponsorship_required';
}
