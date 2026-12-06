// Words for the enumerations of the questionnaire, and the one place that prints money with all of
// its units ("AED 15,000 per month, gross, base").
import type {
  AnswerState,
  EmploymentType,
  PayBasis,
  PayComponent,
  PayPeriod,
  ReusePermission,
  RouteFilter,
  TriState,
  WorkMode,
} from '@jaa/contracts/enums';
import type { Money } from '@jaa/contracts';
import { formatMoney, formatMoneyRange, formatNumber } from '../../lib/format';
import { placeName, countryName } from './countries';

export const TRI_STATE_LABELS: Readonly<Record<TriState, string>> = {
  yes: 'Yes',
  no: 'No',
  conditional: 'It depends',
  prefer_not_to_say: 'Prefer not to say',
  unknown: 'Not sure yet',
};

export const ANSWER_STATE_LABELS: Readonly<Record<AnswerState, string>> = {
  answered: 'Give an answer',
  prefer_not_to_say: 'Prefer not to say',
  unknown: 'Not sure yet',
};

export const WORK_MODE_LABELS: Readonly<Record<WorkMode, string>> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'On-site',
};

export const EMPLOYMENT_TYPE_LABELS: Readonly<Record<EmploymentType, string>> = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  temporary: 'Temporary',
  internship: 'Internship',
  freelance: 'Freelance',
};

export const PAY_PERIOD_LABELS: Readonly<Record<PayPeriod, string>> = {
  hour: 'per hour',
  day: 'per day',
  week: 'per week',
  month: 'per month',
  year: 'per year',
};

export const PAY_BASIS_LABELS: Readonly<Record<PayBasis, string>> = {
  gross: 'before tax (gross)',
  net: 'after tax (net)',
};

export const PAY_COMPONENT_LABELS: Readonly<Record<PayComponent, string>> = {
  base: 'base pay only',
  total: 'total package',
};

export const REUSE_LABELS: Readonly<Record<ReusePermission, string>> = {
  always: 'Use it without asking',
  ask_each_time: 'Ask me each time',
  never: 'Never use it again',
};

export const ROUTE_FILTER_LABELS: Readonly<Record<RouteFilter, { label: string; hint: string }>> = {
  easy_onsite: {
    label: 'Only easy jobs',
    hint: 'Jobs you apply to on the same site. Others are hidden.',
  },
  all: {
    label: 'All jobs',
    hint: 'Also jobs where you apply on the company website.',
  },
};

/** "AED per month, gross, base": the units alone, for the label next to an amount input. */
export function unitSummary(units: {
  currency: string;
  period: PayPeriod | '';
  basis: PayBasis | '';
  component: PayComponent | '';
}): string {
  const parts = [
    `${units.currency === '' ? 'currency not set' : units.currency} ${
      units.period === '' ? '(period not set)' : PAY_PERIOD_LABELS[units.period]
    }`,
    units.basis === '' ? 'gross or net not set' : units.basis,
    units.component === '' ? 'base or total not set' : units.component,
  ];
  return parts.join(', ');
}

// Currencies whose yearly figures are commonly quoted in lakh (1 lakh = 100,000). Data, not logic.
const LAKH_QUOTED = new Set(['INR', 'PKR', 'BDT', 'NPR', 'LKR']);
const LAKH = 100_000;

function lakh(value: number): string {
  return formatNumber(Math.round((value / LAKH) * 100) / 100);
}

/** " (18 LPA)" for a yearly amount in a lakh-quoted currency, otherwise "". */
export function scaleHint(money: Money): string {
  if (money.period !== 'year' || !LAKH_QUOTED.has(money.currency)) return '';
  if (money.type === 'amount') return money.amount >= LAKH ? ` (${lakh(money.amount)} LPA)` : '';
  return money.min >= LAKH ? ` (${lakh(money.min)}–${lakh(money.max)} LPA)` : '';
}

/** "INR 1,800,000 per year (18 LPA), gross, total". The currency code is always part of it. */
export function describeMoney(money: Money): string {
  const figure =
    money.type === 'amount'
      ? formatMoney(money.amount, money.currency)
      : formatMoneyRange(money.min, money.max, money.currency);
  return `${figure} ${PAY_PERIOD_LABELS[money.period]}${scaleHint(money)}, ${money.basis}, ${money.component}`;
}

/** Where an open questionnaire item is answered on the "Your job wishes" step. */
export type WishSection =
  | 'titles'
  | 'places'
  | 'worktype'
  | 'pay'
  | 'notice'
  | 'move'
  | 'rights'
  | 'more-experience'
  | 'more-pay'
  | 'more-start';

export interface QuestionnaireItemText {
  label: string;
  section: WishSection;
}

/** Plain words for a questionnaire item id (`work_authorization:AE`, `relocation:AE:Dubai`, ...). */
export function questionnaireItemText(id: string): QuestionnaireItemText {
  const [kind = '', country, ...cityParts] = id.split(':');
  const city = cityParts.length === 0 ? null : cityParts.join(':');
  const where = country === undefined ? null : placeName({ country, city });
  switch (kind) {
    case 'target_titles':
      return { label: 'The job you want', section: 'titles' };
    case 'target_locations':
      return { label: 'Where you want to work', section: 'places' };
    case 'work_modes':
      return { label: 'Remote, hybrid or on-site', section: 'worktype' };
    case 'employment_types':
      return { label: 'Full-time, part-time or other', section: 'worktype' };
    case 'relocation':
      return where === null
        ? { label: 'Whether you would move for a job', section: 'move' }
        : { label: `Moving to ${where}`, section: 'move' };
    case 'experience_total':
      return { label: 'Your total work experience', section: 'more-experience' };
    case 'compensation_expected':
      return { label: 'Expected salary', section: 'pay' };
    case 'compensation_current':
      return { label: 'Current salary', section: 'more-pay' };
    case 'notice_period':
      return { label: 'Notice period', section: 'notice' };
    case 'earliest_start':
      return { label: 'When you can start', section: 'more-start' };
    case 'work_authorization':
      return {
        label: `Can you work in ${country === undefined ? 'this country' : countryName(country)}?`,
        section: 'rights',
      };
    case 'sponsorship_required':
      return {
        label: `Visa needs for ${country === undefined ? 'this country' : countryName(country)}`,
        section: 'rights',
      };
    default:
      return { label: id, section: 'titles' };
  }
}
