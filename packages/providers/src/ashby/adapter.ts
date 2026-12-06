import type { EmploymentType, PayPeriod, Posting, WorkMode } from '@jaa/contracts';
import { detectEmploymentType, detectWorkMode, parseLocation } from '@jaa/domain';

import {
  collectPostings,
  createFeedAdapter,
  discoverError,
  discoverErrorFromOutcome,
  JobsEnvelopeSchema,
  listingResult,
  rawItemId,
  readJsonListing,
} from '../normalize/feed';
import type { FeedAdapterOptions, FeedRun } from '../normalize/feed';
import { cleanPlainText, htmlToText } from '../normalize/html-to-text';
import { buildPosting } from '../normalize/posting';
import type { CompensationDraft } from '../normalize/posting';
import { parseTimestamp } from '../normalize/time';
import type { BoardRef, DiscoverResult, ProviderAdapter } from '../types';
import { AshbyJobSchema } from './schema';
import type { AshbyCompensationComponent, AshbyJob } from './schema';

export const ASHBY_API_ORIGIN = 'https://api.ashbyhq.com';

const EMPLOYMENT_TYPES: Readonly<Record<string, EmploymentType>> = {
  fulltime: 'full_time',
  parttime: 'part_time',
  intern: 'internship',
  internship: 'internship',
  contract: 'contract',
  temporary: 'temporary',
};

const WORK_MODES: Readonly<Record<string, WorkMode>> = {
  onsite: 'onsite',
  remote: 'remote',
  hybrid: 'hybrid',
};

const PERIODS: Readonly<Record<string, PayPeriod>> = {
  YEAR: 'year',
  MONTH: 'month',
  WEEK: 'week',
  DAY: 'day',
  HOUR: 'hour',
};

const lettersOnly = (value: string | null | undefined): string =>
  (value ?? '').toLowerCase().replace(/[^a-z]/g, '');

/** `1 YEAR`, `1 MONTH`, ... A multiple (`2 WEEK`) or `NONE` is not a pay period we can state. */
function payPeriodOf(interval: string | null | undefined): PayPeriod | null {
  const match = /^1\s+(YEAR|MONTH|WEEK|DAY|HOUR)S?$/i.exec(interval?.trim() ?? '');
  return match?.[1] === undefined ? null : (PERIODS[match[1].toUpperCase()] ?? null);
}

function isSalary(component: AshbyCompensationComponent): boolean {
  return (
    lettersOnly(component.compensationType) === 'salary' &&
    (typeof component.minValue === 'number' || typeof component.maxValue === 'number')
  );
}

function compensationOf(job: AshbyJob): CompensationDraft | null {
  // The employer asked for pay not to be shown; the API still sends it.
  if (job.shouldDisplayCompensationOnJobPostings === false) return null;
  const salary =
    job.compensation?.summaryComponents?.find(isSalary) ??
    job.compensation?.compensationTiers?.flatMap((tier) => tier.components ?? []).find(isSalary);
  if (salary === undefined) return null;
  return {
    min: salary.minValue,
    max: salary.maxValue,
    currency: salary.currencyCode,
    period: payPeriodOf(salary.interval),
  };
}

/** A location label, with the address country appended when the label alone names no country we know. */
function withCountry(label: string | null | undefined, country: string | null | undefined): string | null {
  const text = label?.trim() ?? '';
  if (text === '') return null;
  const name = country?.trim() ?? '';
  if (name === '' || text.toLowerCase().includes(name.toLowerCase())) return text;
  return parseLocation(text).country === null ? `${text}, ${name}` : text;
}

const countryOf = (address: AshbyJob['address']): string | null =>
  address?.postalAddress?.addressCountry ?? address?.addressCountry ?? null;

function idFromUrl(jobUrl: string): string {
  try {
    return decodeURIComponent(new URL(jobUrl).pathname.split('/').filter(Boolean).at(-1) ?? '');
  } catch {
    return '';
  }
}

/** The id `mapAshbyJob` would use, read from a raw item that did not pass validation. */
function rawAshbyId(raw: unknown): string | null {
  const id = rawItemId(raw);
  if (id !== null) return id;
  const jobUrl = typeof raw === 'object' && raw !== null ? (raw as { jobUrl?: unknown }).jobUrl : null;
  return typeof jobUrl === 'string' ? rawItemId({ id: idFromUrl(jobUrl) }) : null;
}

export function mapAshbyJob(job: AshbyJob, board: BoardRef): Posting | 'excluded' | null {
  if (job.isListed === false) return 'excluded';
  const locations = [
    withCountry(job.location, countryOf(job.address)),
    ...(job.secondaryLocations ?? []).map((entry) => withCountry(entry.location, countryOf(entry.address))),
  ];
  const html = htmlToText(job.descriptionHtml ?? '');
  return buildPosting({
    provider: 'ashby',
    tenant: board.tenant,
    sourceJobId: job.id ?? idFromUrl(job.jobUrl),
    title: job.title,
    // The payload carries no company name.
    company: board.companyName,
    locations,
    workMode: WORK_MODES[lettersOnly(job.workplaceType)] ?? detectWorkMode(job.location ?? ''),
    employmentType:
      EMPLOYMENT_TYPES[lettersOnly(job.employmentType)] ?? detectEmploymentType(job.employmentType ?? ''),
    descriptionText: html !== '' ? html : cleanPlainText(job.descriptionPlain ?? ''),
    originalUrl: job.jobUrl,
    applyUrl: job.applyUrl ?? null,
    requisitionId: null,
    publishedAt: parseTimestamp(job.publishedAt),
    // `publishedAt` is "last published"; there is no last-changed time, so the revision hash is the signal.
    updatedAt: null,
    compensation: compensationOf(job),
  });
}

async function listAshby(run: FeedRun): Promise<DiscoverResult> {
  const url = `${run.baseUrl}/posting-api/job-board/${run.boardSegment}?includeCompensation=true`;
  const outcome = await run.http.get(url, {
    headers: { accept: 'application/json' },
    etag: run.etag,
    ...(run.ctx.signal !== undefined ? { signal: run.ctx.signal } : {}),
  });
  if (outcome.kind === 'not_modified') return { status: 'not_modified' };
  // An unknown board answers 404 with a text/plain body: error bodies are never parsed.
  if (outcome.kind !== 'ok') return discoverErrorFromOutcome(outcome);
  const document = readJsonListing(outcome);
  if (!document.ok) return document.error;
  const envelope = JobsEnvelopeSchema.safeParse(document.value);
  if (!envelope.success) return discoverError('invalid_response', 'unexpected_shape');
  const collected = collectPostings(
    envelope.data.jobs,
    AshbyJobSchema,
    (job) => mapAshbyJob(job, run.board),
    undefined,
    undefined,
    rawAshbyId,
  );
  return listingResult(collected, outcome.etag);
}

/** Ashby public job posting API: discover only. */
export function createAshbyAdapter(options: FeedAdapterOptions = {}): ProviderAdapter {
  return createFeedAdapter(
    { id: 'ashby', displayName: 'Ashby', origins: { default: ASHBY_API_ORIGIN }, list: listAshby },
    options,
  );
}
