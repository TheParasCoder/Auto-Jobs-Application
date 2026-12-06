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
  gross: 'gross (before tax)',
  net: 'net (after tax)',
};

export const PAY_COMPONENT_LABELS: Readonly<Record<PayComponent, string>> = {
  base: 'base pay only',
  total: 'total package',
};

export const REUSE_LABELS: Readonly<Record<ReusePermission, string>> = {
  always: 'Reuse it without asking',
  ask_each_time: 'Ask me each time',
  never: 'Never reuse it',
};

export const ROUTE_FILTER_LABELS: Readonly<Record<RouteFilter, { label: string; hint: string }>> = {
  easy_onsite: {
    label: 'Easy / on-site applications only',
    hint: 'Only jobs you can apply to on the site that lists them. Jobs that send you to another site are hidden.',
  },
  all: {
    label: 'All application types',
    hint: 'Also shows jobs that send you to the employer’s own site to apply.',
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

export type QuestionnaireTab = 'targets' | 'answers' | 'rights' | 'rules';

export interface QuestionnaireItemText {
  label: string;
  tab: QuestionnaireTab;
}

/** Plain words for a questionnaire item id (`work_authorization:AE`, `relocation:AE:Dubai`, ...). */
export function questionnaireItemText(id: string): QuestionnaireItemText {
  const [kind = '', country, ...cityParts] = id.split(':');
  const city = cityParts.length === 0 ? null : cityParts.join(':');
  const where = country === undefined ? null : placeName({ country, city });
  switch (kind) {
    case 'target_titles':
      return { label: 'Target job titles, or use the suggestions from your CV', tab: 'targets' };
    case 'target_locations':
      return { label: 'At least one target location', tab: 'targets' };
    case 'work_modes':
      return { label: 'Work modes', tab: 'targets' };
    case 'employment_types':
      return { label: 'Employment types', tab: 'targets' };
    case 'relocation':
      return where === null
        ? { label: 'Whether you would relocate', tab: 'targets' }
        : { label: `Relocation to ${where}`, tab: 'targets' };
    case 'experience_total':
      return { label: 'Confirmed total experience', tab: 'answers' };
    case 'compensation_expected':
      return { label: 'Expected pay', tab: 'answers' };
    case 'compensation_current':
      return { label: 'Current pay', tab: 'answers' };
    case 'notice_period':
      return { label: 'Notice period', tab: 'answers' };
    case 'earliest_start':
      return { label: 'Earliest start', tab: 'answers' };
    case 'work_authorization':
      return {
        label: `Work authorization${country === undefined ? '' : ` for ${countryName(country)}`}`,
        tab: 'rights',
      };
    case 'sponsorship_required':
      return {
        label: `Sponsorship need${country === undefined ? '' : ` for ${countryName(country)}`}`,
        tab: 'rights',
      };
    default:
      return { label: id, tab: 'targets' };
  }
}

export const TAB_LABELS: Readonly<Record<QuestionnaireTab, string>> = {
  targets: 'Job targets',
  answers: 'Experience and pay',
  rights: 'Work rights',
  rules: 'Search rules',
};
