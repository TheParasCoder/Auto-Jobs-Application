import type { Posting } from '@jaa/contracts';

import { locationsMatch } from '../location/match';
import { isRemoteText, parseLocations } from '../location/parse';
import { titleSimilarity } from '../roles/similarity';

import { normalizeCompany } from './company';
import type { PostingIdentity } from './identity';
import { normalizeRequisitionId, sameReliableIdentity } from './identity';

export const PROBABLE_DUPLICATE_TITLE_SIMILARITY = 0.85;

/** The fields of a posting the duplicate check reads. */
export type DuplicateCandidate = PostingIdentity & Pick<Posting, 'title' | 'locationText'>;

/**
 * Two reliable identifiers that say "different vacancy": two different requisition ids, or two
 * different job ids on the same board of the same provider.
 */
function identifiersConflict(a: DuplicateCandidate, b: DuplicateCandidate): boolean {
  if (a.requisitionId !== null && b.requisitionId !== null) {
    const reqA = normalizeRequisitionId(a.requisitionId);
    const reqB = normalizeRequisitionId(b.requisitionId);
    if (reqA !== '' && reqB !== '' && reqA !== reqB) return true;
  }
  return a.provider === b.provider && a.tenant === b.tenant && a.sourceJobId !== b.sourceJobId;
}

/** Unknown is compatible; two stated places must name the same place (any pair of a multi-place text). */
function locationsCompatible(a: string | null, b: string | null): boolean {
  const textA = a?.trim() ?? '';
  const textB = b?.trim() ?? '';
  if (textA === '' || textB === '') return true;
  const placesA = parseLocations(textA);
  const placesB = parseLocations(textB);
  if (placesA.some((pa) => placesB.some((pb) => locationsMatch(pa, pb)))) return true;
  // "Remote" on both sides without any place is the same (non-)location.
  const placeless = (text: string, places: typeof placesA): boolean =>
    isRemoteText(text) && places.every((p) => p.city === null && p.country === null && p.region === null);
  return placeless(textA, placesA) && placeless(textB, placesB);
}

/**
 * True when two postings are probably the same vacancy and should be shown to the candidate for a
 * manual merge: the same normalised company, title similarity of at least 0.85, compatible
 * locations, and no conflicting reliable identifier. Postings that share a reliable identity are
 * duplicates for certain and also return true (they are merged automatically before this is asked).
 * Symmetric; never merges anything itself.
 */
export function probableDuplicate(a: DuplicateCandidate, b: DuplicateCandidate): boolean {
  if (sameReliableIdentity(a, b)) return true;
  const company = normalizeCompany(a.company);
  if (company === '' || company !== normalizeCompany(b.company)) return false;
  if (identifiersConflict(a, b)) return false;
  if (titleSimilarity(a.title, b.title) < PROBABLE_DUPLICATE_TITLE_SIMILARITY) return false;
  return locationsCompatible(a.locationText, b.locationText);
}
