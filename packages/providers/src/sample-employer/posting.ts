import {
  EMPLOYMENT_TYPES,
  MAX_COMPANY_NAME,
  MAX_ID_LENGTH,
  MAX_JOB_TITLE,
  PAY_PERIODS,
  PostingSchema,
  WORK_MODES,
} from '@jaa/contracts';
import type { Posting, RouteInfo } from '@jaa/contracts';
import {
  assessUrl,
  countryCodeOf,
  countryName,
  isCountryCode,
  normalizeWhitespace,
  truncate,
} from '@jaa/domain';

import { cleanPlainText } from '../normalize/html-to-text';
import { joinLocations, normalizeCompensation } from '../normalize/posting';
import { postingRevision } from '../normalize/revision';
import { parseTimestamp } from '../normalize/time';
import type { BoardRef } from '../types';
import type { SampleEmployerJobItem } from './schema';

/**
 * Every open job the tenant lists can be applied to through this integration's documented submit
 * endpoint, which is what `integration_verified` means. Whether a submit may actually happen is
 * still decided elsewhere (grant, kill switches, consent); this is only the route evidence, and it
 * must never be read as authorization. The adapter cannot see grants: it stamps this route whenever
 * a tenant key is configured (see `SAMPLE_EMPLOYER_UNVERIFIED_ROUTE` for the other case).
 */
export const SAMPLE_EMPLOYER_ROUTE: RouteInfo = {
  type: 'native',
  evidence: {
    source: 'integration_verified',
    detail: 'The sample employer accepts applications for this job through its documented integration.',
  },
};

/**
 * The route of a job when this deployment holds no tenant key: the application still happens on the
 * employer's own pages, but no submit through the integration is possible, so nothing is verified.
 */
export const SAMPLE_EMPLOYER_UNVERIFIED_ROUTE: RouteInfo = {
  type: 'native',
  evidence: {
    source: 'source_metadata',
    detail: 'The sample employer lists this job; no integration key is configured for it here.',
  },
};

function oneOf<T extends string>(values: readonly T[], value: string | null | undefined): T | null {
  return values.find((entry) => entry === value) ?? null;
}

function locationLabel(job: SampleEmployerJobItem): string | null {
  const stated = normalizeWhitespace(job.location ?? '');
  const city = normalizeWhitespace(job.city ?? '');
  const code = (job.countryCode ?? '').trim().toUpperCase();
  const country = isCountryCode(code) ? countryName(code) : '';
  if (stated === '') return [city, country].filter((part) => part !== '').join(', ') || null;
  // The display text wins; the structured country is added only when the text alone names none.
  return country !== '' && countryCodeOf(stated) === null ? `${stated}, ${country}` : stated;
}

/**
 * Maps one validated listing entry. `'excluded'` = a closed job (not a vacancy any more, not an
 * error); null = an entry that cannot be represented safely (counted as skipped).
 */
export function mapSampleEmployerJob(
  job: SampleEmployerJobItem,
  board: BoardRef,
  options: {
    allowLoopbackHttp: boolean;
    /** false = no tenant key is configured, so the route is not stamped `integration_verified`. Default true. */
    canSubmit?: boolean;
  },
): Posting | 'excluded' | null {
  if (job.status === 'closed') return 'excluded';
  if (job.status !== 'open') return null;

  const links = { allowLoopbackHttp: options.allowLoopbackHttp };
  const original = assessUrl(job.jobUrl, links);
  if (!original.ok) return null;
  const apply = job.applyUrl === null || job.applyUrl === undefined ? null : assessUrl(job.applyUrl, links);

  const title = truncate(normalizeWhitespace(job.title), MAX_JOB_TITLE);
  const company = truncate(
    normalizeWhitespace(job.company?.trim() ? job.company : board.companyName),
    MAX_COMPANY_NAME,
  );
  if (title === '' || company === '') return null;

  const requisition = normalizeWhitespace(job.requisitionId ?? '');
  const pay = job.compensation ?? null;
  const content = {
    provider: 'sample_employer' as const,
    tenant: board.tenant,
    sourceJobId: job.id,
    title,
    company,
    locationText: joinLocations([locationLabel(job)]),
    workMode: oneOf(WORK_MODES, job.workMode),
    employmentType: oneOf(EMPLOYMENT_TYPES, job.employmentType),
    descriptionText: cleanPlainText(job.description ?? ''),
    originalUrl: original.url,
    applyUrl: apply?.ok === true ? apply.url : null,
    requisitionId: requisition === '' || requisition.length > MAX_ID_LENGTH ? null : requisition,
    compensation: normalizeCompensation(
      pay === null
        ? null
        : { min: pay.min, max: pay.max, currency: pay.currency, period: oneOf(PAY_PERIODS, pay.period) },
    ),
    route: options.canSubmit === false ? SAMPLE_EMPLOYER_UNVERIFIED_ROUTE : SAMPLE_EMPLOYER_ROUTE,
  };
  const parsed = PostingSchema.safeParse({
    ...content,
    publishedAt: parseTimestamp(job.postedAt)?.toISOString() ?? null,
    updatedAt: parseTimestamp(job.updatedAt)?.toISOString() ?? null,
    revision: postingRevision(content),
  });
  return parsed.success ? parsed.data : null;
}
