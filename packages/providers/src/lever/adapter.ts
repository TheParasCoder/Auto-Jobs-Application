import type { PayPeriod, Posting, WorkMode } from '@jaa/contracts';
import { detectEmploymentType, detectWorkMode } from '@jaa/domain';
import * as z from 'zod';

import {
  collectPostings,
  createFeedAdapter,
  discoverError,
  discoverErrorFromOutcome,
  readJsonListing,
} from '../normalize/feed';
import type { Collected, FeedAdapterOptions, FeedRun } from '../normalize/feed';
import { cleanPlainText, htmlToText } from '../normalize/html-to-text';
import { buildPosting } from '../normalize/posting';
import { parseTimestamp } from '../normalize/time';
import type { BoardRef, DiscoverResult, ProviderAdapter } from '../types';
import { LeverPostingSchema } from './schema';
import type { LeverPosting } from './schema';

export const LEVER_API_ORIGIN = 'https://api.lever.co';
export const LEVER_EU_API_ORIGIN = 'https://api.eu.lever.co';

/** Lever documents no maximum for `limit`; 100 is our choice. */
export const LEVER_PAGE_SIZE = 100;
/** A board that does not end after this many pages is treated as a broken answer, not listed in part. */
export const LEVER_MAX_PAGES = 100;

const PageSchema = z.array(z.unknown());

// The README documents `on-site`; live data sends `onsite`.
const WORK_MODES: Readonly<Record<string, WorkMode>> = {
  remote: 'remote',
  hybrid: 'hybrid',
  onsite: 'onsite',
  'on-site': 'onsite',
};

function workModeOf(posting: LeverPosting, location: string): WorkMode | null {
  // `unspecified` or absent: the location line is the only statement left.
  return WORK_MODES[posting.workplaceType?.trim().toLowerCase() ?? ''] ?? detectWorkMode(location);
}

/** `per-year-salary`, `per-month-salary`, `per-hour-wage`, ... */
function payPeriodOf(interval: string | null | undefined): PayPeriod | null {
  const text = interval?.toLowerCase() ?? '';
  if (/year|annual/.test(text)) return 'year';
  if (/month/.test(text)) return 'month';
  if (/week/.test(text)) return 'week';
  if (/day|daily/.test(text)) return 'day';
  if (/hour/.test(text)) return 'hour';
  return null;
}

function descriptionOf(posting: LeverPosting): string {
  const lists = (posting.lists ?? [])
    .map((list) => `<h3>${list.text ?? ''}</h3><ul>${list.content ?? ''}</ul>`)
    .join('');
  const html = `<div>${posting.description ?? ''}</div>${lists}<div>${posting.additional ?? ''}</div>`;
  const text = htmlToText(html);
  if (text !== '') return text;
  return cleanPlainText([posting.descriptionPlain, posting.additionalPlain].filter(Boolean).join('\n\n'));
}

export function mapLeverPosting(posting: LeverPosting, board: BoardRef): Posting | null {
  const locations = [posting.categories?.location, ...(posting.categories?.allLocations ?? [])];
  const range = posting.salaryRange;
  return buildPosting({
    provider: 'lever',
    tenant: board.tenant,
    sourceJobId: posting.id,
    title: posting.text,
    // The payload carries no company name.
    company: board.companyName,
    locations,
    workMode: workModeOf(posting, locations.filter(Boolean).join('; ')),
    employmentType: detectEmploymentType(posting.categories?.commitment ?? ''),
    descriptionText: descriptionOf(posting),
    originalUrl: posting.hostedUrl,
    applyUrl: posting.applyUrl ?? null,
    requisitionId: null,
    publishedAt: parseTimestamp(posting.createdAt),
    // Lever exposes no last-changed time; the revision hash is the change signal.
    updatedAt: null,
    compensation:
      range === null || range === undefined
        ? null
        : { min: range.min, max: range.max, currency: range.currency, period: payPeriodOf(range.interval) },
  });
}

function createLister(pageSize: number) {
  return async function listLever(run: FeedRun): Promise<DiscoverResult> {
    const collected: Collected = { postings: [], skipped: 0 };
    const seen = new Set<string>();
    let firstPageEtag: string | null = null;
    for (let page = 0; page < LEVER_MAX_PAGES; page += 1) {
      const url = `${run.baseUrl}/v0/postings/${run.boardSegment}?mode=json&skip=${page * pageSize}&limit=${pageSize}`;
      const outcome = await run.http.get(url, {
        headers: { accept: 'application/json' },
        // A validator covers one page. It is only stored (see below) for a board that fits in one page.
        etag: page === 0 ? run.etag : null,
        ...(run.ctx.signal !== undefined ? { signal: run.ctx.signal } : {}),
      });
      if (outcome.kind === 'not_modified') return { status: 'not_modified' };
      // A failed page fails the refresh: a partial listing would make live postings look removed.
      if (outcome.kind !== 'ok') return discoverErrorFromOutcome(outcome);
      const document = readJsonListing(outcome);
      if (!document.ok) return document.error;
      const items = PageSchema.safeParse(document.value);
      if (!items.success) return discoverError('invalid_response', 'unexpected_shape');
      if (page === 0) firstPageEtag = outcome.etag;
      collectPostings(
        items.data,
        LeverPostingSchema,
        (posting) => mapLeverPosting(posting, run.board),
        collected,
        seen,
      );
      if (items.data.length < pageSize) {
        return {
          status: 'ok',
          postings: collected.postings,
          etag: page === 0 ? firstPageEtag : null,
          skipped: collected.skipped,
        };
      }
    }
    return discoverError('invalid_response', 'too_many_pages');
  };
}

export interface LeverAdapterOptions extends FeedAdapterOptions {
  /** Postings per request (1 to 100). Tests lower it to exercise paging. */
  pageSize?: number;
}

/** Lever Postings API: discover only. Applying needs a key issued by the employer, so it is not offered. */
export function createLeverAdapter(options: LeverAdapterOptions = {}): ProviderAdapter {
  const pageSize = options.pageSize ?? LEVER_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > LEVER_PAGE_SIZE) {
    throw new RangeError(`pageSize must be an integer from 1 to ${LEVER_PAGE_SIZE}`);
  }
  return createFeedAdapter(
    {
      id: 'lever',
      displayName: 'Lever',
      origins: { default: LEVER_API_ORIGIN, eu: LEVER_EU_API_ORIGIN },
      list: createLister(pageSize),
    },
    options,
  );
}
