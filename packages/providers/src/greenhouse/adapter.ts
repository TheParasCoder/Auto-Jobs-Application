import type { Posting } from '@jaa/contracts';
import { detectEmploymentType, detectWorkMode } from '@jaa/domain';
import { decodeHTML } from 'entities';

import {
  collectPostings,
  createFeedAdapter,
  discoverError,
  discoverErrorFromOutcome,
  JobsEnvelopeSchema,
  readJsonListing,
} from '../normalize/feed';
import type { FeedAdapterOptions, FeedRun } from '../normalize/feed';
import { htmlToText } from '../normalize/html-to-text';
import { buildPosting } from '../normalize/posting';
import { parseTimestamp } from '../normalize/time';
import type { BoardRef, DiscoverResult, ProviderAdapter } from '../types';
import { GreenhouseJobSchema } from './schema';
import type { GreenhouseJob } from './schema';

export const GREENHOUSE_API_ORIGIN = 'https://boards-api.greenhouse.io';

const EMPLOYMENT_FIELD = /employment\s*type|job\s*type|time\s*type|commitment|contract\s*type/i;
const WORKPLACE_FIELD = /work\s*place|workplace|work\s*(?:mode|model|arrangement|type)|remote/i;

/** The first employer-defined metadata value whose field name matches, as text. */
function metadataText(job: GreenhouseJob, field: RegExp): string | null {
  for (const entry of job.metadata ?? []) {
    if (!field.test(entry.name)) continue;
    if (typeof entry.value === 'string' && entry.value.trim() !== '') return entry.value;
    if (Array.isArray(entry.value)) {
      const first = entry.value.find(
        (item): item is string => typeof item === 'string' && item.trim() !== '',
      );
      if (first !== undefined) return first;
    }
  }
  return null;
}

export function mapGreenhouseJob(job: GreenhouseJob, board: BoardRef): Posting | 'excluded' | null {
  // A prospect post collects general applications; it is not a vacancy to match against.
  if (job.internal_job_id === null) return 'excluded';
  const location = job.location?.name ?? null;
  const workplace = metadataText(job, WORKPLACE_FIELD);
  const employment = metadataText(job, EMPLOYMENT_FIELD);
  const pay = job.pay_input_ranges?.[0];
  return buildPosting({
    provider: 'greenhouse',
    tenant: board.tenant,
    sourceJobId: String(job.id),
    title: job.title,
    company: job.company_name?.trim() ? job.company_name : board.companyName,
    locations: [location],
    workMode: (workplace === null ? null : detectWorkMode(workplace)) ?? detectWorkMode(location ?? ''),
    employmentType: employment === null ? null : detectEmploymentType(employment),
    // `content` is HTML that is entity-encoded exactly once; a second decode would corrupt "&amp;".
    descriptionText: htmlToText(decodeHTML(job.content ?? '')),
    // The application form is on the posting page itself.
    originalUrl: job.absolute_url,
    applyUrl: job.absolute_url,
    requisitionId: job.requisition_id,
    publishedAt: parseTimestamp(job.first_published),
    updatedAt: parseTimestamp(job.updated_at),
    compensation:
      pay === undefined
        ? null
        : {
            min: typeof pay.min_cents === 'number' ? pay.min_cents / 100 : null,
            max: typeof pay.max_cents === 'number' ? pay.max_cents / 100 : null,
            currency: pay.currency_type,
            period: null,
          },
  });
}

async function listGreenhouse(run: FeedRun): Promise<DiscoverResult> {
  // One request returns the whole board. `questions=true` is never sent and nothing is ever POSTed.
  const outcome = await run.http.get(`${run.baseUrl}/v1/boards/${run.boardSegment}/jobs?content=true`, {
    headers: { accept: 'application/json' },
    etag: run.etag,
    ...(run.ctx.signal !== undefined ? { signal: run.ctx.signal } : {}),
  });
  if (outcome.kind === 'not_modified') return { status: 'not_modified' };
  if (outcome.kind !== 'ok') return discoverErrorFromOutcome(outcome);
  const document = readJsonListing(outcome);
  if (!document.ok) return document.error;
  const envelope = JobsEnvelopeSchema.safeParse(document.value);
  if (!envelope.success) return discoverError('invalid_response', 'unexpected_shape');
  const { postings, skipped } = collectPostings(envelope.data.jobs, GreenhouseJobSchema, (job) =>
    mapGreenhouseJob(job, run.board),
  );
  return { status: 'ok', postings, etag: outcome.etag, skipped };
}

/** Greenhouse public Job Board API: discover only. Applying needs the employer's API key, so it is not offered. */
export function createGreenhouseAdapter(options: FeedAdapterOptions = {}): ProviderAdapter {
  return createFeedAdapter(
    {
      id: 'greenhouse',
      displayName: 'Greenhouse',
      origins: { default: GREENHOUSE_API_ORIGIN },
      list: listGreenhouse,
    },
    options,
  );
}
