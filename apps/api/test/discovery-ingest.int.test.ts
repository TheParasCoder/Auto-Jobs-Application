// feed.refresh: ingest, reliable-identity merges, failure bookkeeping, expiry (40-worker section 4).
import type { AppContext } from '@jaa/core';
import {
  enqueueDueFeedRefreshes,
  listSources,
  markStaleFeedJobs,
  refreshSourceBoard,
  usableBoardEtag,
} from '@jaa/core';
import { createTestContext, runJobsUntilIdle } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import { canonicalJobs, jobs, jobSourceAliases, killSwitches, sourceBoards } from '@jaa/db';
import { FEED_SCENARIOS } from '@jaa/fixtures/feeds';
import { AppError } from '@jaa/platform';
import { FEED_MAPPING_VERSION } from '@jaa/providers';
import type { ProviderId } from '@jaa/contracts';
import type { BoardRef, DiscoverResult, ProviderAdapter } from '@jaa/providers';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { boardRow, jobOfPosting, withAllProviders } from './discovery-support';
import { SOME_UUID } from './support';

const HOUR = 3_600_000;
const LEVER = { provider: 'lever', tenant: 'globexsystems' } as const;
const DESKTOP_SUPPORT = { ...LEVER, id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a02' } as const;
const MARKETING = { ...LEVER, id: '7a1c2e54-3b6d-4f80-9a21-5c0e8d7f1a04' } as const;

let t: TestContext;
let ctx: AppContext;

function boardId(key: string): string {
  const id = t.seeded.boards[key];
  if (id === undefined) throw new Error(`no seeded board ${key}`);
  return id;
}

async function refreshAll(): Promise<void> {
  for (const id of Object.values(t.seeded.boards)) await refreshSourceBoard(ctx, id);
}

/** The context with one adapter's `discover` wrapped (the real adapter does the request). */
function withDiscover(
  provider: ProviderId,
  wrap: (real: () => Promise<DiscoverResult>, board: BoardRef) => Promise<DiscoverResult>,
): AppContext {
  const real = ctx.providers.get(provider);
  if (real?.discover === undefined) throw new Error(`no discover for ${provider}`);
  const adapter: ProviderAdapter = Object.assign(Object.create(real) as ProviderAdapter, {
    discover: (providerCtx: Parameters<NonNullable<ProviderAdapter['discover']>>[0], board: BoardRef) =>
      wrap(() => real.discover!(providerCtx, board), board),
  });
  return {
    ...ctx,
    providers: {
      get: (id) => (id === provider ? adapter : ctx.providers.get(id)),
      list: () => ctx.providers.list().map((entry) => (entry.id === provider ? adapter : entry)),
    },
  };
}

/** A listing in which one posting could not be used: it is moved to the skipped items. */
function skipping(id: string, named: boolean) {
  return async (real: () => Promise<DiscoverResult>): Promise<DiscoverResult> => {
    const result = await real();
    if (result.status !== 'ok') return result;
    return {
      status: 'ok',
      postings: result.postings.filter((posting) => posting.sourceJobId !== id),
      etag: null,
      skipped: result.skipped + 1,
      ...(named ? { skippedIds: [...(result.skippedIds ?? []), id] } : {}),
    };
  };
}

async function found(posting: { provider: string; tenant: string; id: string }) {
  const result = await jobOfPosting(ctx, posting);
  if (result === null) throw new Error(`posting ${posting.id} was not ingested`);
  return result;
}

beforeAll(async () => {
  t = await createTestContext();
  ctx = withAllProviders(t);
});

afterEach(() => {
  // Postings, failures and the request log of the feed fixture go back to the seed.
  t.servers.feeds.control.restore();
});

afterAll(async () => {
  await t.close();
});

describe('feed.refresh', () => {
  it('ingests the seeded boards through the queue and records coverage', async () => {
    expect(await enqueueDueFeedRefreshes(ctx)).toBe(6);
    // One unfinished job per board: asking again enqueues nothing.
    expect(await enqueueDueFeedRefreshes(ctx)).toBe(0);
    await runJobsUntilIdle(ctx);

    const now = t.clock.now();
    const greenhouse = await boardRow(ctx, boardId('greenhouse/acmenetworks'));
    expect(greenhouse).toMatchObject({
      postingCount: 5,
      consecutiveFailures: 0,
      successfulRefreshes: 1,
      lastErrorCode: null,
    });
    expect(greenhouse.lastRefreshSucceededAt).toEqual(now);
    expect(greenhouse.etag).not.toBeNull();

    // 5 + 4 + 4 + 2 + 9 postings; two of them are a second source of a job that already exists.
    expect(await ctx.db.select({ id: jobSourceAliases.id }).from(jobSourceAliases)).toHaveLength(24);
    const stored = await ctx.db.select().from(canonicalJobs);
    expect(stored).toHaveLength(22);
    expect(stored.every((job) => job.sourceKind === 'feed' && job.ownerUserId === null)).toBe(true);
    expect(stored.every((job) => job.status === 'active' && job.lastSeenAt.getTime() === now.getTime())).toBe(
      true,
    );

    const paid = await found(FEED_SCENARIOS.aedMonthlyCompensation);
    expect(paid.job).toMatchObject({
      company: 'Initech',
      city: 'Dubai',
      country: 'AE',
      routeType: 'native',
      compensation: { currency: 'AED', period: 'month' },
    });
    expect(paid.job.routeEvidence.source).toBe('source_metadata');
    expect(paid.job.descriptionText).not.toMatch(/<[a-z]/i);

    const sources = await listSources(ctx, SOME_UUID);
    expect(sources.boards).toHaveLength(6);
    const offline = sources.boards.find((board) => board.companyName === 'Umbrella Facilities');
    expect(offline).toMatchObject({
      postingCount: 0,
      isFixture: true,
      coverage: { state: 'failed', lastSuccessAt: null, errorCode: 'upstream_error' },
    });
    expect(sources.boards.filter((board) => board.coverage.state === 'fresh')).toHaveLength(5);
  });

  it('merges two sources of one vacancy by requisition id + company into ONE job with two aliases', async () => {
    await refreshAll();
    const merged = await found(FEED_SCENARIOS.sharedRequisition);
    expect(merged.aliases.map((alias) => `${alias.provider}/${alias.sourceJobId}`).sort()).toEqual([
      'greenhouse/4012345101',
      'sample_employer/se-1001',
    ]);
    expect(merged.job.requisitionId).toBe('REQ-1042');
    // The integration's own posting carries the strongest route evidence, so it supplies the content.
    expect(merged.job.routeType).toBe('native');
    expect(merged.job.routeEvidence.source).toBe('integration_verified');
    const viaEmployer = await found({ provider: 'sample_employer', tenant: 'acme-demo', id: 'se-1001' });
    expect(viaEmployer.job.id).toBe(merged.job.id);
  });

  it('merges two sources that share a canonical apply URL, and nothing else', async () => {
    await refreshAll();
    const { first, second } = FEED_SCENARIOS.sharedApplyUrl;
    const one = await found(first);
    const two = await found(second);
    expect(two.job.id).toBe(one.job.id);
    expect(one.aliases).toHaveLength(2);
    // The tracking parameter is not part of the identity.
    expect(new Set(one.aliases.map((alias) => alias.urlHash)).size).toBe(1);

    const aliases = await ctx.db.select().from(jobSourceAliases);
    const perJob = new Map<string, number>();
    for (const alias of aliases)
      perJob.set(alias.canonicalJobId, (perJob.get(alias.canonicalJobId) ?? 0) + 1);
    expect([...perJob.values()].filter((count) => count > 1)).toHaveLength(2);
  });

  it('never merges a probable duplicate automatically', async () => {
    await refreshAll();
    const { first, second } = FEED_SCENARIOS.probableDuplicate;
    const one = await found(first);
    const two = await found(second);
    expect(one.job.id).not.toBe(two.job.id);
    expect(one.job).toMatchObject({ title: two.job.title, companyNorm: two.job.companyNorm });
    expect(one.aliases).toHaveLength(1);
    expect(two.aliases).toHaveLength(1);
  });

  it('is repeatable: a second refresh creates nothing and an unchanged listing counts as a refresh', async () => {
    await refreshAll();
    const before = await ctx.db.select({ id: canonicalJobs.id }).from(canonicalJobs);
    const started = await boardRow(ctx, boardId('greenhouse/acmenetworks'));
    t.clock.advance(2 * HOUR);

    const outcome = await refreshSourceBoard(ctx, boardId('greenhouse/acmenetworks'));
    expect(outcome.status).toBe('not_modified');
    // The sample employer sends no validator, so its listing is read and matched again in full.
    const again = await refreshSourceBoard(ctx, boardId('sample_employer/acme-demo'));
    expect(again).toMatchObject({ status: 'ok', postings: 9, created: 0, merged: 0, missing: 0 });

    expect(await ctx.db.select({ id: canonicalJobs.id }).from(canonicalJobs)).toHaveLength(before.length);
    const after = await boardRow(ctx, boardId('greenhouse/acmenetworks'));
    expect(after.successfulRefreshes).toBe(started.successfulRefreshes + 1);
    expect(after.lastRefreshSucceededAt).toEqual(t.clock.now());
    const seen = await found(FEED_SCENARIOS.sharedRequisition);
    expect(seen.job.lastSeenAt).toEqual(t.clock.now());
  });

  it('records a failed refresh on the board and touches no posting', async () => {
    await refreshAll();
    const id = boardId('greenhouse/acmenetworks');
    const jobsBefore = await ctx.db.select().from(canonicalJobs);
    const aliasesBefore = await ctx.db.select().from(jobSourceAliases);
    const boardBefore = await boardRow(ctx, id);

    t.clock.advance(HOUR);
    t.servers.feeds.control.failBoard('greenhouse', 'acmenetworks', 503);
    const outcome = await refreshSourceBoard(ctx, id);
    expect(outcome).toMatchObject({ status: 'failed', code: 'upstream_error' });

    const failed = await boardRow(ctx, id);
    expect(failed).toMatchObject({
      consecutiveFailures: 1,
      lastErrorCode: 'upstream_error',
      successfulRefreshes: boardBefore.successfulRefreshes,
      postingCount: boardBefore.postingCount,
      etag: boardBefore.etag,
    });
    expect(failed.lastRefreshFailedAt).toEqual(t.clock.now());
    expect(failed.lastRefreshSucceededAt).toEqual(boardBefore.lastRefreshSucceededAt);
    expect(await ctx.db.select().from(canonicalJobs)).toEqual(jobsBefore);
    expect(await ctx.db.select().from(jobSourceAliases)).toEqual(aliasesBefore);

    const sources = await listSources(ctx, SOME_UUID);
    const board = sources.boards.find((entry) => entry.id === id);
    expect(board?.coverage).toEqual({
      state: 'failed',
      lastSuccessAt: boardBefore.lastRefreshSucceededAt?.toISOString(),
      errorCode: 'upstream_error',
    });

    t.servers.feeds.control.healBoard('greenhouse', 'acmenetworks');
    expect((await refreshSourceBoard(ctx, id)).status).not.toBe('failed');
    expect(await boardRow(ctx, id)).toMatchObject({ consecutiveFailures: 0, lastErrorCode: null });
  });

  it('expires a removed posting only after the grace window AND two successful refreshes', async () => {
    await refreshAll();
    const id = boardId('lever/globexsystems');
    const control = t.servers.feeds.control;
    const original = await found(DESKTOP_SUPPORT);
    expect(original.job.status).toBe('active');

    // First successful refresh without the posting: it is missing, nothing more.
    control.removePosting('lever', 'globexsystems', DESKTOP_SUPPORT.id);
    t.clock.advance(HOUR);
    const missingSince = t.clock.now();
    expect(await refreshSourceBoard(ctx, id)).toMatchObject({ status: 'ok', postings: 3, missing: 1 });
    let seen = await found(DESKTOP_SUPPORT);
    expect(seen.aliases[0]).toMatchObject({ successfulRefreshesWhileMissing: 1 });
    expect(seen.aliases[0]?.missingSince).toEqual(missingSince);
    expect(seen.job).toMatchObject({ status: 'active', expiredAt: null });
    expect(seen.job.missingSince).toEqual(missingSince);
    expect(seen.job.lastSeenAt).toEqual(original.job.lastSeenAt);
    expect((await boardRow(ctx, id)).postingCount).toBe(3);

    // Second successful refresh, but the grace window has not passed.
    t.clock.advance(HOUR);
    await refreshSourceBoard(ctx, id);
    seen = await found(DESKTOP_SUPPORT);
    expect(seen.aliases[0]).toMatchObject({ successfulRefreshesWhileMissing: 2 });
    expect(seen.aliases[0]?.missingSince).toEqual(missingSince);
    expect(seen.job).toMatchObject({ status: 'active', expiredAt: null });

    // The grace window passes while the source is down: a failed refresh expires nothing.
    t.clock.advance(47 * HOUR);
    control.removePosting('lever', 'globexsystems', MARKETING.id);
    control.failBoard('lever', 'globexsystems', 503);
    expect((await refreshSourceBoard(ctx, id)).status).toBe('failed');
    seen = await found(DESKTOP_SUPPORT);
    expect(seen.aliases[0]).toMatchObject({ successfulRefreshesWhileMissing: 2 });
    expect(seen.job).toMatchObject({ status: 'active', expiredAt: null });
    expect((await found(MARKETING)).aliases[0]?.missingSince).toBeNull();
    // Not listed for more than a day: stale, which is not expired.
    expect(await markStaleFeedJobs(ctx)).toBeGreaterThan(0);
    expect((await found(DESKTOP_SUPPORT)).job).toMatchObject({ status: 'stale', expiredAt: null });

    // The next successful refresh: missing for 48 hours and through three successful refreshes.
    control.healBoard('lever', 'globexsystems');
    expect(await refreshSourceBoard(ctx, id)).toMatchObject({ status: 'ok', postings: 2, missing: 2 });
    seen = await found(DESKTOP_SUPPORT);
    expect(seen.job.status).toBe('expired');
    expect(seen.job.expiredAt).toEqual(t.clock.now());
    // The posting removed later has one successful refresh behind it: missing, not expired.
    const second = await found(MARKETING);
    expect(second.aliases[0]).toMatchObject({ successfulRefreshesWhileMissing: 1 });
    expect(second.job.status).not.toBe('expired');
    expect(second.job.expiredAt).toBeNull();

    // Its grace window passes with the source down again: still one successful refresh, so no expiry.
    t.clock.advance(49 * HOUR);
    control.failBoard('lever', 'globexsystems', 500);
    expect((await refreshSourceBoard(ctx, id)).status).toBe('failed');
    expect((await found(MARKETING)).job.status).not.toBe('expired');
    control.healBoard('lever', 'globexsystems');
    await refreshSourceBoard(ctx, id);
    expect((await found(MARKETING)).job.status).toBe('expired');

    // A job that still has a live source does not expire with one of its aliases.
    const shared = await found(FEED_SCENARIOS.sharedApplyUrl.first);
    expect(shared.job.status).toBe('active');

    // Listed again: the job comes back, with a clean slate.
    control.restore();
    t.clock.advance(HOUR);
    expect(await refreshSourceBoard(ctx, id)).toMatchObject({
      status: 'ok',
      postings: 4,
      created: 0,
      missing: 0,
    });
    seen = await found(DESKTOP_SUPPORT);
    expect(seen.job.id).toBe(original.job.id);
    expect(seen.job).toMatchObject({ status: 'active', expiredAt: null, missingSince: null });
    expect(seen.aliases[0]).toMatchObject({ missingSince: null, successfulRefreshesWhileMissing: 0 });
  });

  it('keeps a job with two sources alive until both are gone', async () => {
    await refreshAll();
    const { first, second } = FEED_SCENARIOS.sharedApplyUrl;
    const control = t.servers.feeds.control;
    control.removePosting(first.provider, first.tenant, first.id);
    for (let round = 0; round < 3; round += 1) {
      t.clock.advance(30 * HOUR);
      await refreshSourceBoard(ctx, boardId('lever/globexsystems'));
      await refreshSourceBoard(ctx, boardId('ashby/globex'));
    }
    const job = await found(second);
    expect(job.aliases.find((alias) => alias.provider === 'lever')?.missingSince).not.toBeNull();
    expect(job.job).toMatchObject({ status: 'active', missingSince: null, expiredAt: null });
    expect(job.job.lastSeenAt).toEqual(t.clock.now());
  });

  it('needs two successful refreshes of EVERY source before a job on two boards expires', async () => {
    await refreshAll();
    const { first, second } = FEED_SCENARIOS.sharedApplyUrl;
    const control = t.servers.feeds.control;
    control.removePosting(first.provider, first.tenant, first.id);
    control.removePosting(second.provider, second.tenant, second.id);
    t.clock.advance(HOUR);
    await refreshSourceBoard(ctx, boardId('lever/globexsystems'));
    await refreshSourceBoard(ctx, boardId('ashby/globex'));
    expect((await found(first)).job).toMatchObject({ status: 'active', expiredAt: null });
    expect((await found(first)).job.missingSince).toEqual(t.clock.now());

    // The grace window has passed for both; only one board has confirmed the absence a second time.
    t.clock.advance(49 * HOUR);
    await refreshSourceBoard(ctx, boardId('ashby/globex'));
    let job = await found(first);
    expect(job.aliases.map((alias) => alias.successfulRefreshesWhileMissing).sort()).toEqual([1, 2]);
    expect(job.job.status).not.toBe('expired');
    expect(job.job.expiredAt).toBeNull();

    await refreshSourceBoard(ctx, boardId('lever/globexsystems'));
    job = await found(first);
    expect(job.aliases.map((alias) => alias.successfulRefreshesWhileMissing)).toEqual([2, 2]);
    expect(job.job.status).toBe('expired');
    expect(job.job.expiredAt).toEqual(t.clock.now());
  });

  it('asks no source that the policy does not allow', async () => {
    await refreshAll();
    const id = boardId('lever/globexsystems');
    const control = t.servers.feeds.control;
    const before = await boardRow(ctx, id);
    control.clearRequestLog();
    t.clock.advance(2 * HOUR);

    const now = t.clock.now();
    await ctx.db
      .insert(killSwitches)
      .values({ scope: 'provider:lever', engaged: true, reason: 'test', updatedBy: 'test', updatedAt: now })
      .onConflictDoUpdate({ target: killSwitches.scope, set: { engaged: true, updatedAt: now } });
    expect(await refreshSourceBoard(ctx, id)).toEqual({ status: 'denied', reason: 'kill_switch_engaged' });
    await ctx.db.update(killSwitches).set({ engaged: false }).where(eq(killSwitches.scope, 'provider:lever'));

    await ctx.db.update(sourceBoards).set({ allowedUseConfirmedAt: null }).where(eq(sourceBoards.id, id));
    expect(await refreshSourceBoard(ctx, id)).toEqual({
      status: 'denied',
      reason: 'allowed_use_not_confirmed',
    });
    await ctx.db
      .update(sourceBoards)
      .set({ allowedUseConfirmedAt: now, enabled: false })
      .where(eq(sourceBoards.id, id));
    expect(await refreshSourceBoard(ctx, id)).toEqual({ status: 'denied', reason: 'board_not_enabled' });
    // A disabled board is not scheduled either.
    await enqueueDueFeedRefreshes(ctx);
    const queued = await ctx.db
      .select({ payload: jobs.payload })
      .from(jobs)
      .where(and(eq(jobs.kind, 'feed.refresh'), eq(jobs.status, 'queued')));
    expect(queued.map((job) => job.payload)).not.toContainEqual({ boardId: id });
    await ctx.db.update(sourceBoards).set({ enabled: true }).where(eq(sourceBoards.id, id));

    expect(control.requestLog()).toEqual([]);
    const after = await boardRow(ctx, id);
    expect(after.lastRefreshStartedAt).toEqual(before.lastRefreshStartedAt);
    expect(after.consecutiveFailures).toBe(0);
    await runJobsUntilIdle(ctx);
  });

  it('never marks a posting missing because the adapter could not use it', async () => {
    await refreshAll();
    const id = boardId('lever/globexsystems');
    const before = await found(DESKTOP_SUPPORT);
    // Read the listing in full (no validator), as after a change on the board.
    await ctx.db.update(sourceBoards).set({ etag: null }).where(eq(sourceBoards.id, id));

    // The adapter skipped the posting and named it: it is still listed, so it is not missing.
    t.clock.advance(HOUR);
    const named = await refreshSourceBoard(withDiscover('lever', skipping(DESKTOP_SUPPORT.id, true)), id);
    expect(named).toMatchObject({ status: 'ok', postings: 3, skipped: 1, missing: 0 });
    let seen = await found(DESKTOP_SUPPORT);
    expect(seen.aliases[0]).toMatchObject({ missingSince: null, successfulRefreshesWhileMissing: 0 });
    expect(seen.job.status).toBe('active');
    // A partial listing never stores a validator: a 304 must not pin it.
    expect((await boardRow(ctx, id)).etag).toBeNull();

    // A skipped item without an id: nothing absent can be told apart from it, so nothing goes missing,
    // not even a posting that really left the board.
    t.servers.feeds.control.removePosting('lever', 'globexsystems', MARKETING.id);
    t.clock.advance(HOUR);
    const unnamed = await refreshSourceBoard(withDiscover('lever', skipping(DESKTOP_SUPPORT.id, false)), id);
    expect(unnamed).toMatchObject({ status: 'ok', postings: 2, missing: 0 });
    seen = await found(DESKTOP_SUPPORT);
    expect(seen.aliases[0]?.missingSince).toBeNull();
    expect((await found(MARKETING)).aliases[0]?.missingSince).toBeNull();
    expect(seen.job.lastSeenAt).toEqual(before.job.lastSeenAt);

    // A complete listing again: the posting that left is missing now, the other one is seen.
    t.clock.advance(HOUR);
    expect(await refreshSourceBoard(ctx, id)).toMatchObject({ status: 'ok', postings: 3, missing: 1 });
    expect((await found(MARKETING)).aliases[0]?.missingSince).toEqual(t.clock.now());
    expect((await found(DESKTOP_SUPPORT)).job.lastSeenAt).toEqual(t.clock.now());
  });

  it('stores the mapping version with the ETag and sends an ETag only under the same mapping', async () => {
    await refreshAll();
    const id = boardId('greenhouse/acmenetworks');
    const stored = await boardRow(ctx, id);
    expect(stored.etag).not.toBeNull();
    expect(stored.etagMappingVersion).toBe(FEED_MAPPING_VERSION);
    expect(usableBoardEtag(stored)).toBe(stored.etag);

    // An ETag received under an older mapping: the listing is read again in full, not answered by a 304.
    await ctx.db
      .update(sourceBoards)
      .set({ etagMappingVersion: FEED_MAPPING_VERSION - 1 })
      .where(eq(sourceBoards.id, id));
    expect(usableBoardEtag(await boardRow(ctx, id))).toBeNull();
    t.clock.advance(HOUR);
    expect(await refreshSourceBoard(ctx, id)).toMatchObject({ status: 'ok', postings: 5, created: 0 });
    expect((await boardRow(ctx, id)).etagMappingVersion).toBe(FEED_MAPPING_VERSION);

    // Same mapping again: the provider may answer "not modified", which is a successful refresh.
    t.clock.advance(HOUR);
    const before = await boardRow(ctx, id);
    expect(await refreshSourceBoard(ctx, id)).toEqual({ status: 'not_modified' });
    const after = await boardRow(ctx, id);
    expect(after.successfulRefreshes).toBe(before.successfulRefreshes + 1);
    expect(after.lastRefreshSucceededAt).toEqual(t.clock.now());
    expect(after.consecutiveFailures).toBe(0);
  });

  it('treats a provider disabled by the deployment as an operator error: no retries, no board failure', async () => {
    await refreshAll();
    const id = boardId('lever/globexsystems');
    const before = await boardRow(ctx, id);
    const disabled = withDiscover('lever', async () => {
      throw new AppError('feature_disabled');
    });
    t.logger.clear();
    const { id: jobId } = await ctx.queue.enqueue(ctx.db, { kind: 'feed.refresh', payload: { boardId: id } });
    await runJobsUntilIdle(disabled, 'feed.refresh');
    const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, jobId));
    expect(job).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(t.logger.entries.some((entry) => entry.message === 'feed refresh refused by the deployment')).toBe(
      true,
    );
    const after = await boardRow(ctx, id);
    expect(after).toMatchObject({
      consecutiveFailures: before.consecutiveFailures,
      lastErrorCode: before.lastErrorCode,
    });
  });

  it('gives up at once on a board that does not exist', async () => {
    const { id } = await ctx.queue.enqueue(ctx.db, { kind: 'feed.refresh', payload: { boardId: SOME_UUID } });
    await runJobsUntilIdle(ctx);
    const [job] = await ctx.db.select().from(jobs).where(eq(jobs.id, id));
    expect(job).toMatchObject({ status: 'dead', lastError: 'not_found' });
  });
});
