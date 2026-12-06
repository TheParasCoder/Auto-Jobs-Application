// Discovery over HTTP: search runs, results, jobs, counters, portals (30-api section 5).
import { routes } from '@jaa/contracts';
import type {
  Counters,
  JobDetail,
  MatchResult,
  PortalList,
  SearchLatest,
  SearchResult,
  SearchResultsPage,
  SearchRun,
  SourceList,
} from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { createTestContext, createUser, runJobsUntilIdle, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import { canonicalJobs, jobs, killSwitches, searchRuns } from '@jaa/db';
import { FEED_SCENARIOS } from '@jaa/fixtures/feeds';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/index';
import {
  candidatePreferences,
  insertApplication,
  jobOfPosting,
  onboardCandidate,
  savePreferences,
  withAllProviders,
} from './discovery-support';
import { bearer, BUILD_SHA, errorOf, SOME_UUID, withConfig } from './support';

let t: TestContext;
let ctx: AppContext;
let app: FastifyInstance;
let alice: SignedIn;
let bob: SignedIn;
let keyCounter = 0;

function idempotencyKey(): string {
  keyCounter += 1;
  return `discovery-test-key-${String(keyCounter).padStart(6, '0')}`;
}

function get(user: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(user.accessToken) });
}

function send(
  user: SignedIn,
  method: 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: unknown,
  key?: string,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: { ...bearer(user.accessToken), ...(key === undefined ? {} : { 'idempotency-key': key }) },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

/** Starts a search, lets the worker finish it and returns the finished run. */
async function search(user: SignedIn, body: Record<string, unknown> = {}): Promise<SearchRun> {
  // A new run is told apart from the previous one by its creation time.
  t.clock.advance(1_000);
  const started = await send(user, 'POST', routes.searchStart.path, body, idempotencyKey());
  expect(started.statusCode, started.body).toBe(202);
  await runJobsUntilIdle(ctx);
  const done = await get(user, `/v1/searches/${started.json<SearchRun>().id}`);
  expect(done.statusCode).toBe(200);
  return done.json<SearchRun>();
}

async function results(user: SignedIn, runId: string, query = ''): Promise<SearchResult[]> {
  const response = await get(user, `/v1/searches/${runId}/results?limit=100${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<SearchResultsPage>().items;
}

function named(items: readonly SearchResult[], title: string, company: string): SearchResult[] {
  return items.filter((item) => item.job.title === title && item.job.company === company);
}

function one(items: readonly SearchResult[], title: string, company: string): SearchResult {
  const hits = named(items, title, company);
  expect(hits, `${title} at ${company}`).toHaveLength(1);
  return hits[0] as SearchResult;
}

function expectedScore(match: MatchResult): { score: number; coverage: number } {
  let weighted = 0;
  let known = 0;
  for (const signal of Object.values(match.signals)) {
    if (!signal.known || signal.score === null) continue;
    weighted += signal.weight * signal.score;
    known += signal.weight;
  }
  return { score: known === 0 ? 0 : Math.round((1000 * weighted) / known) / 10, coverage: known / 100 };
}

async function importJob(user: SignedIn, body: Record<string, unknown>): Promise<LightMyRequestResponse> {
  return send(user, 'POST', routes.jobImportManual.path, body, idempotencyKey());
}

beforeAll(async () => {
  t = await createTestContext();
  ctx = withAllProviders(t);
  // The limits have their own tests; here many searches are started by the same user.
  app = buildApp(
    withConfig(ctx, {
      rateLimits: {
        general: { max: 100_000, windowSeconds: 60 },
        searchStarts: { max: 100_000, windowSeconds: 3_600 },
      },
    }),
    { build: BUILD_SHA },
  );
  alice = await signInAs(ctx, 'demo-candidate-1');
  bob = await signInAs(ctx, 'demo-candidate-2');
  await onboardCandidate(ctx, alice.userId);
  await onboardCandidate(ctx, bob.userId);
});

afterAll(async () => {
  await app.close();
  await t.close();
});

describe('search runs', () => {
  it('needs completed onboarding', async () => {
    const fresh = await createUser(ctx);
    const carol = await signInAs(ctx, fresh.subject);
    const refused = await send(carol, 'POST', routes.searchStart.path, {}, idempotencyKey());
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('onboarding_incomplete');

    await onboardCandidate(ctx, carol.userId, { skipQuestionnaire: true });
    const still = await send(carol, 'POST', routes.searchStart.path, {}, idempotencyKey());
    expect(errorOf(still)).toMatchObject({
      code: 'onboarding_incomplete',
      details: { missing: ['questionnaire'] },
    });
    const created = await ctx.db.select().from(searchRuns).where(eq(searchRuns.userId, carol.userId));
    expect(created).toEqual([]);
    expect((await get(carol, routes.searchLatest.path)).json<SearchLatest>()).toEqual({ run: null });
  });

  it('snapshots the effective parameters and is idempotent', async () => {
    const missingKey = await send(alice, 'POST', routes.searchStart.path, {});
    expect(errorOf(missingKey).code).toBe('idempotency_key_required');

    t.clock.advance(1_000);
    const key = idempotencyKey();
    const body = { routeFilter: 'easy_onsite', titles: ['Network Engineer'] };
    const first = await send(alice, 'POST', routes.searchStart.path, body, key);
    expect(first.statusCode).toBe(202);
    const run = first.json<SearchRun>();
    expect(run).toMatchObject({
      status: 'queued',
      counts: { postingsFound: 0, uniqueMatches: 0, ready: 0, needsReview: 0, excluded: 0 },
      coverage: [],
      startedAt: null,
      params: {
        routeFilter: 'easy_onsite',
        boardIds: 'all',
        titles: ['Network Engineer'],
        titlesSource: 'explicit',
        locations: [{ city: 'Dubai', country: 'AE' }],
        preferences: candidatePreferences(),
      },
    });

    const replay = await send(alice, 'POST', routes.searchStart.path, body, key);
    expect(replay.statusCode).toBe(202);
    expect(replay.json<SearchRun>().id).toBe(run.id);
    // The same request under a new key while the first run is still waiting: still one run.
    const again = await send(alice, 'POST', routes.searchStart.path, body, idempotencyKey());
    expect(again.json<SearchRun>().id).toBe(run.id);
    const reuse = await send(alice, 'POST', routes.searchStart.path, { routeFilter: 'all' }, key);
    expect(errorOf(reuse).code).toBe('idempotency_key_reuse');

    const queued = await ctx.db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(and(eq(jobs.kind, 'search.execute'), eq(jobs.status, 'queued')));
    expect(queued.map((job) => job.payload)).toEqual([{ runId: run.id }]);

    const unknownBoard = await send(
      alice,
      'POST',
      routes.searchStart.path,
      { boardIds: [SOME_UUID] },
      idempotencyKey(),
    );
    expect(errorOf(unknownBoard).code).toBe('validation_failed');

    await runJobsUntilIdle(ctx);
    const done = (await get(alice, `/v1/searches/${run.id}`)).json<SearchRun>();
    expect(['completed', 'partial']).toContain(done.status);
    expect(done.finishedAt).not.toBeNull();
    // A later edit of the preferences does not change what this run was started with.
    await savePreferences(ctx, alice.userId, candidatePreferences({ targetTitles: ['Chef'] }));
    expect((await get(alice, `/v1/searches/${run.id}`)).json<SearchRun>().params).toEqual(run.params);
    await savePreferences(ctx, alice.userId, candidatePreferences());

    // Running the job a second time changes nothing.
    await ctx.queue.enqueue(ctx.db, { kind: 'search.execute', payload: { runId: run.id } });
    await runJobsUntilIdle(ctx);
    expect((await get(alice, `/v1/searches/${run.id}`)).json<SearchRun>()).toEqual(done);
  });

  it('returns results and names the failing board in a partial run', async () => {
    const run = await search(alice);
    expect(run.status).toBe('partial');
    expect(run.errorCode).toBeNull();
    expect(run.coverage).toHaveLength(6);
    const offline = run.coverage.find((entry) => entry.boardId === t.seeded.boards['lever/umbrella-offline']);
    expect(offline).toEqual({
      boardId: t.seeded.boards['lever/umbrella-offline'],
      state: 'failed',
      lastSuccessAt: null,
      errorCode: 'upstream_error',
    });
    const others = run.coverage.filter((entry) => entry !== offline);
    expect(others.every((entry) => entry.state === 'fresh' && entry.errorCode === null)).toBe(true);
    expect(others.every((entry) => entry.lastSuccessAt !== null)).toBe(true);

    const items = await results(alice, run.id);
    expect(items.length).toBeGreaterThan(10);
    expect(run.counts.uniqueMatches).toBe(items.length);

    const latest = (await get(alice, routes.searchLatest.path)).json<SearchLatest>();
    expect(latest.run?.id).toBe(run.id);
    const sources = (await get(alice, routes.sourcesList.path)).json<SourceList>();
    expect(sources.boards.find((board) => board.companyName === 'Umbrella Facilities')?.coverage.state).toBe(
      'failed',
    );

    // Without the failing board the same search is complete.
    const healthy = Object.entries(t.seeded.boards)
      .filter(([key]) => key !== 'lever/umbrella-offline')
      .map(([, id]) => id);
    const complete = await search(alice, { boardIds: healthy });
    expect(complete.status).toBe('completed');
    expect(complete.coverage).toHaveLength(5);
  });

  it('fails when nothing could be evaluated', async () => {
    const offlineOnly = [t.seeded.boards['lever/umbrella-offline']];
    const run = await search(bob, { boardIds: offlineOnly });
    expect(run).toMatchObject({
      status: 'failed',
      errorCode: 'source_unavailable',
      counts: { uniqueMatches: 0 },
    });
    expect(await results(bob, run.id)).toEqual([]);
    // A portal-only selection has no feed to evaluate and is not an error.
    const none = await search(bob, { boardIds: [] });
    expect(none).toMatchObject({ status: 'completed', coverage: [], counts: { uniqueMatches: 0 } });
  });

  it('shows a job found on two sources once, and no unrelated role', async () => {
    const run = await search(alice);
    const items = await results(alice, run.id);
    const merged = one(items, 'Network Engineer', 'Acme Networks');
    expect(merged.aliasCount).toBe(2);
    expect(merged.sourceLabel).toBe('feed');
    expect(one(items, 'Network Administrator', 'Globex Systems').aliasCount).toBe(2);
    expect(new Set(items.map((item) => item.job.id)).size).toBe(items.length);

    const titles = items.map((item) => item.job.title);
    for (const unrelated of FEED_SCENARIOS.unrelated) expect(titles).not.toContain(unrelated.title);
    expect(items.every((item) => item.match.relevant)).toBe(true);
    // 22 feed jobs exist; the three unrelated roles are not matches at all, in any classification.
    const stored = await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.sourceKind, 'feed'));
    expect(stored).toHaveLength(22);
    expect(items).toHaveLength(19);
    expect(run.counts.postingsFound).toBe(21);
  });

  it('ranks deterministically and explains every score', async () => {
    const first = await search(alice);
    const second = await search(alice);
    const a = await results(alice, first.id);
    const b = await results(alice, second.id);
    expect(b.map((item) => [item.job.id, item.match])).toEqual(a.map((item) => [item.job.id, item.match]));

    for (let i = 0; i < a.length; i += 1) {
      const item = a[i] as SearchResult;
      // The score is exactly the weighted average of the known signals; unknown ones only lower coverage.
      expect(expectedScore(item.match).score).toBe(item.match.score);
      expect(expectedScore(item.match).coverage).toBeCloseTo(item.match.coverage, 5);
      expect(item.match.reasons.length).toBeGreaterThan(0);
      const { skills, title, location, experience, compensation } = item.match.signals;
      expect([skills.weight, title.weight, location.weight, experience.weight, compensation.weight]).toEqual([
        35, 25, 20, 15, 5,
      ]);
      const previous = a[i - 1];
      if (previous === undefined) continue;
      const order =
        previous.match.score - item.match.score ||
        previous.match.coverage - item.match.coverage ||
        (previous.job.id < item.job.id ? 1 : -1);
      expect(order, `${previous.job.title} before ${item.job.title}`).toBeGreaterThan(0);
    }
    // The best match is the candidate's own title in the target city.
    expect(a[0]?.job).toMatchObject({ title: 'IT Support Engineer', city: 'Dubai' });
    expect(a[0]?.match.signals.title).toMatchObject({ known: true, score: 1 });
  });

  it('pages through the results and filters by classification', async () => {
    const run = await search(alice);
    const all = await results(alice, run.id);
    const paged: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url: string = `/v1/searches/${run.id}/results?limit=7${cursor === null ? '' : `&cursor=${cursor}`}`;
      const page = (await get(alice, url)).json<SearchResultsPage>();
      expect(page.items.length).toBeLessThanOrEqual(7);
      paged.push(...page.items.map((item) => item.job.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null && pages < 10);
    expect(paged).toEqual(all.map((item) => item.job.id));
    expect(pages).toBe(Math.ceil(all.length / 7));

    const review = await results(alice, run.id, '&classification=needs_review');
    expect(review.length).toBeGreaterThan(0);
    expect(review.every((item) => item.match.classification === 'needs_review')).toBe(true);
    expect(review.length).toBe(run.counts.needsReview);

    const broken = await get(alice, `/v1/searches/${run.id}/results?cursor=bm90LWEtY3Vyc29y`);
    expect(errorOf(broken).code).toBe('validation_failed');
    // Somebody else's run does not exist for this user.
    expect((await get(bob, `/v1/searches/${run.id}`)).statusCode).toBe(404);
    expect((await get(bob, `/v1/searches/${run.id}/results`)).statusCode).toBe(404);
    expect((await get(bob, `/v1/counters?runId=${run.id}`)).statusCode).toBe(404);
  });
});

describe('probable duplicates', () => {
  it('flags the pair, merges it only for the user who says so, and can be undone or dismissed', async () => {
    const run = await search(alice);
    const before = await results(alice, run.id);
    const pair = named(before, 'IT Support Engineer', 'Globex Systems');
    expect(pair).toHaveLength(2);
    const flagged = pair.find((item) => item.probableDuplicateOf !== null);
    const kept = pair.find((item) => item.probableDuplicateOf === null);
    if (flagged === undefined || kept === undefined) throw new Error('expected exactly one flagged result');
    expect(flagged.probableDuplicateOf?.id).toBe(kept.job.id);
    expect(flagged.match.classification).toBe('needs_review');
    expect(flagged.match.missingRequirements.join(' ')).toMatch(/duplicate/i);
    expect(kept.match.classification).toBe('ready');
    expect(flagged.aliasCount).toBe(1);
    expect(before.filter((item) => item.probableDuplicateOf !== null)).toHaveLength(1);
    // Flagged is not merged: both are separate jobs with their own source.
    const { first, second } = FEED_SCENARIOS.probableDuplicate;
    expect((await jobOfPosting(ctx, first))?.job.id).not.toBe((await jobOfPosting(ctx, second))?.job.id);

    const bobRun = await search(bob);
    expect(named(await results(bob, bobRun.id), 'IT Support Engineer', 'Globex Systems')).toHaveLength(2);

    // Merge, for Alice only.
    const merged = await send(alice, 'POST', `/v1/jobs/${flagged.job.id}/merge`, { intoJobId: kept.job.id });
    expect(merged.statusCode).toBe(204);
    const afterMerge = await results(alice, run.id);
    const single = one(afterMerge, 'IT Support Engineer', 'Globex Systems');
    expect(single.job.id).toBe(kept.job.id);
    expect(single.aliasCount).toBe(2);
    const mergedRun = (await get(alice, `/v1/searches/${run.id}`)).json<SearchRun>();
    expect(mergedRun.counts.uniqueMatches).toBe(run.counts.uniqueMatches - 1);
    expect(mergedRun.counts.postingsFound).toBe(run.counts.postingsFound);
    expect(mergedRun.counts.needsReview).toBe(run.counts.needsReview - 1);
    const detail = (await get(alice, `/v1/jobs/${flagged.job.id}`)).json<JobDetail>();
    expect(detail.mergedIntoJobId).toBe(kept.job.id);
    // A new search of hers shows one job; Bob still has two and the shared data is untouched.
    expect(
      named(await results(alice, (await search(alice)).id), 'IT Support Engineer', 'Globex Systems'),
    ).toHaveLength(1);
    expect(named(await results(bob, bobRun.id), 'IT Support Engineer', 'Globex Systems')).toHaveLength(2);
    expect((await get(bob, `/v1/jobs/${flagged.job.id}`)).json<JobDetail>().mergedIntoJobId).toBeNull();
    expect((await jobOfPosting(ctx, second))?.aliases).toHaveLength(1);

    const self = await send(alice, 'POST', `/v1/jobs/${kept.job.id}/merge`, { intoJobId: kept.job.id });
    expect(errorOf(self).code).toBe('validation_failed');
    const reversed = await send(alice, 'POST', `/v1/jobs/${kept.job.id}/merge`, {
      intoJobId: flagged.job.id,
    });
    expect(errorOf(reversed).code).toBe('conflict');

    // Undo.
    expect((await send(alice, 'DELETE', `/v1/jobs/${flagged.job.id}/merge`)).statusCode).toBe(204);
    const afterUndo = await results(alice, run.id);
    expect(named(afterUndo, 'IT Support Engineer', 'Globex Systems')).toHaveLength(2);
    expect(afterUndo.find((item) => item.job.id === flagged.job.id)?.probableDuplicateOf?.id).toBe(
      kept.job.id,
    );

    // "Not the same job": the question is closed and no longer holds the result in review.
    const dismissed = await send(alice, 'POST', `/v1/jobs/${flagged.job.id}/dismiss-duplicate`, {
      ofJobId: kept.job.id,
    });
    expect(dismissed.statusCode).toBe(204);
    const afterDismiss = (await results(alice, run.id)).find((item) => item.job.id === flagged.job.id);
    expect(afterDismiss?.probableDuplicateOf).toBeNull();
    expect(afterDismiss?.match.classification).toBe('ready');
    expect(afterDismiss?.match.score).toBe(flagged.match.score);
    const next = await results(alice, (await search(alice)).id);
    expect(named(next, 'IT Support Engineer', 'Globex Systems')).toHaveLength(2);
    expect(next.filter((item) => item.probableDuplicateOf !== null)).toEqual([]);
  });
});

describe('manual import, routes and filters', () => {
  const posting = {
    url: 'https://careers.contoso.example/jobs/it-support-engineer-4471?utm_source=newsletter',
    title: '  IT Support Engineer ',
    company: 'Contoso Trading',
    locationText: 'Dubai, UAE',
    descriptionText: 'Support Microsoft 365, Active Directory, DNS and DHCP for 200 users.',
  };

  it('rejects dangerous links', async () => {
    const before = await ctx.db.select({ id: canonicalJobs.id }).from(canonicalJobs);
    const dangerous = [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'http://careers.contoso.example/jobs/1',
      'https://127.0.0.1/jobs/1',
      'https://10.0.0.8/jobs/1',
      'https://[::1]/jobs/1',
      'https://localhost/jobs/1',
      'https://intranet/jobs/1',
      'https://jobs.corp.internal/1',
      'https://user:secret@careers.contoso.example/jobs/1',
      'https://careers.contoso.example:8443/jobs/1',
      'https://careers.contoso.example\\@evil.example/jobs/1',
      '//careers.contoso.example/jobs/1',
      'not a link',
    ];
    for (const url of dangerous) {
      const refused = await importJob(alice, { ...posting, url });
      expect(refused.statusCode, url).toBe(422);
      expect(errorOf(refused).code, url).toBe('url_rejected');
      // The refusal explains itself without echoing the link.
      expect(refused.body).not.toContain('secret');
    }
    const blank = await importJob(alice, { ...posting, title: '   ' });
    expect(errorOf(blank).code).toBe('validation_failed');
    expect(await ctx.db.select({ id: canonicalJobs.id }).from(canonicalJobs)).toHaveLength(before.length);
  });

  it('keeps a manual entry private, unverified and out of auto-apply', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const created = await importJob(alice, { ...posting, portal: 'linkedin' });
    expect(created.statusCode, created.body).toBe(201);
    const job = created.json<JobDetail>();
    expect(job).toMatchObject({
      title: 'IT Support Engineer',
      company: 'Contoso Trading',
      city: 'Dubai',
      country: 'AE',
      sourceKind: 'manual',
      status: 'active',
      route: { type: 'unknown', evidence: { source: 'none' } },
      sourceRoute: { type: 'unknown', evidence: { source: 'none' } },
      routeLabel: null,
      applyUrl: null,
      application: null,
    });
    expect(job.route.evidence.detail).toMatch(/Manual entry/);
    expect(job.sources).toHaveLength(1);
    expect(job.sources[0]).toMatchObject({ provider: 'manual', boardId: null });
    expect(job.autoEligibility.eligible).toBe(false);
    expect(job.autoEligibility.blockers.length).toBeGreaterThan(0);
    // The link is stored, never requested.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    // The same link again (tracking parameter or not) is the same entry.
    const again = await importJob(alice, { ...posting, url: posting.url.replace(/\?.*$/, '') });
    expect(again.json<JobDetail>().id).toBe(job.id);

    // Nobody else can see it, label it, merge it or find it.
    expect((await get(bob, `/v1/jobs/${job.id}`)).statusCode).toBe(404);
    expect(errorOf(await get(bob, `/v1/jobs/${job.id}`)).code).toBe('not_found');
    const label = await send(bob, 'PUT', `/v1/jobs/${job.id}/route-label`, { label: 'native' });
    expect(label.statusCode).toBe(404);
    const shared = await jobOfPosting(ctx, FEED_SCENARIOS.sharedRequisition);
    const sharedId = shared?.job.id ?? '';
    expect((await send(bob, 'POST', `/v1/jobs/${job.id}/merge`, { intoJobId: sharedId })).statusCode).toBe(
      404,
    );
    expect((await send(bob, 'POST', `/v1/jobs/${sharedId}/merge`, { intoJobId: job.id })).statusCode).toBe(
      404,
    );
    expect(
      (await send(bob, 'POST', `/v1/jobs/${sharedId}/dismiss-duplicate`, { ofJobId: job.id })).statusCode,
    ).toBe(404);
    expect((await send(bob, 'DELETE', `/v1/jobs/${job.id}/merge`)).statusCode).toBe(404);
    const bobItems = await results(bob, (await search(bob)).id);
    expect(bobItems.some((item) => item.job.id === job.id || item.sourceLabel === 'manual')).toBe(false);
    // The same link imported by Bob is his own, separate entry.
    const bobs = (await importJob(bob, posting)).json<JobDetail>();
    expect(bobs.id).not.toBe(job.id);
    expect((await get(alice, `/v1/jobs/${bobs.id}`)).statusCode).toBe(404);
    const [row] = await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.id, job.id));
    expect(row).toMatchObject({ ownerUserId: alice.userId, sourceKind: 'manual' });
  });

  it('separates Easy / on-site from All, and a user label moves a job without verifying it', async () => {
    const imported = (await importJob(alice, posting)).json<JobDetail>();
    const run = await search(alice, { routeFilter: 'easy_onsite' });
    const all = await results(alice, run.id, '&route=all');
    const easy = await results(alice, run.id);
    expect(await results(alice, run.id, '&route=easy_onsite')).toEqual(easy);

    expect(easy.length).toBeGreaterThan(0);
    expect(easy.length).toBeLessThan(all.length);
    expect(easy.every((item) => item.job.route.type === 'native')).toBe(true);
    const easyIds = new Set(easy.map((item) => item.job.id));
    const onlyInAll = all.filter((item) => !easyIds.has(item.job.id));
    expect(onlyInAll.every((item) => item.job.route.type !== 'native')).toBe(true);
    expect(onlyInAll.map((item) => item.job.route.type).sort()).toEqual(['external', 'external', 'unknown']);
    expect(all.filter((item) => easyIds.has(item.job.id))).toEqual(easy);
    // The run's counters describe the list of its own filter.
    expect(run.counts.uniqueMatches).toBe(easy.length);
    expect(run.counts.ready + run.counts.needsReview + run.counts.excluded).toBe(easy.length);

    // The manual entry is a match, shown under All with its badge, and waits for a route label.
    const manual = all.find((item) => item.job.id === imported.id);
    expect(manual).toMatchObject({
      sourceLabel: 'manual',
      aliasCount: 1,
      job: { sourceKind: 'manual', route: { type: 'unknown', evidence: { source: 'none' } } },
      match: { autoEligible: false, classification: 'needs_review' },
    });
    expect(manual?.match.missingRequirements.join(' ')).toMatch(/route is unknown/i);
    expect(easyIds.has(imported.id)).toBe(false);

    const labelled = await send(alice, 'PUT', `/v1/jobs/${imported.id}/route-label`, { label: 'native' });
    expect(labelled.statusCode, labelled.body).toBe(200);
    expect(labelled.json<JobDetail>()).toMatchObject({
      routeLabel: 'native',
      route: { type: 'native', evidence: { source: 'user_label' } },
      // What the source says is unchanged: the label is the candidate's, not evidence.
      sourceRoute: { type: 'unknown', evidence: { source: 'none' } },
      sourceKind: 'manual',
      autoEligibility: { eligible: false },
    });
    const easyNow = await results(alice, run.id);
    const moved = easyNow.find((item) => item.job.id === imported.id);
    expect(moved).toMatchObject({
      sourceLabel: 'manual',
      job: { route: { type: 'native', evidence: { source: 'user_label' } } },
      match: { autoEligible: false },
    });
    expect(easyNow).toHaveLength(easy.length + 1);
    const counted = (await get(alice, `/v1/searches/${run.id}`)).json<SearchRun>().counts;
    expect(counted.uniqueMatches).toBe(easy.length + 1);
    // A new search under Easy / on-site has it too, still not eligible for auto-apply.
    const next = await results(alice, (await search(alice, { routeFilter: 'easy_onsite' })).id);
    const again = next.find((item) => item.job.id === imported.id);
    expect(again?.match.autoEligible).toBe(false);
    expect(again?.match.autoBlockers.join(' ')).toMatch(/not verified by an integration/);
    expect(again?.match.missingRequirements.join(' ')).not.toMatch(/route is unknown/i);

    // "external" takes a native job out of Easy / on-site; a route the integration verified is not overridden.
    const globex = one(easy, 'Network Administrator', 'Globex Systems');
    await send(alice, 'PUT', `/v1/jobs/${globex.job.id}/route-label`, { label: 'external' });
    const verified = one(easy, 'Network Engineer', 'Acme Networks');
    const kept = await send(alice, 'PUT', `/v1/jobs/${verified.job.id}/route-label`, { label: 'external' });
    expect(kept.json<JobDetail>().route).toMatchObject({
      type: 'native',
      evidence: { source: 'integration_verified' },
    });
    const relabelled = new Set((await results(alice, run.id)).map((item) => item.job.id));
    expect(relabelled.has(globex.job.id)).toBe(false);
    expect(relabelled.has(verified.job.id)).toBe(true);
    // Bob's view of the shared job is not affected by Alice's label.
    const bobView = (await get(bob, `/v1/jobs/${globex.job.id}`)).json<JobDetail>();
    expect(bobView).toMatchObject({ routeLabel: null, route: { type: 'native' } });

    for (const id of [imported.id, globex.job.id, verified.job.id]) {
      const cleared = await send(alice, 'PUT', `/v1/jobs/${id}/route-label`, { label: null });
      expect(cleared.json<JobDetail>().routeLabel).toBeNull();
    }
    expect(await results(alice, run.id)).toEqual(easy);
  });
});

describe('job detail and auto-apply eligibility', () => {
  it('takes eligibility from the policy, never from the score or a label', async () => {
    const run = await search(alice);
    const items = await results(alice, run.id);
    const verified = one(items, 'Network Engineer', 'Acme Networks');
    expect(verified.match).toMatchObject({ autoEligible: true, autoBlockers: [] });
    const detail = (await get(alice, `/v1/jobs/${verified.job.id}`)).json<JobDetail>();
    expect(detail.sources.map((source) => source.provider).sort()).toEqual(['greenhouse', 'sample_employer']);
    expect(detail).toMatchObject({
      requisitionId: 'REQ-1042',
      sourceRoute: { type: 'native', evidence: { source: 'integration_verified' } },
      autoEligibility: { eligible: true, blockers: [] },
      mergedIntoJobId: null,
    });
    expect(detail.descriptionText.length).toBeGreaterThan(50);

    // A higher score on a public board without any submit permission does not make a job eligible.
    const better = items.filter(
      (item) => item.match.score > verified.match.score && !item.match.autoEligible,
    );
    expect(better.length).toBeGreaterThan(0);
    expect(better.every((item) => item.match.autoBlockers.length > 0)).toBe(true);
    expect(better.every((item) => item.job.route.evidence.source !== 'integration_verified')).toBe(true);

    // A kill switch takes the verified job out as well.
    const now = t.clock.now();
    await ctx.db
      .insert(killSwitches)
      .values({
        scope: 'provider:sample_employer',
        engaged: true,
        reason: 'test',
        updatedBy: 'test',
        updatedAt: now,
      })
      .onConflictDoUpdate({ target: killSwitches.scope, set: { engaged: true, updatedAt: now } });
    const stopped = (await get(alice, `/v1/jobs/${verified.job.id}`)).json<JobDetail>();
    expect(stopped.autoEligibility.eligible).toBe(false);
    expect(stopped.autoEligibility.blockers.length).toBeGreaterThan(0);
    const blocked = await results(alice, (await search(alice)).id);
    expect(one(blocked, 'Network Engineer', 'Acme Networks').match.autoEligible).toBe(false);
    await ctx.db
      .update(killSwitches)
      .set({ engaged: false })
      .where(eq(killSwitches.scope, 'provider:sample_employer'));
    expect((await get(alice, `/v1/jobs/${verified.job.id}`)).json<JobDetail>().autoEligibility.eligible).toBe(
      true,
    );

    expect((await get(alice, `/v1/jobs/${SOME_UUID}`)).statusCode).toBe(404);
  });
});

describe('counters', () => {
  it('adds up, counts every application once and keeps users apart', async () => {
    await savePreferences(
      ctx,
      alice.userId,
      candidatePreferences({
        hardRules: { ...candidatePreferences().hardRules, excludeCompanies: ['Initech'] },
      }),
    );
    const run = await search(alice);
    await savePreferences(ctx, alice.userId, candidatePreferences());
    const items = await results(alice, run.id);
    const { counts } = run;
    expect(counts.excluded).toBeGreaterThan(0);
    expect(counts.ready).toBeGreaterThan(0);
    expect(counts.needsReview).toBeGreaterThan(0);
    expect(counts.ready + counts.needsReview + counts.excluded).toBe(counts.uniqueMatches);
    expect(counts.uniqueMatches).toBe(items.length);
    expect(counts.postingsFound).toBe(items.reduce((sum, item) => sum + item.aliasCount, 0));
    expect(counts.postingsFound).toBeGreaterThan(counts.uniqueMatches);
    for (const classification of ['ready', 'needs_review', 'excluded'] as const) {
      const listed = await results(alice, run.id, `&classification=${classification}`);
      const expected = { ready: counts.ready, needs_review: counts.needsReview, excluded: counts.excluded };
      expect(listed).toHaveLength(expected[classification]);
    }
    const excluded = items.filter((item) => item.match.classification === 'excluded');
    expect(excluded.every((item) => item.job.company === 'Initech')).toBe(true);
    expect(excluded.every((item) => item.match.dealBreakers.length > 0 && !item.match.autoEligible)).toBe(
      true,
    );

    const empty = (await get(alice, routes.countersGet.path)).json<Counters>();
    expect(empty.search).toEqual(counts);
    expect(empty.applications).toEqual({
      ready: 0,
      needsReview: 0,
      inProgress: 0,
      confirmedSubmitted: 0,
      manuallyReported: 0,
    });

    // One application per job, each in one status: seven applications, six of them in a bucket.
    const statuses = [
      'shortlisted',
      'draft_ready',
      'needs_review',
      'unknown_outcome',
      'queued',
      'submitted',
      'submitted_manual',
    ] as const;
    for (const [index, status] of statuses.entries()) {
      await insertApplication(ctx, alice.userId, (items[index] as SearchResult).job.id, status);
    }
    const counters = (await get(alice, `/v1/counters?runId=${run.id}`)).json<Counters>();
    expect(counters.search).toEqual(counts);
    expect(counters.applications).toEqual({
      ready: 1,
      needsReview: 2,
      inProgress: 1,
      confirmedSubmitted: 1,
      manuallyReported: 1,
    });
    const total = Object.values(counters.applications).reduce((sum, value) => sum + value, 0);
    expect(total).toBe(statuses.length - 1);
    // The results carry the same applications.
    const withApplications = await results(alice, run.id);
    expect(withApplications.filter((item) => item.application !== null)).toHaveLength(statuses.length);
    expect(withApplications[5]?.application?.status).toBe('submitted');

    const bobs = (await get(bob, routes.countersGet.path)).json<Counters>();
    expect(Object.values(bobs.applications).every((value) => value === 0)).toBe(true);
  });
});

describe('portals', () => {
  it('lists four link cards without contacting any server', async () => {
    const feeds = t.servers.feeds.control;
    feeds.clearRequestLog();
    const employerBefore = t.servers.sampleEmployer.control.stats();
    const queuedBefore = await ctx.db.select({ id: jobs.id }).from(jobs);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const response = await get(alice, routes.portalsList.path);
    expect(response.statusCode).toBe(200);
    const { portals } = response.json<PortalList>();
    expect(portals.map((portal) => portal.id)).toEqual(['linkedin', 'indeed', 'naukri', 'naukrigulf']);
    const domains = ['linkedin.com', 'indeed.com', 'naukri.com', 'naukrigulf.com'];
    for (const [index, portal] of portals.entries()) {
      expect(portal.mode).toBe('handoff_only');
      expect(portal.instructions.length).toBeGreaterThan(0);
      for (const link of [portal.homeUrl, portal.searchUrl]) {
        expect(link).not.toBeNull();
        const url = new URL(link ?? '');
        expect(url.protocol).toBe('https:');
        expect(url.hostname.endsWith(domains[index] as string)).toBe(true);
      }
      // Built from the first target title and location of the candidate.
      expect(decodeURIComponent(portal.searchUrl ?? '').toLowerCase()).toMatch(/it[+ -]support[+ -]engineer/);
      expect((portal.searchUrl ?? '').toLowerCase()).toContain('dubai');
    }

    // The source filter plays no part: a portal-only selection lists the same cards.
    await savePreferences(ctx, alice.userId, candidatePreferences({ sources: { boardIds: [] } }));
    expect((await get(alice, routes.portalsList.path)).json<PortalList>().portals).toEqual(portals);
    await savePreferences(ctx, alice.userId, candidatePreferences());
    // A user with nothing saved gets the cards with their landing pages only.
    const fresh = await createUser(ctx);
    const dave = await signInAs(ctx, fresh.subject);
    const bare = (await get(dave, routes.portalsList.path)).json<PortalList>().portals;
    expect(bare).toHaveLength(4);
    expect(bare.every((portal) => portal.searchUrl === null)).toBe(true);

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    expect(feeds.requestLog()).toEqual([]);
    expect(t.servers.sampleEmployer.control.stats()).toEqual(employerBefore);
    expect(await ctx.db.select({ id: jobs.id }).from(jobs)).toHaveLength(queuedBefore.length);
  });
});
