import type { Posting } from '@jaa/contracts';

import { normalizeWhitespace } from '../text/whitespace';
// eslint-disable-next-line no-restricted-imports -- the `url` folder is ours; the rule pattern for the Node built-in `url` also matches this path segment
import { canonicalizeUrl } from '../url/canonical';

import { normalizeCompany } from './company';

/** The fields of a posting that identify it. */
export type PostingIdentity = Pick<
  Posting,
  'provider' | 'tenant' | 'sourceJobId' | 'company' | 'requisitionId' | 'originalUrl' | 'applyUrl'
>;

export function normalizeRequisitionId(requisitionId: string): string {
  return normalizeWhitespace(requisitionId).toLowerCase();
}

/**
 * Identity key for "the same requisition at the same employer", or null when either part is empty.
 * A requisition id alone is never an identity: different employers reuse the same numbers.
 */
export function requisitionKey(company: string, requisitionId: string | null): string | null {
  if (requisitionId === null) return null;
  const req = normalizeRequisitionId(requisitionId);
  const employer = normalizeCompany(company);
  if (req === '' || employer === '') return null;
  return `req:${employer}|${req}`;
}

export function sourceKey(posting: Pick<Posting, 'provider' | 'tenant' | 'sourceJobId'>): string {
  return `src:${posting.provider}|${posting.tenant}|${posting.sourceJobId}`;
}

/** A URL key, unless the URL has no path and no query (a careers home page identifies no vacancy). */
function urlKey(url: string | null): string | null {
  if (url === null) return null;
  const canonical = canonicalizeUrl(url);
  if (canonical === null) return null;
  const afterHost = canonical.replace(/^https?:\/\/[^/?]+/, '');
  return afterHost === '' ? null : `url:${canonical}`;
}

/**
 * The reliable identity keys of a posting. Two postings that share at least one key are the same
 * vacancy and may be merged automatically:
 * `src:` (provider, tenant, source job id) · `url:` canonical apply or original URL ·
 * `req:` non-empty requisition id together with the normalised company.
 * Nothing else merges automatically: similar titles at one employer can be different vacancies.
 */
export function reliableIdentityKeys(posting: PostingIdentity): string[] {
  const keys = new Set<string>([sourceKey(posting)]);
  for (const key of [
    urlKey(posting.applyUrl),
    urlKey(posting.originalUrl),
    requisitionKey(posting.company, posting.requisitionId),
  ]) {
    if (key !== null) keys.add(key);
  }
  return [...keys];
}

/** True when the two postings share a reliable identity key. */
export function sameReliableIdentity(a: PostingIdentity, b: PostingIdentity): boolean {
  const keys = new Set(reliableIdentityKeys(a));
  return reliableIdentityKeys(b).some((key) => keys.has(key));
}
