// Display text for the values the Find Jobs screen shows. Every map is keyed by a contracts union
// type, so a new enum value fails the typecheck here instead of rendering as a raw code.
// Type-only imports: the screen bundles no runtime enum table.
import type {
  ApplicationStatus,
  CoverageState,
  EmploymentType,
  JobStatus,
  MatchClass,
  PayPeriod,
  PostingCompensation,
  RouteEvidenceSource,
  RouteFilter,
  RouteType,
  SearchRunStatus,
  TargetLocation,
  WorkMode,
} from '@jaa/contracts';
import type { Tone } from '../../components';
import { formatMoney, formatMoneyRange, formatNumber } from '../../lib/format';

// Mirrors of the contracts limits the forms enforce before sending (the server stays authoritative).
export const MAX_TITLE_LENGTH = 300;
export const MAX_COMPANY_LENGTH = 200;
export const MAX_LOCATION_LENGTH = 300;
export const MAX_DESCRIPTION_LENGTH = 20_000;
export const MAX_URL_LENGTH = 2048;
export const MAX_CITY_LENGTH = 120;
export const MAX_SEARCH_TITLES = 20;
export const MAX_SEARCH_LOCATIONS = 20;

export const ROUTE_FILTER_OPTIONS: readonly { value: RouteFilter; label: string; hint: string }[] = [
  {
    value: 'easy_onsite',
    label: 'Easy / on-site only',
    hint: 'Only jobs where you apply on the site that lists the job.',
  },
  {
    value: 'all',
    label: 'All application types',
    hint: 'Also jobs that send you to a company site, and jobs where this is not known.',
  },
];

export const ROUTE_TYPE_LABEL: Readonly<Record<RouteType, { label: string; tone: Tone }>> = {
  native: { label: 'Easy / on-site', tone: 'info' },
  external: { label: 'Company site', tone: 'neutral' },
  unknown: { label: 'Application type unknown', tone: 'warning' },
};

/** Where the route information comes from. A user label never allows automatic submission. */
export const ROUTE_ORIGIN_LABEL: Readonly<Record<RouteEvidenceSource, string>> = {
  source_metadata: 'job feed data',
  user_label: 'your own label',
  integration_verified: 'verified integration',
  none: 'no evidence',
};

export const MATCH_CLASS_LABEL: Readonly<Record<MatchClass, { label: string; tone: Tone }>> = {
  ready: { label: 'Ready', tone: 'success' },
  needs_review: { label: 'Needs review', tone: 'warning' },
  excluded: { label: 'Excluded', tone: 'danger' },
};

export const COVERAGE_LABEL: Readonly<Record<CoverageState, { label: string; tone: Tone }>> = {
  fresh: { label: 'Up to date', tone: 'success' },
  stale: { label: 'Out of date', tone: 'warning' },
  failed: { label: 'Update failed', tone: 'danger' },
  never: { label: 'Never updated', tone: 'neutral' },
};

export const JOB_STATUS_LABEL: Readonly<Record<JobStatus, { label: string; tone: Tone } | null>> = {
  active: null,
  stale: { label: 'Posting may be out of date', tone: 'warning' },
  expired: { label: 'Posting expired', tone: 'danger' },
};

export const APPLICATION_STATUS_LABEL: Readonly<Record<ApplicationStatus, string>> = {
  discovered: 'Found',
  shortlisted: 'Saved',
  draft_ready: 'Ready to apply',
  needs_review: 'Needs your review',
  queued: 'Queued for Auto Apply',
  submitting: 'Being submitted',
  submitted: 'Confirmed submitted',
  submitted_manual: 'Submitted manually (your report)',
  skipped: 'Skipped',
  failed_retryable: 'Failed, will be retried',
  failed_final: 'Failed',
  unknown_outcome: 'Outcome unknown',
};

export const SEARCH_STATUS_LABEL: Readonly<Record<SearchRunStatus, string>> = {
  queued: 'Search queued',
  running: 'Search running',
  completed: 'Search finished',
  partial: 'Search finished with some sources missing',
  failed: 'Search failed',
};

export const WORK_MODE_LABEL: Readonly<Record<WorkMode, string>> = {
  remote: 'Remote',
  hybrid: 'Hybrid',
  onsite: 'On-site',
};

export const EMPLOYMENT_TYPE_LABEL: Readonly<Record<EmploymentType, string>> = {
  full_time: 'Full-time',
  part_time: 'Part-time',
  contract: 'Contract',
  temporary: 'Temporary',
  internship: 'Internship',
  freelance: 'Freelance',
};

const PAY_PERIOD_LABEL: Readonly<Record<PayPeriod, string>> = {
  hour: 'per hour',
  day: 'per day',
  week: 'per week',
  month: 'per month',
  year: 'per year',
};

export const isActiveRun = (status: SearchRunStatus): boolean => status === 'queued' || status === 'running';

/** A run whose results can be listed. */
export const hasResults = (status: SearchRunStatus): boolean =>
  status === 'completed' || status === 'partial';

// Two-letter codes the display-name data knows that are not countries (unknown region, unions, test regions).
const NOT_A_COUNTRY: readonly string[] = ['ZZ', 'EU', 'EZ', 'UN', 'QO', 'XA', 'XB'];

/** The name of an ISO 3166-1 alpha-2 code in the browser language, or null when it is not a country. */
export function countryName(code: string): string | null {
  if (!/^[A-Z]{2}$/.test(code) || NOT_A_COUNTRY.includes(code)) return null;
  try {
    const name = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'none' }).of(code);
    return name === undefined || name === code ? null : name;
  } catch {
    return null;
  }
}

export function formatLocation(location: TargetLocation): string {
  const country = countryName(location.country);
  const place = country === null ? location.country : `${country} (${location.country})`;
  return location.city === null ? `Anywhere in ${place}` : `${location.city}, ${place}`;
}

export const sameLocation = (a: TargetLocation, b: TargetLocation): boolean =>
  a.country === b.country && (a.city ?? '').toLowerCase() === (b.city ?? '').toLowerCase();

/**
 * Pay as the posting states it. The currency code is always visible; a missing currency or period
 * is said in words instead of being guessed.
 */
export function formatCompensation(compensation: PostingCompensation | null): string | null {
  if (compensation === null) return null;
  const { min, max, currency, period } = compensation;
  if (min === null && max === null) return null;
  const one = (amount: number): string =>
    currency === null ? formatNumber(amount) : formatMoney(amount, currency);
  let amount: string;
  if (min !== null && max !== null) {
    amount =
      currency === null
        ? min === max
          ? formatNumber(min)
          : `${formatNumber(min)} – ${formatNumber(max)}`
        : formatMoneyRange(min, max, currency);
  } else if (min !== null) amount = `From ${one(min)}`;
  else amount = `Up to ${one(max ?? 0)}`;
  const unit = period === null ? 'period not stated' : PAY_PERIOD_LABEL[period];
  return currency === null ? `${amount} (currency not stated), ${unit}` : `${amount} ${unit}`;
}

/** "82.5": the score keeps its one decimal. */
export function formatScore(score: number): string {
  return new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(
    score,
  );
}
