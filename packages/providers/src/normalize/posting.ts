import {
  MAX_COMPANY_NAME,
  MAX_ID_LENGTH,
  MAX_JOB_TITLE,
  MAX_LOCATION_TEXT,
  MAX_MONEY_AMOUNT,
  PostingSchema,
} from '@jaa/contracts';
import type { EmploymentType, PayPeriod, Posting, PostingCompensation, WorkMode } from '@jaa/contracts';
import { assessUrl, normalizeWhitespace, truncate } from '@jaa/domain';

import { cleanPlainText } from './html-to-text';
import { postingRevision } from './revision';
import { classifyRoute } from './route';
import type { FeedProviderId } from './route';

/** What an adapter extracted from one validated provider item, before the shared rules are applied. */
export interface PostingDraft {
  provider: FeedProviderId;
  tenant: string;
  sourceJobId: string;
  title: string;
  company: string;
  /** Several places are joined with "; " (what the domain's `parseLocations` splits on). */
  locations: readonly (string | null | undefined)[];
  workMode: WorkMode | null;
  employmentType: EmploymentType | null;
  /** Already plain text. */
  descriptionText: string;
  originalUrl: string;
  applyUrl: string | null;
  requisitionId: string | null | undefined;
  publishedAt: Date | null;
  updatedAt: Date | null;
  compensation: CompensationDraft | null;
}

export interface CompensationDraft {
  min: number | null | undefined;
  max: number | null | undefined;
  currency: string | null | undefined;
  period: PayPeriod | null;
}

function amount(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_MONEY_AMOUNT
    ? value
    : null;
}

/**
 * Pay exactly as the source states it (major units, never converted). Null when no usable amount is
 * left or the range is upside down: a wrong figure is worse than none.
 */
export function normalizeCompensation(draft: CompensationDraft | null): PostingCompensation | null {
  if (draft === null) return null;
  const min = amount(draft.min);
  const max = amount(draft.max);
  if (min === null && max === null) return null;
  if (min !== null && max !== null && min > max) return null;
  const code = draft.currency?.trim().toUpperCase() ?? '';
  return { min, max, currency: /^[A-Z]{3}$/.test(code) ? code : null, period: draft.period };
}

/** Unique, non-empty location labels in their original order, joined for `locationText`. */
export function joinLocations(locations: readonly (string | null | undefined)[]): string | null {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const entry of locations) {
    const label = normalizeWhitespace(entry ?? '');
    const key = label.toLowerCase();
    if (label === '' || seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }
  return labels.length === 0 ? null : truncate(labels.join('; '), MAX_LOCATION_TEXT);
}

function isoOrNull(date: Date | null): string | null {
  return date === null || Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Applies the rules every feed posting shares and returns the contract `Posting`, or null when the
 * item cannot be represented safely (then the adapter counts it as skipped):
 * - links must pass the domain's URL safety check (https, public host); an unusable original link
 *   drops the posting, an unusable apply link is removed (route unknown);
 * - text fields are whitespace-normalised and cut to the contract limits;
 * - the route comes from the apply link's host only; the revision is a hash of the visible content.
 */
export function buildPosting(draft: PostingDraft): Posting | null {
  const original = assessUrl(draft.originalUrl);
  if (!original.ok) return null;
  const apply = draft.applyUrl === null ? null : assessUrl(draft.applyUrl);
  const applyUrl = apply?.ok === true ? apply.url : null;

  const sourceJobId = draft.sourceJobId.trim();
  const title = truncate(normalizeWhitespace(draft.title), MAX_JOB_TITLE);
  const company = truncate(normalizeWhitespace(draft.company), MAX_COMPANY_NAME);
  if (sourceJobId === '' || sourceJobId.length > MAX_ID_LENGTH || title === '' || company === '') return null;

  const requisition = normalizeWhitespace(draft.requisitionId ?? '');
  const content = {
    provider: draft.provider,
    tenant: draft.tenant,
    sourceJobId,
    title,
    company,
    locationText: joinLocations(draft.locations),
    workMode: draft.workMode,
    employmentType: draft.employmentType,
    descriptionText: cleanPlainText(draft.descriptionText),
    originalUrl: original.url,
    applyUrl,
    // An over-long value is not an identifier we can match on.
    requisitionId: requisition === '' || requisition.length > MAX_ID_LENGTH ? null : requisition,
    compensation: normalizeCompensation(draft.compensation),
    route: classifyRoute(draft.provider, applyUrl),
  };
  const parsed = PostingSchema.safeParse({
    ...content,
    publishedAt: isoOrNull(draft.publishedAt),
    updatedAt: isoOrNull(draft.updatedAt),
    revision: postingRevision(content),
  });
  return parsed.success ? parsed.data : null;
}
