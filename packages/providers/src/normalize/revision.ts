import type { Posting } from '@jaa/contracts';
import { stableHash } from '@jaa/platform';

/**
 * sha256 (hex) of the content a candidate or a matcher can see. Timestamps are left out on purpose:
 * a provider that only touches `updated_at` has not changed the posting.
 */
export function postingRevision(posting: Omit<Posting, 'revision' | 'publishedAt' | 'updatedAt'>): string {
  return stableHash([
    posting.provider,
    posting.tenant,
    posting.sourceJobId,
    posting.title,
    posting.company,
    posting.locationText,
    posting.workMode,
    posting.employmentType,
    posting.descriptionText,
    posting.originalUrl,
    posting.applyUrl,
    posting.requisitionId,
    posting.compensation === null
      ? null
      : [
          posting.compensation.min,
          posting.compensation.max,
          posting.compensation.currency,
          posting.compensation.period,
        ],
    posting.route.type,
  ]);
}
