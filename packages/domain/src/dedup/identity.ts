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

// Hosted boards whose posting URLs carry the posting id in the path, so that `ref` / `source` on
// them really is tracking. On any other host those parameters may be the posting itself.
const BOARD_HOSTS: readonly RegExp[] = [/(^|\.)greenhouse\.io$/, /(^|\.)lever\.co$/, /(^|\.)ashbyhq\.com$/];
// Tracking parameters by the spec, yet used by employer career sites to select the vacancy
// ("/apply?ref=NET-1").
const AMBIGUOUS_PARAMETERS: ReadonlySet<string> = new Set(['ref', 'refid', 'src', 'source']);
// Path segments that name a section of a careers site, never one vacancy.
const GENERIC_SEGMENT =
  /^(?:careers?|jobs?|apply|apply-now|application|applications|openings?|positions?|vacanc(?:y|ies)|opportunities|join-us|work-with-us|search|index(?:\.\w+)?|[a-z]{2}(?:-[a-z]{2})?)$/i;

/**
 * Whether the canonical form of this URL still says which vacancy it is. It does not when
 * canonicalisation dropped a part that can carry the identity (a `ref` / `source` parameter on an
 * employer site, a `#/job/123` hash route), or when what is left is a shared page such as
 * `/careers/apply`. Such a link is never an auto-merge key; the pair goes to `probableDuplicate`.
 */
function urlIdentifiesVacancy(input: string, canonical: string): boolean {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return false;
  }
  if (/^#[/!]/.test(url.hash)) return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const onBoard = BOARD_HOSTS.some((pattern) => pattern.test(host));
  if (!onBoard && [...url.searchParams.keys()].some((name) => AMBIGUOUS_PARAMETERS.has(name.toLowerCase()))) {
    return false;
  }
  const afterHost = canonical.replace(/^https?:\/\/[^/?]+/, '');
  if (afterHost === '') return false;
  if (afterHost.includes('?')) return true;
  return !afterHost
    .split('/')
    .filter((segment) => segment !== '')
    .every((segment) => GENERIC_SEGMENT.test(segment));
}

/**
 * A URL key, unless the URL does not identify one vacancy: a careers home page, a shared apply
 * page, or a link whose identity was in a part the canonical form drops.
 */
function urlKey(url: string | null): string | null {
  if (url === null) return null;
  const canonical = canonicalizeUrl(url);
  if (canonical === null) return null;
  return urlIdentifiesVacancy(url, canonical) ? `url:${canonical}` : null;
}

/**
 * Two posts on the same board (provider and tenant) under different job ids. The board itself says
 * they are two vacancies, whatever else they share: one requisition is often posted once per
 * location, and every post of an employer may point at the same apply page.
 */
export function differentPostsOnSameBoard(
  a: Pick<Posting, 'provider' | 'tenant' | 'sourceJobId'>,
  b: Pick<Posting, 'provider' | 'tenant' | 'sourceJobId'>,
): boolean {
  return a.provider === b.provider && a.tenant === b.tenant && a.sourceJobId !== b.sourceJobId;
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

/**
 * True when the two postings share a reliable identity key. Never true for two different posts on
 * the same board: a shared requisition id or apply link does not make them one vacancy.
 *
 * Callers that look keys up in storage instead of comparing two postings must apply
 * `differentPostsOnSameBoard` to each hit themselves.
 */
export function sameReliableIdentity(a: PostingIdentity, b: PostingIdentity): boolean {
  if (differentPostsOnSameBoard(a, b)) return false;
  const keys = new Set(reliableIdentityKeys(a));
  return reliableIdentityKeys(b).some((key) => keys.has(key));
}
