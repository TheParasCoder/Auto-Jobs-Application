// The pure parts of feed.refresh: which source ids a listing names, and which ETag may be sent.
import type { Posting } from '@jaa/contracts';
import { FEED_MAPPING_VERSION } from '@jaa/providers';
import { describe, expect, it } from 'vitest';

import { listedSourceIds, usableBoardEtag } from './ingest';

const posting = (sourceJobId: string) => ({ sourceJobId }) as Posting;

describe('listedSourceIds', () => {
  it('names accepted postings and the skipped items the adapter could name', () => {
    const listed = listedSourceIds([posting('a')], {
      status: 'ok',
      postings: [posting('a')],
      etag: null,
      skipped: 2,
      skippedIds: ['b', 'c'],
    });
    expect([...listed.ids].sort()).toEqual(['a', 'b', 'c']);
    expect(listed.complete).toBe(true);
  });

  it('is incomplete when a skipped item has no id', () => {
    const listed = listedSourceIds([posting('a')], {
      status: 'ok',
      postings: [posting('a')],
      etag: null,
      skipped: 2,
      skippedIds: ['b'],
    });
    expect(listed.complete).toBe(false);
    expect(listedSourceIds([], { status: 'ok', postings: [], etag: null, skipped: 1 }).complete).toBe(false);
  });

  it('keeps a posting this service refused listed when its id is readable', () => {
    const refused = { sourceJobId: 'x', title: 42 } as unknown as Posting;
    const nameless = { title: 'no id' } as unknown as Posting;
    const listed = listedSourceIds([posting('a')], {
      status: 'ok',
      postings: [posting('a'), refused, nameless],
      etag: '"v1"',
      skipped: 0,
    });
    expect([...listed.ids].sort()).toEqual(['a', 'x']);
    expect(listed.complete).toBe(false);
  });
});

describe('usableBoardEtag', () => {
  it('sends the ETag only while it was stored under the current mapping version', () => {
    expect(usableBoardEtag({ etag: '"v1"', etagMappingVersion: FEED_MAPPING_VERSION })).toBe('"v1"');
    expect(usableBoardEtag({ etag: '"v1"', etagMappingVersion: FEED_MAPPING_VERSION - 1 })).toBeNull();
    expect(usableBoardEtag({ etag: '"v1"', etagMappingVersion: null })).toBeNull();
    expect(usableBoardEtag({ etag: null, etagMappingVersion: FEED_MAPPING_VERSION })).toBeNull();
  });
});
