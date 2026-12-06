// Display text for the values the Find Jobs screen shows. Every map is keyed by a contracts union
// type, so a new enum value fails the typecheck here instead of rendering as a raw code.
// Type-only imports: the screen bundles no runtime enum table.
import type {
  ApplicationStatus,
  CoverageState,
  EmploymentType,
  JobStatus,
  MatchResult,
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
    value: 'all',
    label: 'All jobs',
    hint: 'Easy apply and company sites.',
  },
  {
    value: 'easy_onsite',
    label: 'Easy apply only',
    hint: 'You apply on the same site that shows the job.',
  },
];

/** How you apply, in plain words. Unknown gets no chip on the card. */
export const ROUTE_TYPE_LABEL: Readonly<Record<RouteType, { label: string; tone: Tone }>> = {
  native: { label: 'Easy apply', tone: 'info' },
  external: { label: 'Company site', tone: 'neutral' },
  unknown: { label: 'Not sure how to apply', tone: 'warning' },
};

/** Where we learned how you apply. A note of your own never lets anything be sent for you. */
export const ROUTE_ORIGIN_LABEL: Readonly<Record<RouteEvidenceSource, string>> = {
  source_metadata: 'the job listing',
  user_label: 'your own note',
  integration_verified: 'a checked link with the employer',
  none: 'nothing yet',
};

export const MATCH_CLASS_LABEL: Readonly<Record<MatchClass, { label: string; tone: Tone }>> = {
  ready: { label: 'Good to go', tone: 'success' },
  needs_review: { label: 'Check first', tone: 'warning' },
  excluded: { label: 'Not a fit', tone: 'danger' },
};

export const COVERAGE_LABEL: Readonly<Record<CoverageState, { label: string; tone: Tone }>> = {
  fresh: { label: 'Up to date', tone: 'success' },
  stale: { label: 'A bit old', tone: 'warning' },
  failed: { label: 'Not working', tone: 'danger' },
  never: { label: 'Not checked yet', tone: 'neutral' },
};

export const JOB_STATUS_LABEL: Readonly<Record<JobStatus, { label: string; tone: Tone } | null>> = {
  active: null,
  stale: { label: 'May be old', tone: 'warning' },
  expired: { label: 'Closed', tone: 'danger' },
};

export const APPLICATION_STATUS_LABEL: Readonly<Record<ApplicationStatus, string>> = {
  discovered: 'Found',
  shortlisted: 'Saved',
  draft_ready: 'Ready to apply',
  needs_review: 'Waiting for you',
  queued: 'Waiting to be sent',
  submitting: 'Being sent',
  submitted: 'Applied',
  submitted_manual: 'You applied',
  skipped: 'Skipped',
  failed_retryable: 'Not sent yet, trying again',
  failed_final: 'Not sent',
  unknown_outcome: 'Not sure it was sent',
};

export const SEARCH_STATUS_LABEL: Readonly<Record<SearchRunStatus, string>> = {
  queued: 'Getting ready',
  running: 'Looking for jobs',
  completed: 'Search finished',
  partial: 'Search finished, some sites missing',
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

/** "Dubai, United Arab Emirates" or "Anywhere in India": short enough for a chip. */
export function shortLocation(location: TargetLocation): string {
  const country = countryName(location.country) ?? location.country;
  return location.city === null ? `Anywhere in ${country}` : `${location.city}, ${country}`;
}

export type MatchTier = 'great' | 'good' | 'fair' | 'low';

/** The colour and words of the match badge, from the score (0 to 100) and the server's group. */
export function matchTier(score: number, classification: MatchClass): { tier: MatchTier; label: string } {
  if (classification === 'excluded') return { tier: 'low', label: 'Not a fit' };
  if (score >= 80) return { tier: 'great', label: 'Great match' };
  if (score >= 60) return { tier: 'good', label: 'Good match' };
  return { tier: 'fair', label: 'Fair match' };
}

/** "82.5" -> "83%". */
export function scorePercent(score: number): string {
  const whole = Math.round(Math.min(100, Math.max(0, score)));
  return `${formatNumber(whole)}%`;
}

/** The match signals that can give a reason chip. */
type ChipSignal = 'skills' | 'location' | 'experience';

/**
 * Two or three short words that say why a job fits ("Fortinet", "Dubai", "5+ years"), read from
 * what the match found. Read defensively: the client does not validate the signals.
 */
export function reasonChips(match: MatchResult, max = 3): string[] {
  const signals: unknown = (match as { signals?: unknown }).signals;
  if (typeof signals !== 'object' || signals === null) return [];
  const take = (key: ChipSignal, count: number): string[] => {
    const signal: unknown = (signals as Record<string, unknown>)[key];
    if (typeof signal !== 'object' || signal === null) return [];
    const matched: unknown = (signal as { matched?: unknown }).matched;
    if (!Array.isArray(matched)) return [];
    return matched
      .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
      .map((entry) => entry.trim().replace(/\byears\b/u, 'yrs'))
      .filter((entry) => entry.length <= 28)
      .slice(0, count);
  };
  const chips = [...take('skills', 2), ...take('location', 1), ...take('experience', 1)];
  return [...new Set(chips)].slice(0, max);
}

const AVATAR_TONES = ['violet', 'teal', 'amber', 'sky'] as const;
export type AvatarTone = (typeof AVATAR_TONES)[number];

/** A stable colour per company, so the same employer always looks the same. */
export function companyTone(company: string): AvatarTone {
  let hash = 0;
  for (const char of company) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? 'violet';
}

/** The first letter of the company, for its round badge. */
export function companyInitial(company: string): string {
  const first = company.trim().match(/\p{L}|\p{N}/u)?.[0];
  return first === undefined ? '?' : first.toLocaleUpperCase();
}
