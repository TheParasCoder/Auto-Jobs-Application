import { PostingSchema } from '@jaa/contracts';
import { FEED_SCENARIOS } from '@jaa/fixtures/feeds';
import { AppError } from '@jaa/platform';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { sendJson, startScriptedServer } from '../http/testing/scripted-server';
import { byId, expectOk, startFeedHarness } from '../normalize/testing/feed-harness';
import type { FeedHarness } from '../normalize/testing/feed-harness';
import { createGreenhouseAdapter } from './adapter';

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

const adapter = (options: Parameters<typeof createGreenhouseAdapter>[0] = {}) =>
  createGreenhouseAdapter({ clock: h.clock, sleep: h.sleep, random: () => 1, ...options });

describe('greenhouse adapter', () => {
  it('declares discover only and a fixed host list', () => {
    const greenhouse = adapter();
    expect(greenhouse.id).toBe('greenhouse');
    expect(greenhouse.capabilities).toEqual(['discover']);
    expect(greenhouse.readQuestions).toBeUndefined();
    expect(greenhouse.submit).toBeUndefined();
    expect(greenhouse.reconcile).toBeUndefined();
    expect(
      greenhouse.hosts({
        env: 'production',
        feedsBaseUrl: null,
        sampleEmployerBaseUrl: null,
        sampleEmployerApiKey: null,
      }),
    ).toEqual(['boards-api.greenhouse.io']);
    expect(greenhouse.hosts(h.environment)).toEqual([`127.0.0.1:${h.server.port}`]);
  });

  it('maps the seeded board', async () => {
    const result = expectOk(await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(result.skipped).toBe(0);
    expect(result.etag).toMatch(/^W\/"/);
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual([
      '4012345101',
      '4012345102',
      '4012345103',
      '4012345104',
      '4012345105',
    ]);
    for (const posting of result.postings) {
      expect(PostingSchema.safeParse(posting).success).toBe(true);
      expect(posting).toMatchObject({
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        company: 'Acme Networks',
      });
      expect(posting.applyUrl).toBe(posting.originalUrl);
      expect(posting.revision).toMatch(/^[0-9a-f]{64}$/);
      expect(posting.descriptionText).not.toMatch(/<\/?[a-z][^>]*>|&lt;|&amp;/i);
      expect(posting.descriptionText.length).toBeGreaterThan(50);
      expect(posting.compensation).toBeNull();
    }

    const networkEngineer = byId(result.postings, FEED_SCENARIOS.sharedRequisition.id);
    expect(networkEngineer).toMatchObject({
      title: 'Network Engineer',
      locationText: 'Dubai, UAE',
      requisitionId: 'REQ-1042',
      employmentType: 'full_time',
      workMode: null,
      originalUrl: 'https://job-boards.greenhouse.io/acmenetworks/jobs/4012345101?gh_jid=4012345101',
      publishedAt: '2026-11-12T08:30:44.000Z',
      updatedAt: '2026-11-27T09:12:09.000Z',
      route: {
        type: 'native',
        evidence: {
          source: 'source_metadata',
          detail: 'The apply link stays on the provider-hosted board (job-boards.greenhouse.io).',
        },
      },
    });
    expect(networkEngineer.descriptionText).toContain('What you will do');
    expect(networkEngineer.descriptionText).toContain('- Operate Fortinet FortiGate');

    expect(byId(result.postings, '4012345102')).toMatchObject({
      title: 'IT Support Engineer',
      locationText: 'Abu Dhabi, UAE',
      requisitionId: 'ACME-IT-2026-031',
      route: { type: 'native' },
    });
    expect(byId(result.postings, '4012345103')).toMatchObject({
      title: 'Senior Network Security Engineer',
      locationText: 'Bengaluru, India',
      route: {
        type: 'external',
        evidence: {
          source: 'source_metadata',
          detail: 'The apply link leaves the job board for careers.acmenetworks.example.',
        },
      },
    });
    expect(byId(result.postings, '4012345104')).toMatchObject({
      title: 'AV Support Engineer',
      requisitionId: null,
      employmentType: null,
      route: { type: 'external' },
    });
    expect(byId(result.postings, '4012345105')).toMatchObject({
      title: 'Accountant',
      route: { type: 'native' },
    });
  });

  it('asks for the whole board in one GET with content', async () => {
    await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    expect(h.server.control.requestLog()).toEqual([
      { method: 'GET', path: '/greenhouse/v1/boards/acmenetworks/jobs' },
    ]);
  });

  it('reports an unknown board as not_found without retrying', async () => {
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'no-such-board'));
    expect(result).toEqual({
      status: 'error',
      code: 'not_found',
      retryAfterSeconds: null,
      detail: 'http_404',
    });
    expect(h.requests('greenhouse', 'no-such-board')).toBe(1);
    expect(h.sleeps).toEqual([]);
  });

  it('refuses a board token that is not a plain identifier, before any request', async () => {
    for (const tenant of [
      '../../lever/v0/postings/globexsystems',
      'acme/networks',
      'acme..networks',
      'acme?x',
      '',
    ]) {
      const result = await adapter().discover!(h.ctx, h.board('greenhouse', tenant));
      expect(result).toMatchObject({ status: 'error', code: 'blocked', detail: 'invalid_board_token' });
    }
    expect(await adapter().discover!(h.ctx, h.board('lever', 'globexsystems'))).toMatchObject({
      status: 'error',
      code: 'blocked',
      detail: 'wrong_provider',
    });
    expect(h.server.control.requestLog()).toEqual([]);
  });

  it('retries a 5xx a bounded number of times and reports upstream_error', async () => {
    h.server.control.failBoard('greenhouse', 'acmenetworks', 503);
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    expect(result).toEqual({
      status: 'error',
      code: 'upstream_error',
      retryAfterSeconds: null,
      detail: 'http_503',
    });
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(3);
    expect(h.sleeps).toEqual([500, 1000]);
  });

  it('recovers when the provider heals between attempts', async () => {
    h.server.control.failBoard('greenhouse', 'acmenetworks', 502);
    const healing = adapter({
      sleep: (ms) => {
        h.server.control.healBoard('greenhouse', 'acmenetworks');
        return h.sleep(ms);
      },
    });
    const result = expectOk(await healing.discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(result.postings).toHaveLength(5);
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(2);
  });

  it('reports 429 as rate_limited with the Retry-After it was given', async () => {
    h.server.control.failBoard('greenhouse', 'acmenetworks', 429, { retryAfterSeconds: 900 });
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    expect(result).toEqual({
      status: 'error',
      code: 'rate_limited',
      retryAfterSeconds: 900,
      detail: 'http_429',
    });
    // Longer than the retry bound: one request, no waiting.
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(1);
    expect(h.sleeps).toEqual([]);
  });

  it('waits for a short Retry-After and then stops after the bounded retries', async () => {
    h.server.control.failBoard('greenhouse', 'acmenetworks', 429, { retryAfterSeconds: 2 });
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    expect(result).toMatchObject({ status: 'error', code: 'rate_limited', retryAfterSeconds: 2 });
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(3);
    expect(h.sleeps).toEqual([2000, 2000]);
  });

  it('reports 403 as blocked', async () => {
    h.server.control.failBoard('greenhouse', 'acmenetworks', 403);
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    expect(result).toMatchObject({ status: 'error', code: 'blocked', detail: 'http_403' });
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(1);
  });

  it('answers not_modified when the stored validator still matches, and ok again after a change', async () => {
    const greenhouse = adapter();
    const first = expectOk(await greenhouse.discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(first.etag).not.toBeNull();
    const board = h.board('greenhouse', 'acmenetworks', { etag: first.etag });
    expect(await greenhouse.discover!(h.ctx, board)).toEqual({ status: 'not_modified' });

    h.server.control.updatePosting('greenhouse', 'acmenetworks', '4012345102', {
      title: 'IT Support Engineer II',
    });
    const second = expectOk(await greenhouse.discover!(h.ctx, board));
    expect(second.etag).not.toBe(first.etag);
    expect(byId(second.postings, '4012345102').title).toBe('IT Support Engineer II');
    expect(byId(second.postings, '4012345102').revision).not.toBe(
      byId(first.postings, '4012345102').revision,
    );
    expect(byId(second.postings, '4012345101').revision).toBe(byId(first.postings, '4012345101').revision);
  });

  it('skips malformed postings, counts them and keeps the rest of the board', async () => {
    const { control } = h.server;
    const good = control.postings('greenhouse', 'acmenetworks')?.[0] ?? {};
    control.addPosting('greenhouse', 'acmenetworks', { id: 'not-a-number', title: 'Broken id' });
    control.addPosting('greenhouse', 'acmenetworks', { ...good, id: 4012345901, title: '' });
    control.addPosting('greenhouse', 'acmenetworks', {
      ...good,
      id: 4012345902,
      absolute_url: 'javascript:alert(1)',
    });
    control.addPosting('greenhouse', 'acmenetworks', { ...good, id: 4012345903, updated_at: 'last week' });
    control.addPosting('greenhouse', 'acmenetworks', {
      ...good,
      id: 4012345904,
      absolute_url: 'https://10.0.0.8/jobs/1',
    });
    control.addPosting('greenhouse', 'acmenetworks', 'just a string' as never);
    control.addPosting('greenhouse', 'acmenetworks', { ...good, id: 4012345905, title: 'Valid extra' });
    const result = expectOk(await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(result.skipped).toBe(5);
    expect(result.postings).toHaveLength(7);
    expect(byId(result.postings, '4012345905').title).toBe('Valid extra');
    // A timestamp only fills an optional field: an unreadable one costs the date, never the posting.
    expect(byId(result.postings, '4012345903')).toMatchObject({ title: good['title'], updatedAt: null });
    // The rejected items are named as far as an id can be read, so they are not taken for removed ...
    expect(result.skippedIds).toEqual(['not-a-number', '4012345901', '4012345902', '4012345904']);
    // ... and a listing that was not read completely is never pinned by its validator.
    expect(result.etag).toBeNull();
    const logged = h.logger.text();
    expect(logged).not.toContain('javascript:');
    expect(logged).not.toContain('Broken id');
  });

  it('reports a board whose items were all rejected as an error, never as an empty ok listing', async () => {
    const { control } = h.server;
    const jobs = control.postings('greenhouse', 'acmenetworks') ?? [];
    expect(jobs).toHaveLength(5);
    // The provider's own documented example has a plain-http link: every item fails the link rule.
    for (const job of jobs) {
      const id = (job as { id: number }).id;
      control.updatePosting('greenhouse', 'acmenetworks', String(id), {
        absolute_url: `http://boards.greenhouse.io/acmenetworks/jobs/${id}`,
      });
    }
    const result = await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks'));
    // `ok` with no postings (and the ETag) would make every job of the board look removed, and a
    // later 304 would keep it that way.
    expect(result).toEqual({
      status: 'error',
      code: 'invalid_response',
      retryAfterSeconds: null,
      detail: 'all_items_rejected',
    });
    expect(h.logger.text()).toContain('all_items_rejected');
  });

  it('keeps every posting when only a timestamp is spelled in an unexpected way', async () => {
    const { control } = h.server;
    const jobs = control.postings('greenhouse', 'acmenetworks') ?? [];
    for (const job of jobs) {
      control.updatePosting('greenhouse', 'acmenetworks', String((job as { id: number }).id), {
        // "-0500" instead of "-05:00": the format change that used to empty the board.
        updated_at: '2026-11-20T10:00:00-0500',
        first_published: 12,
      });
    }
    const result = expectOk(await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(result.skipped).toBe(0);
    expect(result.skippedIds).toEqual([]);
    expect(result.postings).toHaveLength(5);
    expect(result.etag).toMatch(/^W\/"/);
    for (const posting of result.postings) {
      expect(posting.updatedAt).toBe('2026-11-20T15:00:00.000Z');
    }
  });

  it('leaves out prospect posts and repeated ids without counting them as malformed', async () => {
    const { control } = h.server;
    const good = control.postings('greenhouse', 'acmenetworks')?.[0] ?? {};
    control.addPosting('greenhouse', 'acmenetworks', { ...good, id: 4012345910, internal_job_id: null });
    control.addPosting('greenhouse', 'acmenetworks', { ...good, title: 'Same id again' });
    const result = expectOk(await adapter().discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    expect(result.skipped).toBe(0);
    expect(result.postings).toHaveLength(5);
    expect(byId(result.postings, '4012345101').title).toBe('Network Engineer');
  });

  it('uses the board record for a missing company name and reads workplace metadata', async () => {
    const { control } = h.server;
    control.updatePosting('greenhouse', 'acmenetworks', '4012345101', {
      company_name: null,
      metadata: [
        { id: 1, name: 'Workplace Type', value: 'Hybrid', value_type: 'single_select' },
        { id: 2, name: 'Employment Type', value: ['Contract'], value_type: 'multi_select' },
        { id: 3, name: 'Cost centre', value: 4410, value_type: 'number' },
      ],
      pay_input_ranges: [{ min_cents: 1500000, max_cents: 2000000, currency_type: 'AED', title: 'Base' }],
    });
    const board = h.board('greenhouse', 'acmenetworks', { companyName: 'Acme Networks FZ-LLC' });
    const posting = byId(expectOk(await adapter().discover!(h.ctx, board)).postings, '4012345101');
    expect(posting).toMatchObject({
      company: 'Acme Networks FZ-LLC',
      workMode: 'hybrid',
      employmentType: 'contract',
      compensation: { min: 15000, max: 20000, currency: 'AED', period: null },
    });
  });

  it('rejects a response that is larger than the cap', async () => {
    const result = await adapter({ http: { maxBytes: 2_000 } }).discover!(
      h.ctx,
      h.board('greenhouse', 'acmenetworks'),
    );
    expect(result).toEqual({
      status: 'error',
      code: 'invalid_response',
      retryAfterSeconds: null,
      detail: 'response_too_large',
    });
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(1);
  });

  it('reports a timeout without retrying', async () => {
    h.server.control.setDelay(400);
    const result = await adapter({ http: { timeoutMs: 60 } }).discover!(
      h.ctx,
      h.board('greenhouse', 'acmenetworks'),
    );
    expect(result).toEqual({ status: 'error', code: 'timeout', retryAfterSeconds: null, detail: 'timeout' });
    expect(h.requests('greenhouse', 'acmenetworks')).toBe(1);
  });

  it('stops when the caller aborts', async () => {
    h.server.control.setDelay(400);
    const controller = new AbortController();
    const pending = adapter().discover!(
      { ...h.ctx, signal: controller.signal },
      h.board('greenhouse', 'acmenetworks'),
    );
    setTimeout(() => controller.abort(), 30);
    expect(await pending).toMatchObject({ status: 'error', code: 'timeout', detail: 'aborted' });
  });

  it('never follows a redirect and never parses an answer that is not the documented JSON', async () => {
    const answers: Record<string, (res: Parameters<Parameters<typeof startScriptedServer>[0]>[1]) => void> = {
      redirect: (res) =>
        res.writeHead(302, { location: '/greenhouse/v1/boards/other/jobs?content=true' }).end(),
      offsite: (res) =>
        res.writeHead(301, { location: 'https://boards-api.greenhouse.io/v1/boards/x/jobs' }).end(),
      html: (res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Sign in</html>'),
      broken: (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{"jobs": [1, 2'),
      shape: (res) => sendJson(res, 200, { postings: [] }),
      list: (res) => sendJson(res, 200, [{ id: 1 }]),
      created: (res) => sendJson(res, 201, { jobs: [] }),
      empty: (res) => sendJson(res, 200, { jobs: [], meta: { total: 0 } }),
    };
    const server = await startScriptedServer((hit, res) => {
      const board = /boards\/([^/]+)\/jobs/.exec(hit.url)?.[1] ?? '';
      const answer = answers[board];
      if (answer === undefined) sendJson(res, 200, { jobs: [], reached: true });
      else answer(res);
    });
    try {
      const ctx = { ...h.ctx, environment: { ...h.environment, feedsBaseUrl: `${server.url}/feeds` } };
      const greenhouse = adapter();
      const run = (tenant: string) => greenhouse.discover!(ctx, h.board('greenhouse', tenant));
      expect(await run('redirect')).toMatchObject({
        status: 'error',
        code: 'blocked',
        detail: 'redirect_refused',
      });
      expect(await run('offsite')).toMatchObject({
        status: 'error',
        code: 'blocked',
        detail: 'redirect_refused',
      });
      expect(await run('html')).toMatchObject({
        status: 'error',
        code: 'invalid_response',
        detail: 'not_json',
      });
      expect(await run('broken')).toMatchObject({
        status: 'error',
        code: 'invalid_response',
        detail: 'invalid_json',
      });
      expect(await run('shape')).toMatchObject({
        status: 'error',
        code: 'invalid_response',
        detail: 'unexpected_shape',
      });
      expect(await run('list')).toMatchObject({
        status: 'error',
        code: 'invalid_response',
        detail: 'unexpected_shape',
      });
      expect(await run('created')).toMatchObject({
        status: 'error',
        code: 'invalid_response',
        detail: 'http_201',
      });
      expect(await run('empty')).toEqual({
        status: 'ok',
        postings: [],
        etag: null,
        skipped: 0,
        skippedIds: [],
      });
      expect(server.hits.map((hit) => hit.url)).toEqual(
        ['redirect', 'offsite', 'html', 'broken', 'shape', 'list', 'created', 'empty'].map(
          (board) => `/feeds/greenhouse/v1/boards/${board}/jobs?content=true`,
        ),
      );
      expect(server.hits.every((hit) => hit.method === 'GET' && hit.body === '')).toBe(true);
    } finally {
      await server.close();
    }
  });

  it('keeps the rate limit when the clock of a call is not the system clock and no sleep is injected', async () => {
    // No `sleep` and no `clock` option: the pauses are real, whatever clock the context carries.
    const greenhouse = createGreenhouseAdapter({ http: { rateLimit: { perSecond: 20, burst: 1 } } });
    const clockBefore = h.clock.now().getTime();
    const startedAt = performance.now();
    for (let i = 0; i < 4; i += 1) {
      expectOk(await greenhouse.discover!(h.ctx, h.board('greenhouse', 'acmenetworks')));
    }
    // Three waits of 50 ms. With the pauses switched off this took a few milliseconds.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(120);
    // The clock of the context is read, never moved.
    expect(h.clock.now().getTime()).toBe(clockBefore);
  });

  it('keeps one request at a time when every call brings a new clock object', async () => {
    let inFlight = 0;
    let peak = 0;
    const server = await startScriptedServer((_hit, res) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      setTimeout(() => {
        inFlight -= 1;
        sendJson(res, 200, { jobs: [] });
      }, 10);
    });
    try {
      const greenhouse = adapter({ http: { rateLimit: { perSecond: 1000, burst: 1000 } } });
      const environment = { ...h.environment, feedsBaseUrl: server.url };
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          greenhouse.discover!(
            // A decorated clock, a per-job context: a new object on every call.
            { ...h.ctx, environment: { ...environment }, clock: { now: () => new Date() } },
            h.board('greenhouse', 'acme'),
          ),
        ),
      );
      expect(results.every((result) => result.status === 'ok')).toBe(true);
      expect(server.hits).toHaveLength(12);
      // The adapter is configured for one request at a time, across all calls.
      expect(peak).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('refuses the real provider in the test environment unless a test asks for it', async () => {
    const environment = { ...h.environment, feedsBaseUrl: null };
    const result = await adapter().discover!(
      { ...h.ctx, environment },
      h.board('greenhouse', 'acmenetworks'),
    );
    expect(result).toEqual({
      status: 'error',
      code: 'blocked',
      retryAfterSeconds: null,
      detail: 'real_network_disabled_in_test',
    });
    // The switch exists, and an aborted call shows it is honoured without touching the network.
    const live = await adapter({ allowLiveHostsInTest: true }).discover!(
      { ...h.ctx, environment, signal: AbortSignal.abort() },
      h.board('greenhouse', 'acmenetworks'),
    );
    expect(live).toMatchObject({ status: 'error', code: 'timeout', detail: 'aborted' });
    expect(h.server.control.requestLog()).toEqual([]);
  });

  it('refuses unusable tuning when the adapter is built, not on the first request', () => {
    expect(() => createGreenhouseAdapter({ http: { maxConcurrent: 0 } })).toThrow(RangeError);
    expect(() => createGreenhouseAdapter({ http: { timeoutMs: 500_000 } })).toThrow(RangeError);
    expect(() => createGreenhouseAdapter({ http: { rateLimit: { perSecond: 0, burst: 1 } } })).toThrow(
      RangeError,
    );
  });

  it('throws in production when fixture feeds are configured, and requests nothing', async () => {
    const environment = { ...h.environment, env: 'production' as const };
    const greenhouse = adapter();
    expect(() => greenhouse.hosts(environment)).toThrow(AppError);
    await expect(
      greenhouse.discover!({ ...h.ctx, environment }, h.board('greenhouse', 'acmenetworks')),
    ).rejects.toMatchObject({ name: 'AppError', code: 'feature_disabled' });
    expect(h.server.control.requestLog()).toEqual([]);
  });

  it('logs ids, counts and codes only', async () => {
    const board = h.board('greenhouse', 'acmenetworks', { id: '0b0e6a1c-6f0d-4b52-9d43-2d1f6a7c8e90' });
    await adapter().discover!(h.ctx, board);
    h.server.control.failBoard('greenhouse', 'acmenetworks', 404);
    await adapter().discover!(h.ctx, board);
    const text = h.logger.text();
    expect(text).toContain('feed discover ok');
    expect(text).toContain('feed discover failed');
    expect(text).toContain('0b0e6a1c-6f0d-4b52-9d43-2d1f6a7c8e90');
    expect(text).not.toContain('http://');
    expect(text).not.toContain('Network Engineer');
    expect(text).not.toContain('content=true');
  });
});
