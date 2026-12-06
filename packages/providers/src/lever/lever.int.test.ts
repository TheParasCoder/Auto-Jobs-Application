import { PostingSchema } from '@jaa/contracts';
import { FEED_SCENARIOS } from '@jaa/fixtures/feeds';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { sendJson, startScriptedServer } from '../http/testing/scripted-server';
import { byId, expectOk, startFeedHarness } from '../normalize/testing/feed-harness';
import type { FeedHarness } from '../normalize/testing/feed-harness';
import { createLeverAdapter } from './adapter';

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

const adapter = (options: Parameters<typeof createLeverAdapter>[0] = {}) =>
  createLeverAdapter({ clock: h.clock, sleep: h.sleep, random: () => 1, ...options });

const ID = '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a0';

describe('lever adapter', () => {
  it('declares discover only and both regional hosts', () => {
    const lever = adapter();
    expect(lever.id).toBe('lever');
    expect(lever.capabilities).toEqual(['discover']);
    expect(lever.submit).toBeUndefined();
    expect(
      lever.hosts({
        env: 'production',
        feedsBaseUrl: null,
        sampleEmployerBaseUrl: null,
        sampleEmployerApiKey: null,
      }),
    ).toEqual(['api.lever.co', 'api.eu.lever.co']);
    expect(lever.hosts(h.environment)).toEqual([`127.0.0.1:${h.server.port}`]);
  });

  it('maps the seeded board', async () => {
    const result = expectOk(await adapter().discover!(h.ctx, h.board('lever', 'globexsystems')));
    expect(result.skipped).toBe(0);
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual(
      [1, 2, 3, 4].map((n) => `${ID}${n}`),
    );
    for (const posting of result.postings) {
      expect(PostingSchema.safeParse(posting).success).toBe(true);
      // The payload has no company name: it comes from the board record.
      expect(posting).toMatchObject({
        provider: 'lever',
        tenant: 'globexsystems',
        company: 'Globex Systems',
      });
      expect(posting.originalUrl).toBe(`https://jobs.lever.co/globexsystems/${posting.sourceJobId}`);
      expect(posting.applyUrl).toBe(`${posting.originalUrl}/apply`);
      expect(posting.route).toEqual({
        type: 'native',
        evidence: {
          source: 'source_metadata',
          detail: 'The apply link stays on the provider-hosted board (jobs.lever.co).',
        },
      });
      expect(posting.requisitionId).toBeNull();
      expect(posting.updatedAt).toBeNull();
      expect(posting.employmentType).toBe('full_time');
      expect(posting.descriptionText).not.toMatch(/<\/?[a-z][^>]*>/i);
    }

    const support = byId(result.postings, `${ID}1`);
    expect(support).toMatchObject({
      title: 'IT Support Engineer',
      locationText: 'Dubai',
      workMode: 'onsite',
      publishedAt: '2026-11-16T06:00:00.000Z',
      compensation: null,
    });
    // The lists are not part of Lever's own plain text; they must be in ours.
    expect(support.descriptionText).toContain('What you will do');
    expect(support.descriptionText).toContain(
      '- Manage Active Directory and Microsoft 365 for customer tenants',
    );
    expect(support.descriptionText).toContain('- 3+ years of IT support experience');
    expect(support.descriptionText).toContain('Globex Systems is an equal opportunity employer.');

    expect(byId(result.postings, `${ID}2`)).toMatchObject({
      title: 'Desktop Support Specialist',
      locationText: 'Pune; Mumbai',
      workMode: 'hybrid',
    });
    expect(byId(result.postings, FEED_SCENARIOS.inrYearlySalary.id)).toMatchObject({
      title: 'Network Administrator',
      locationText: 'Dubai',
      // Lever documents "on-site" and sends "onsite": both are the same mode.
      workMode: 'onsite',
      compensation: { min: 1800000, max: 2400000, currency: 'INR', period: 'year' },
    });
    expect(byId(result.postings, `${ID}4`)).toMatchObject({ title: 'Marketing Manager', workMode: 'hybrid' });
  });

  it('fetches a small board in one request and revalidates it with the stored validator', async () => {
    const lever = adapter();
    const first = expectOk(await lever.discover!(h.ctx, h.board('lever', 'globexsystems')));
    expect(h.requests('lever', 'globexsystems')).toBe(1);
    expect(first.etag).toMatch(/^W\/"/);
    const board = h.board('lever', 'globexsystems', { etag: first.etag });
    expect(await lever.discover!(h.ctx, board)).toEqual({ status: 'not_modified' });
    h.server.control.removePosting('lever', 'globexsystems', `${ID}4`);
    expect(expectOk(await lever.discover!(h.ctx, board)).postings).toHaveLength(3);
  });

  it('pages through a board until a short page and returns the complete listing', async () => {
    const result = expectOk(
      await adapter({ pageSize: 3 }).discover!(h.ctx, h.board('lever', 'globexsystems')),
    );
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual(
      [1, 2, 3, 4].map((n) => `${ID}${n}`),
    );
    expect(h.requests('lever', 'globexsystems')).toBe(2);
    // A validator covers one page only, so a multi-page board is never revalidated conditionally.
    expect(result.etag).toBeNull();
  });

  it('asks for one more page when the last page was exactly full', async () => {
    const result = expectOk(
      await adapter({ pageSize: 2 }).discover!(h.ctx, h.board('lever', 'globexsystems')),
    );
    expect(result.postings).toHaveLength(4);
    expect(h.requests('lever', 'globexsystems')).toBe(3);
  });

  it('sends mode, skip and limit on every page', async () => {
    const server = await startScriptedServer((hit, res) => {
      const skip = Number(new URL(hit.url, 'http://x.invalid').searchParams.get('skip'));
      sendJson(res, 200, skip < 4 ? [{ id: `p${skip}` }, { id: `p${skip + 1}` }] : []);
    });
    try {
      const ctx = { ...h.ctx, environment: { ...h.environment, feedsBaseUrl: server.url } };
      const result = await adapter({ pageSize: 2 }).discover!(ctx, h.board('lever', 'acme'));
      // Items without the required fields are skipped one by one and the paging still completes.
      // Nothing usable came out of it, so this is a failed read and not an empty board.
      expect(result).toEqual({
        status: 'error',
        code: 'invalid_response',
        retryAfterSeconds: null,
        detail: 'all_items_rejected',
      });
      expect(server.hits.map((hit) => hit.url)).toEqual([
        '/lever/v0/postings/acme?mode=json&skip=0&limit=2',
        '/lever/v0/postings/acme?mode=json&skip=2&limit=2',
        '/lever/v0/postings/acme?mode=json&skip=4&limit=2',
      ]);
    } finally {
      await server.close();
    }
  });

  it('fails the whole refresh when a later page fails, instead of returning a partial listing', async () => {
    const failing = adapter({
      pageSize: 2,
      http: { retries: 0 },
    });
    const server = await startScriptedServer((hit, res) => {
      if (hit.url.includes('skip=0')) {
        sendJson(res, 200, h.server.control.postings('lever', 'globexsystems')?.slice(0, 2));
      } else {
        sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
      }
    });
    try {
      const ctx = { ...h.ctx, environment: { ...h.environment, feedsBaseUrl: server.url } };
      const result = await failing.discover!(ctx, h.board('lever', 'globexsystems'));
      expect(result).toMatchObject({ status: 'error', code: 'upstream_error', detail: 'http_500' });
      expect(server.hits).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('gives up on a board that never ends', async () => {
    const server = await startScriptedServer((_hit, res) => sendJson(res, 200, [{}]));
    try {
      const ctx = { ...h.ctx, environment: { ...h.environment, feedsBaseUrl: server.url } };
      const endless = adapter({ pageSize: 1, http: { rateLimit: { perSecond: 1000, burst: 1000 } } });
      const result = await endless.discover!(ctx, h.board('lever', 'acme'));
      expect(result).toMatchObject({ status: 'error', code: 'invalid_response', detail: 'too_many_pages' });
      expect(server.hits).toHaveLength(100);
    } finally {
      await server.close();
    }
  });

  it('reports the always-offline board as upstream_error after bounded retries', async () => {
    const { provider, tenant } = FEED_SCENARIOS.offlineBoard;
    const result = await adapter().discover!(h.ctx, h.board(provider, tenant));
    expect(result).toEqual({
      status: 'error',
      code: 'upstream_error',
      retryAfterSeconds: null,
      detail: 'http_503',
    });
    expect(h.requests(provider, tenant)).toBe(3);
    expect(h.sleeps).toEqual([500, 1000]);

    h.server.control.clearRequestLog();
    await adapter({ http: { retries: 0 } }).discover!(h.ctx, h.board(provider, tenant));
    expect(h.requests(provider, tenant)).toBe(1);
  });

  it('reports an unknown site as not_found', async () => {
    const result = await adapter().discover!(h.ctx, h.board('lever', 'no-such-site'));
    expect(result).toEqual({
      status: 'error',
      code: 'not_found',
      retryAfterSeconds: null,
      detail: 'http_404',
    });
    expect(h.requests('lever', 'no-such-site')).toBe(1);
  });

  it('rate-limits requests across boards of the provider', async () => {
    const lever = adapter({ http: { rateLimit: { perSecond: 1, burst: 2 } } });
    for (let i = 0; i < 5; i += 1) {
      expectOk(await lever.discover!(h.ctx, h.board('lever', 'globexsystems')));
    }
    expect(h.requests('lever', 'globexsystems')).toBe(5);
    expect(h.sleeps).toEqual([1000, 1000, 1000]);
  });

  it('waits in real time when no sleep is injected, also on a test clock', async () => {
    // No `sleep`, no `clock`: nothing a caller passes in a context can make the pauses virtual.
    const lever = createLeverAdapter({
      http: { rateLimit: { perSecond: 20, burst: 1 }, backoff: { baseMs: 20, maxMs: 20 } },
    });
    const { provider, tenant } = FEED_SCENARIOS.offlineBoard;
    const clockBefore = h.clock.now().getTime();
    const startedAt = performance.now();
    const result = await lever.discover!(h.ctx, h.board(provider, tenant));
    expect(result).toMatchObject({ status: 'error', code: 'upstream_error' });
    expect(h.requests(provider, tenant)).toBe(3);
    // Two retries, each at least 50 ms after the request before it (one token per 50 ms).
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(80);
    // The shared test clock is read, never moved behind the caller's back.
    expect(h.clock.now().getTime()).toBe(clockBefore);
  });

  it('refuses a listing beyond the bounds for one whole board instead of returning part of it', async () => {
    const board = h.board('lever', 'globexsystems');
    const tooLarge = {
      status: 'error',
      code: 'invalid_response',
      retryAfterSeconds: null,
      detail: 'listing_too_large',
    };
    // Four postings in pages of two: the second page takes the count past three.
    expect(await adapter({ pageSize: 2, listing: { maxPostings: 3 } }).discover!(h.ctx, board)).toEqual(
      tooLarge,
    );
    expect(h.requests('lever', 'globexsystems')).toBe(2);
    h.server.control.clearRequestLog();
    // The bytes of all pages are counted, on top of the cap for one response.
    expect(await adapter({ listing: { maxBytes: 500 } }).discover!(h.ctx, board)).toEqual(tooLarge);
    expect(h.requests('lever', 'globexsystems')).toBe(1);
    // The same board fits the defaults.
    expect(expectOk(await adapter().discover!(h.ctx, board)).postings).toHaveLength(4);
  });

  it('stops a listing that takes longer than the overall deadline', async () => {
    const postings = h.server.control.postings('lever', 'globexsystems') ?? [];
    const server = await startScriptedServer((hit, res) => {
      // Every page costs 70 s on the clock of the call.
      h.clock.advance(70_000);
      const skip = Number(new URL(hit.url, 'http://x.invalid').searchParams.get('skip'));
      sendJson(res, 200, postings.slice(skip, skip + 1));
    });
    try {
      const ctx = { ...h.ctx, environment: { ...h.environment, feedsBaseUrl: server.url } };
      const result = await adapter({ pageSize: 1 }).discover!(ctx, h.board('lever', 'globexsystems'));
      expect(result).toEqual({
        status: 'error',
        code: 'timeout',
        retryAfterSeconds: null,
        detail: 'listing_deadline_exceeded',
      });
      // 120 s are over after the second page; the third is never requested.
      expect(server.hits).toHaveLength(2);
      const patient = adapter({ pageSize: 1, listing: { maxDurationMs: 600_000 } });
      expect(expectOk(await patient.discover!(ctx, h.board('lever', 'globexsystems'))).postings).toHaveLength(
        4,
      );
    } finally {
      await server.close();
    }
  });

  it('skips malformed postings and gives no route to a posting without a usable apply link', async () => {
    const { control } = h.server;
    const good = control.postings('lever', 'globexsystems')?.[0] ?? {};
    control.addPosting('lever', 'globexsystems', { ...good, id: 'no-apply', applyUrl: undefined });
    control.addPosting('lever', 'globexsystems', {
      ...good,
      id: 'http-apply',
      applyUrl: 'http://jobs.lever.co/x/apply',
    });
    control.addPosting('lever', 'globexsystems', {
      ...good,
      id: 'off-board',
      applyUrl: 'https://careers.globex.example/apply/9',
    });
    control.addPosting('lever', 'globexsystems', {
      ...good,
      id: 'bad-url',
      hostedUrl: 'jobs.lever.co/globexsystems/x',
    });
    control.addPosting('lever', 'globexsystems', { ...good, id: '', text: 'No id' });
    control.addPosting('lever', 'globexsystems', { ...good, id: 'no-title', text: undefined });
    control.addPosting('lever', 'globexsystems', {
      ...good,
      id: 'bare',
      categories: undefined,
      workplaceType: 'unspecified',
      lists: undefined,
      description: undefined,
      additional: undefined,
      createdAt: undefined,
    });
    const result = expectOk(await adapter().discover!(h.ctx, h.board('lever', 'globexsystems')));
    expect(result.skipped).toBe(3);
    expect(result.postings).toHaveLength(8);
    // Named where the raw item has an id (one has none), and the validator is withheld.
    expect(result.skippedIds).toEqual(['bad-url', 'no-title']);
    expect(result.etag).toBeNull();
    expect(byId(result.postings, 'no-apply')).toMatchObject({
      applyUrl: null,
      route: { type: 'unknown', evidence: { source: 'none' } },
    });
    expect(byId(result.postings, 'http-apply')).toMatchObject({ applyUrl: null, route: { type: 'unknown' } });
    expect(byId(result.postings, 'off-board')).toMatchObject({
      applyUrl: 'https://careers.globex.example/apply/9',
      route: { type: 'external', evidence: { source: 'source_metadata' } },
    });
    const bare = byId(result.postings, 'bare');
    expect(bare).toMatchObject({
      locationText: null,
      workMode: null,
      employmentType: null,
      publishedAt: null,
    });
    // Without HTML the provider's plain text is used.
    expect(bare.descriptionText).toContain('You will support the staff of our Dubai customers');
  });

  it('uses the EU instance for an EU board and the fixture for both in tests', async () => {
    const result = expectOk(
      await adapter().discover!(h.ctx, h.board('lever', 'globexsystems', { region: 'eu' })),
    );
    expect(result.postings).toHaveLength(4);
  });

  it('rejects an unusable page size', () => {
    expect(() => createLeverAdapter({ pageSize: 0 })).toThrow(RangeError);
    expect(() => createLeverAdapter({ pageSize: 101 })).toThrow(RangeError);
    expect(() => createLeverAdapter({ listing: { maxPostings: 0 } })).toThrow(RangeError);
    expect(() => createLeverAdapter({ listing: { maxDurationMs: Number.NaN } })).toThrow(RangeError);
  });
});
