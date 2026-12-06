import { PostingSchema } from '@jaa/contracts';
import { canonicalizeUrl, probableDuplicate, sameReliableIdentity } from '@jaa/domain';
import { FEED_SCENARIOS } from '@jaa/fixtures/feeds';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createLeverAdapter } from '../lever/adapter';
import { byId, expectOk, startFeedHarness } from '../normalize/testing/feed-harness';
import type { FeedHarness } from '../normalize/testing/feed-harness';
import { createAshbyAdapter } from './adapter';

let h: FeedHarness;
beforeAll(async () => {
  h = await startFeedHarness();
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  h.server.control.restore();
  h.sleeps.length = 0;
  h.logger.clear();
});

const adapter = (options: Parameters<typeof createAshbyAdapter>[0] = {}) =>
  createAshbyAdapter({ clock: h.clock, sleep: h.sleep, random: () => 1, ...options });

const INITECH = 'b3d9f6a2-18c4-4e7b-8f35-2a6c9e0d4b0';

describe('ashby adapter', () => {
  it('declares discover only and a fixed host list', () => {
    const ashby = adapter();
    expect(ashby.id).toBe('ashby');
    expect(ashby.capabilities).toEqual(['discover']);
    expect(ashby.submit).toBeUndefined();
    expect(
      ashby.hosts({
        env: 'staging',
        feedsBaseUrl: null,
        sampleEmployerBaseUrl: null,
        sampleEmployerApiKey: null,
      }),
    ).toEqual(['api.ashbyhq.com']);
  });

  it('maps the seeded Initech board', async () => {
    const result = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'initech')));
    expect(result.skipped).toBe(0);
    expect(result.etag).toMatch(/^W\/"/);
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual(
      [1, 2, 3, 4].map((n) => `${INITECH}${n}`),
    );
    for (const posting of result.postings) {
      expect(PostingSchema.safeParse(posting).success).toBe(true);
      expect(posting).toMatchObject({ provider: 'ashby', tenant: 'initech', company: 'Initech' });
      expect(posting.originalUrl).toBe(`https://jobs.ashbyhq.com/initech/${posting.sourceJobId}`);
      expect(posting.applyUrl).toBe(`${posting.originalUrl}/application`);
      expect(posting.route).toEqual({
        type: 'native',
        evidence: {
          source: 'source_metadata',
          detail: 'The apply link stays on the provider-hosted board (jobs.ashbyhq.com).',
        },
      });
      expect(posting.employmentType).toBe('full_time');
      expect(posting.requisitionId).toBeNull();
      expect(posting.updatedAt).toBeNull();
      expect(posting.descriptionText).not.toMatch(/<\/?[a-z][^>]*>/i);
    }

    const av = byId(result.postings, FEED_SCENARIOS.aedMonthlyCompensation.id);
    expect(av).toMatchObject({
      title: 'AV Support Engineer',
      locationText: 'Dubai',
      workMode: 'onsite',
      publishedAt: '2026-11-19T07:10:03.512Z',
      compensation: { min: 9000, max: 12000, currency: 'AED', period: 'month' },
    });
    expect(av.descriptionText).toContain('- Set up and operate Crestron control systems and Zoom Rooms');

    expect(byId(result.postings, `${INITECH}2`)).toMatchObject({
      title: 'Network Operations Engineer',
      locationText: 'Abu Dhabi; Dubai',
      // `isRemote` is true for this posting; `workplaceType` is what counts.
      workMode: 'hybrid',
      compensation: null,
    });
    const helpdesk = byId(result.postings, `${INITECH}3`);
    expect(helpdesk).toMatchObject({
      title: 'IT Helpdesk Technician',
      workMode: 'remote',
      compensation: null,
    });
    expect(helpdesk.locationText).toContain('Remote (UAE)');
    expect(byId(result.postings, `${INITECH}4`)).toMatchObject({ title: 'Chef', workMode: 'onsite' });
  });

  it('asks for compensation in one GET', async () => {
    await adapter().discover!(h.ctx, h.board('ashby', 'initech'));
    expect(h.server.control.requestLog()).toEqual([
      { method: 'GET', path: '/ashby/posting-api/job-board/initech' },
    ]);
  });

  it('maps the Globex board: an apply link on another host is external', async () => {
    const result = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'globex')));
    const { first, second, canonicalApplyUrl } = FEED_SCENARIOS.sharedApplyUrl;
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual([
      FEED_SCENARIOS.probableDuplicate.second.id,
      second.id,
    ]);
    expect(byId(result.postings, FEED_SCENARIOS.probableDuplicate.second.id)).toMatchObject({
      title: 'IT Support Engineer',
      company: 'Globex Systems',
      route: { type: 'native' },
    });
    const shared = byId(result.postings, second.id);
    expect(shared).toMatchObject({
      title: 'Network Administrator',
      originalUrl: `https://jobs.ashbyhq.com/globex/${second.id}`,
      route: {
        type: 'external',
        evidence: {
          source: 'source_metadata',
          detail: 'The apply link leaves the job board for jobs.lever.co.',
        },
      },
    });
    expect(canonicalizeUrl(shared.applyUrl ?? '')).toBe(canonicalApplyUrl);

    // The two seeded cross-board scenarios hold on adapter output, not only on the raw fixture data.
    const lever = expectOk(
      await createLeverAdapter({ clock: h.clock, sleep: h.sleep }).discover!(
        h.ctx,
        h.board('lever', 'globexsystems'),
      ),
    );
    expect(sameReliableIdentity(byId(lever.postings, first.id), shared)).toBe(true);
    const leverSupport = byId(lever.postings, FEED_SCENARIOS.probableDuplicate.first.id);
    const ashbySupport = byId(result.postings, FEED_SCENARIOS.probableDuplicate.second.id);
    expect(sameReliableIdentity(leverSupport, ashbySupport)).toBe(false);
    expect(probableDuplicate(leverSupport, ashbySupport)).toBe(true);
  });

  it('reports an unknown board (a text/plain 404) as not_found', async () => {
    const result = await adapter().discover!(h.ctx, h.board('ashby', 'no-such-board'));
    expect(result).toEqual({
      status: 'error',
      code: 'not_found',
      retryAfterSeconds: null,
      detail: 'http_404',
    });
    expect(h.requests('ashby', 'no-such-board')).toBe(1);
  });

  it('reports a 5xx with a text body as upstream_error after bounded retries', async () => {
    h.server.control.failBoard('ashby', 'initech', 500);
    const result = await adapter().discover!(h.ctx, h.board('ashby', 'initech'));
    expect(result).toEqual({
      status: 'error',
      code: 'upstream_error',
      retryAfterSeconds: null,
      detail: 'http_500',
    });
    expect(h.requests('ashby', 'initech')).toBe(3);
  });

  it('answers not_modified for an unchanged board', async () => {
    const ashby = adapter();
    const first = expectOk(await ashby.discover!(h.ctx, h.board('ashby', 'initech')));
    expect(await ashby.discover!(h.ctx, h.board('ashby', 'initech', { etag: first.etag }))).toEqual({
      status: 'not_modified',
    });
    // A validator from another board (or a stale one) simply yields the listing.
    const other = await ashby.discover!(h.ctx, h.board('ashby', 'globex', { etag: first.etag }));
    expect(expectOk(other).postings).toHaveLength(2);
  });

  it('hides unlisted postings, respects hidden pay and skips malformed items', async () => {
    const { control } = h.server;
    const good = control.postings('ashby', 'initech')?.[0] ?? {};
    control.addPosting('ashby', 'initech', { ...good, id: 'unlisted', isListed: false });
    control.addPosting('ashby', 'initech', {
      ...good,
      id: 'hidden-pay',
      shouldDisplayCompensationOnJobPostings: false,
    });
    control.addPosting('ashby', 'initech', { ...good, id: 'no-title', title: '' });
    control.addPosting('ashby', 'initech', { ...good, id: 'bad-date', publishedAt: '19 November' });
    control.addPosting('ashby', 'initech', { ...good, id: 'bad-url', jobUrl: 'javascript:alert(1)' });
    control.addPosting('ashby', 'initech', {
      ...good,
      id: undefined,
      jobUrl: 'https://jobs.ashbyhq.com/initech/from-url',
    });
    control.addPosting('ashby', 'initech', { ...good, id: 'no-apply', applyUrl: null });
    control.addPosting('ashby', 'initech', {
      ...good,
      id: undefined,
      title: '',
      jobUrl: 'https://jobs.ashbyhq.com/initech/untitled-from-url',
    });
    const result = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'initech')));
    expect(result.skipped).toBe(3);
    // Named by the id the mapper would have used: `id`, or the last segment of the posting link.
    expect(result.skippedIds).toEqual(['no-title', 'bad-url', 'untitled-from-url']);
    expect(result.etag).toBeNull();
    const ids = result.postings.map((posting) => posting.sourceJobId);
    expect(ids).not.toContain('unlisted');
    expect(ids).toContain('from-url');
    // An unreadable date costs the date, not the posting.
    expect(byId(result.postings, 'bad-date').publishedAt).toBeNull();
    expect(byId(result.postings, 'hidden-pay').compensation).toBeNull();
    expect(byId(result.postings, 'no-apply')).toMatchObject({
      applyUrl: null,
      route: {
        type: 'unknown',
        evidence: { source: 'none', detail: 'The source gave no usable apply link.' },
      },
    });
  });

  it('reports a board whose items were all rejected as an error, not as an empty board', async () => {
    const { control } = h.server;
    for (const job of control.postings('ashby', 'initech') ?? []) {
      control.updatePosting('ashby', 'initech', String((job as { id: string }).id), { title: 42 });
    }
    expect(await adapter().discover!(h.ctx, h.board('ashby', 'initech'))).toEqual({
      status: 'error',
      code: 'invalid_response',
      retryAfterSeconds: null,
      detail: 'all_items_rejected',
    });
  });

  it('reads pay only from a salary component with a single-unit interval', async () => {
    const { control } = h.server;
    const good = control.postings('ashby', 'initech')?.[0] ?? {};
    const withPay = (id: string, compensation: unknown) =>
      control.addPosting('ashby', 'initech', { ...good, id, compensation });
    withPay('yearly-tier', {
      summaryComponents: [
        { compensationType: 'EquityPercentage', interval: 'NONE', minValue: 0.1, maxValue: 0.2 },
      ],
      compensationTiers: [
        {
          components: [
            {
              compensationType: 'Bonus',
              interval: '1 YEAR',
              currencyCode: 'INR',
              minValue: 100000,
              maxValue: 100000,
            },
            {
              compensationType: 'Salary',
              interval: '1 YEAR',
              currencyCode: 'INR',
              minValue: 3500000,
              maxValue: 5000000,
            },
          ],
        },
      ],
    });
    withPay('odd-interval', {
      summaryComponents: [{ compensationType: 'Salary', interval: '2 WEEK', minValue: 2000, maxValue: 2500 }],
    });
    withPay('equity-only', {
      summaryComponents: [
        { compensationType: 'EquityPercentage', interval: 'NONE', minValue: 0.1, maxValue: 0.2 },
      ],
    });
    withPay('upside-down', {
      summaryComponents: [
        { compensationType: 'Salary', interval: '1 MONTH', currencyCode: 'AED', minValue: 9, maxValue: 3 },
      ],
    });
    withPay('none', null);
    const { postings } = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'initech')));
    expect(byId(postings, 'yearly-tier').compensation).toEqual({
      min: 3500000,
      max: 5000000,
      currency: 'INR',
      period: 'year',
    });
    expect(byId(postings, 'odd-interval').compensation).toEqual({
      min: 2000,
      max: 2500,
      currency: null,
      period: null,
    });
    expect(byId(postings, 'equity-only').compensation).toBeNull();
    expect(byId(postings, 'upside-down').compensation).toBeNull();
    expect(byId(postings, 'none').compensation).toBeNull();
  });

  it('adds the address country only when the location label names no known place', async () => {
    const { control } = h.server;
    const good = control.postings('ashby', 'initech')?.[0] ?? {};
    control.addPosting('ashby', 'initech', {
      ...good,
      id: 'unknown-town',
      location: 'Springfield Campus',
      address: { postalAddress: { addressCountry: 'United Arab Emirates' } },
      secondaryLocations: [{ location: 'Riverside Office', address: { addressCountry: 'India' } }],
    });
    const { postings } = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'initech')));
    expect(byId(postings, 'unknown-town').locationText).toBe(
      'Springfield Campus, United Arab Emirates; Riverside Office, India',
    );
    expect(byId(postings, `${INITECH}1`).locationText).toBe('Dubai');
  });

  it('caps a huge description and drops embedded content', async () => {
    const { control } = h.server;
    const good = control.postings('ashby', 'initech')?.[0] ?? {};
    control.addPosting('ashby', 'initech', {
      ...good,
      id: 'huge',
      descriptionHtml: `<p>Intro</p><img src="data:image/png;base64,${'A'.repeat(200_000)}"><iframe src="https://video.example/x"></iframe><script>track()</script><p>${'network '.repeat(5_000)}</p>`,
    });
    const { postings } = expectOk(await adapter().discover!(h.ctx, h.board('ashby', 'initech')));
    const huge = byId(postings, 'huge');
    expect(huge.descriptionText.length).toBeLessThanOrEqual(20_000);
    expect(huge.descriptionText.startsWith('Intro')).toBe(true);
    expect(huge.descriptionText).not.toContain('base64');
    expect(huge.descriptionText).not.toContain('track()');
  });
});
