// maintenance.sweep and the scheduler tick (20-data-model "Retention", 40-worker sections 1, 2, 6, 7).
// Rows are written straight into the tables with times relative to the fake clock, then the sweep
// runs through the real job runner.
import {
  applicationDrafts,
  applications,
  auditEvents,
  authRefreshTokens,
  authSessions,
  authTransactions,
  autoRunItems,
  autoRuns,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  idempotencyKeys,
  jobs,
  searchResults,
  searchRuns,
  userJobLinks,
} from '@jaa/db';
import { cvObjectKey, randomId, sha256Hex } from '@jaa/platform';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../context';
import { createTestContext, createUser, runJobsUntilIdle } from '../testing';
import type { TestContext } from '../testing';
import {
  MAINTENANCE_SETTINGS,
  MAINTENANCE_SWEEP_DEDUPE_KEY,
  runMaintenanceSweep,
  scheduleRecurring,
} from './index';

const DAY = 86_400_000;
const MINUTE = 60_000;

let t: TestContext;
let ctx: AppContext;

function ago(ms: number): Date {
  return new Date(ctx.clock.now().getTime() - ms);
}

function ahead(ms: number): Date {
  return new Date(ctx.clock.now().getTime() + ms);
}

let counter = 0;
function unique(prefix: string): string {
  counter += 1;
  return `${prefix}-${counter}-${randomId()}`;
}

async function insertFeedJob(values: Partial<typeof canonicalJobs.$inferInsert> = {}): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(canonicalJobs)
    .values({
      sourceKind: 'feed',
      company: 'Acme Networks',
      companyNorm: 'acme networks',
      title: 'Network Engineer',
      titleNorm: 'network engineer',
      descriptionText: 'Synthetic posting.',
      routeType: 'external',
      routeEvidence: { level: 'none', detail: 'test' } as never,
      originalUrl: `https://careers.example.test/${unique('job')}`,
      postingRevision: 'rev-1',
      firstSeenAt: now,
      lastSeenAt: now,
      createdAt: now,
      updatedAt: now,
      ...values,
    })
    .returning({ id: canonicalJobs.id });
  if (row === undefined) throw new Error('no job row');
  return row.id;
}

async function insertApplication(
  userId: string,
  jobId: string,
  values: Partial<typeof applications.$inferInsert> = {},
): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(applications)
    .values({
      userId,
      canonicalJobId: jobId,
      status: 'shortlisted',
      createdAt: now,
      updatedAt: now,
      ...values,
    })
    .returning({ id: applications.id });
  if (row === undefined) throw new Error('no application row');
  return row.id;
}

async function insertDraft(
  userId: string,
  applicationId: string,
  version: number,
  status: 'ready' | 'superseded',
  updatedAt: Date,
): Promise<string> {
  const [row] = await ctx.db
    .insert(applicationDrafts)
    .values({
      applicationId,
      userId,
      version,
      postingRevision: 'rev-1',
      answers: { resolved: [], confirmations: [] } as never,
      expectedFields: [] as never,
      consentChecklist: [] as never,
      status,
      createdAt: updatedAt,
      updatedAt,
    })
    .returning({ id: applicationDrafts.id });
  if (row === undefined) throw new Error('no draft row');
  return row.id;
}

async function insertSearchRun(
  userId: string,
  values: Partial<typeof searchRuns.$inferInsert>,
): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(searchRuns)
    .values({
      userId,
      status: 'completed',
      params: {} as never,
      counts: { postingsFound: 0, uniqueMatches: 0, ready: 0, needsReview: 0, excluded: 0 } as never,
      createdAt: now,
      updatedAt: now,
      ...values,
    })
    .returning({ id: searchRuns.id });
  if (row === undefined) throw new Error('no search run row');
  return row.id;
}

async function insertSession(
  userId: string,
  values: Partial<typeof authSessions.$inferInsert>,
): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(authSessions)
    .values({
      userId,
      accessTokenHash: sha256Hex(unique('access')),
      accessExpiresAt: ahead(10 * MINUTE),
      expiresAt: ahead(DAY),
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
      ...values,
    })
    .returning({ id: authSessions.id });
  if (row === undefined) throw new Error('no session row');
  return row.id;
}

async function exists(table: { id: unknown }, id: string): Promise<boolean> {
  const rows = await ctx.db
    .select()
    .from(table as typeof jobs)
    .where(eq((table as typeof jobs).id, id));
  return rows.length === 1;
}

/** Runs the sweep through the job runner, as the worker would. */
async function sweepThroughQueue(): Promise<void> {
  await ctx.queue.enqueue(ctx.db, {
    kind: 'maintenance.sweep',
    payload: {},
    dedupeKey: MAINTENANCE_SWEEP_DEDUPE_KEY,
  });
  expect(await runJobsUntilIdle(ctx, { kinds: ['maintenance.sweep'] })).toBe(1);
}

function sweepLog(): Record<string, unknown> {
  const entry = t.logger.entries.findLast((item) => item.message === 'maintenance sweep finished');
  if (entry === undefined) throw new Error('the sweep wrote no summary line');
  return entry.fields;
}

beforeAll(async () => {
  t = await createTestContext();
  ctx = t.ctx;
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  await ctx.db.delete(jobs);
  t.logger.clear();
});

describe('scheduleRecurring', () => {
  it('enqueues one sweep and one refresh per due board, and nothing twice', async () => {
    const first = await scheduleRecurring(ctx);
    expect(first.sweepEnqueued).toBe(true);
    // The seed has six boards (five feeds and the sample employer), none refreshed yet.
    expect(first.feedRefreshes).toBe(Object.keys(t.seeded.boards).length);

    const again = await scheduleRecurring(ctx);
    expect(again).toEqual({ sweepEnqueued: false, feedRefreshes: 0 });

    const queued = await ctx.db.select().from(jobs).where(eq(jobs.status, 'queued'));
    expect(queued.filter((job) => job.kind === 'maintenance.sweep')).toHaveLength(1);
    const refreshes = queued.filter((job) => job.kind === 'feed.refresh');
    expect(new Set(refreshes.map((job) => job.dedupeKey)).size).toBe(first.feedRefreshes);
    expect(refreshes.every((job) => job.dedupeKey?.startsWith('feed.refresh:') === true)).toBe(true);
  });

  it('keeps one sweep when several workers tick at the same moment', async () => {
    const ticks = await Promise.all([1, 2, 3, 4].map(() => scheduleRecurring(ctx)));
    expect(ticks.filter((tick) => tick.sweepEnqueued)).toHaveLength(1);
    expect(ticks.reduce((sum, tick) => sum + tick.feedRefreshes, 0)).toBe(
      Object.keys(t.seeded.boards).length,
    );
    const queued = await ctx.db.select().from(jobs).where(eq(jobs.status, 'queued'));
    expect(queued.filter((job) => job.kind === 'maintenance.sweep')).toHaveLength(1);
    expect(queued.filter((job) => job.kind === 'feed.refresh')).toHaveLength(
      Object.keys(t.seeded.boards).length,
    );
  });

  it('waits for the sweep interval before the next sweep', async () => {
    await ctx.db.delete(jobs);
    expect((await scheduleRecurring(ctx)).sweepEnqueued).toBe(true);
    await runJobsUntilIdle(ctx, { kinds: ['maintenance.sweep'] });
    // Finished a moment ago: the next ticks do not start another one.
    t.clock.advance(MAINTENANCE_SETTINGS.sweepIntervalMs - 1_000);
    expect((await scheduleRecurring(ctx)).sweepEnqueued).toBe(false);
    t.clock.advance(2_000);
    expect((await scheduleRecurring(ctx)).sweepEnqueued).toBe(true);
  });
});

describe('maintenance.sweep: retention', () => {
  it('deletes what is past its period and keeps everything younger', async () => {
    const user = await createUser(ctx);
    const retention = ctx.config.retention;
    const past = (days: number) => ago(days * DAY + MINUTE);
    const within = (days: number) => ago(days * DAY - MINUTE);

    // Sign-in transactions.
    const transaction = (expiresAt: Date) =>
      ctx.db
        .insert(authTransactions)
        .values({
          provider: 'dev',
          stateHash: sha256Hex(unique('state')),
          nonce: 'n',
          extRedirectUri: 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/auth',
          extState: 's',
          extCodeChallenge: 'c',
          expiresAt,
        })
        .returning({ id: authTransactions.id })
        .then((rows) => rows[0]?.id ?? '');
    const oldTx = await transaction(past(retention.authTransactionsDays));
    const newTx = await transaction(within(retention.authTransactionsDays));

    // Sessions: expired long ago, revoked long ago, revoked recently, live.
    const oldExpired = await insertSession(user.userId, { expiresAt: past(retention.sessionsDays) });
    const oldRevoked = await insertSession(user.userId, { revokedAt: past(retention.sessionsDays) });
    const newRevoked = await insertSession(user.userId, { revokedAt: within(retention.sessionsDays) });
    const live = await insertSession(user.userId, {});
    const token = (sessionId: string, expiresAt: Date) =>
      ctx.db
        .insert(authRefreshTokens)
        .values({ sessionId, tokenHash: sha256Hex(unique('refresh')), expiresAt })
        .returning({ id: authRefreshTokens.id })
        .then((rows) => rows[0]?.id ?? '');
    const cascaded = await token(oldExpired, ahead(DAY));
    const oldToken = await token(live, past(retention.sessionsDays));
    const liveToken = await token(live, ahead(DAY));

    // Idempotency keys carry their own expiry.
    const key = (expiresAt: Date) =>
      ctx.db
        .insert(idempotencyKeys)
        .values({
          userId: user.userId,
          routeId: 'searchStart',
          key: unique('key'),
          requestHash: 'h',
          expiresAt,
        })
        .returning({ id: idempotencyKeys.id })
        .then((rows) => rows[0]?.id ?? '');
    const oldKey = await key(ago(MINUTE));
    const newKey = await key(ahead(MINUTE));

    // Finished queue jobs.
    const finishedJob = (finishedAt: Date, status: 'succeeded' | 'dead' | 'queued' = 'succeeded') =>
      ctx.db
        .insert(jobs)
        .values({
          kind: 'storage.purge',
          payload: { keys: [] },
          status,
          runAt: finishedAt,
          finishedAt: status === 'queued' ? null : finishedAt,
          createdAt: finishedAt,
          updatedAt: finishedAt,
        })
        .returning({ id: jobs.id })
        .then((rows) => rows[0]?.id ?? '');
    const oldJob = await finishedJob(past(retention.queueJobsDays));
    const oldDeadJob = await finishedJob(past(retention.queueJobsDays), 'dead');
    const newJob = await finishedJob(within(retention.queueJobsDays));
    // Scheduled far in the future, so the runner leaves it alone; it is unfinished and must stay.
    const waitingJob = await ctx.db
      .insert(jobs)
      .values({
        kind: 'storage.purge',
        payload: { keys: [] },
        status: 'queued',
        runAt: ahead(400 * DAY),
        createdAt: past(retention.queueJobsDays),
        updatedAt: past(retention.queueJobsDays),
      })
      .returning({ id: jobs.id })
      .then((rows) => rows[0]?.id ?? '');

    // Searches with a result each.
    const keptJob = await insertFeedJob();
    const oldRun = await insertSearchRun(user.userId, { finishedAt: past(retention.searchRunsDays) });
    const newRun = await insertSearchRun(user.userId, { finishedAt: within(retention.searchRunsDays) });
    for (const runId of [oldRun, newRun]) {
      await ctx.db.insert(searchResults).values({
        runId,
        userId: user.userId,
        canonicalJobId: keptJob,
        rank: 1,
        score: 50,
        coverage: 0.5,
        classification: 'ready',
        match: {} as never,
      });
    }

    // Draft versions of one application.
    const application = await insertApplication(user.userId, keptJob);
    const oldDraft = await insertDraft(
      user.userId,
      application,
      1,
      'superseded',
      past(retention.supersededDraftsDays),
    );
    const newDraft = await insertDraft(
      user.userId,
      application,
      2,
      'superseded',
      within(retention.supersededDraftsDays),
    );
    const currentDraft = await insertDraft(
      user.userId,
      application,
      3,
      'ready',
      past(retention.supersededDraftsDays),
    );
    await ctx.db
      .update(applications)
      .set({ currentDraftId: currentDraft })
      .where(eq(applications.id, application));

    // An old draft that was never replaced is not "superseded", whatever its age and wherever the
    // application's pointer is.
    const otherApplication = await insertApplication(user.userId, await insertFeedJob());
    const oldUnreplacedDraft = await insertDraft(
      user.userId,
      otherApplication,
      1,
      'ready',
      past(retention.supersededDraftsDays),
    );

    // Expired postings: free to go, too young, applied to, annotated by a candidate.
    const expired = (expiredAt: Date) =>
      insertFeedJob({ status: 'expired', expiredAt, lastSeenAt: expiredAt });
    const oldPosting = await expired(past(retention.expiredJobsDays));
    const youngPosting = await expired(within(retention.expiredJobsDays));
    const appliedPosting = await expired(past(retention.expiredJobsDays));
    await insertApplication(user.userId, appliedPosting, { status: 'submitted_manual' });
    const labelledPosting = await expired(past(retention.expiredJobsDays));
    await ctx.db
      .insert(userJobLinks)
      .values({ userId: user.userId, canonicalJobId: labelledPosting, routeLabel: 'external' });
    const mergeTarget = await expired(past(retention.expiredJobsDays));
    await ctx.db
      .insert(userJobLinks)
      .values({ userId: user.userId, canonicalJobId: keptJob, mergedIntoJobId: mergeTarget });
    const manualPosting = await ctx.db
      .insert(canonicalJobs)
      .values({
        ownerUserId: user.userId,
        sourceKind: 'manual',
        company: 'Private Co',
        companyNorm: 'private co',
        title: 'Engineer',
        titleNorm: 'engineer',
        descriptionText: 'x',
        routeType: 'unknown',
        routeEvidence: { level: 'none', detail: 'manual' } as never,
        originalUrl: 'https://careers.example.test/manual',
        postingRevision: 'rev-1',
        status: 'expired',
        expiredAt: past(retention.expiredJobsDays),
        firstSeenAt: past(retention.expiredJobsDays),
        lastSeenAt: past(retention.expiredJobsDays),
      })
      .returning({ id: canonicalJobs.id })
      .then((rows) => rows[0]?.id ?? '');

    // Audit events.
    const audit = (at: Date) =>
      ctx.db
        .insert(auditEvents)
        .values({ userId: user.userId, type: 'test.event', at })
        .returning({ id: auditEvents.id })
        .then((rows) => rows[0]?.id ?? '');
    const oldAudit = await audit(past(retention.auditEventsDays));
    const newAudit = await audit(within(retention.auditEventsDays));

    await sweepThroughQueue();

    const gone: [string, { id: unknown }, string][] = [
      ['old sign-in transaction', authTransactions, oldTx],
      ['session expired long ago', authSessions, oldExpired],
      ['session revoked long ago', authSessions, oldRevoked],
      ['refresh token of a deleted session', authRefreshTokens, cascaded],
      ['old refresh token', authRefreshTokens, oldToken],
      ['expired idempotency key', idempotencyKeys, oldKey],
      ['old finished job', jobs, oldJob],
      ['old dead job', jobs, oldDeadJob],
      ['old search', searchRuns, oldRun],
      ['old superseded draft', applicationDrafts, oldDraft],
      ['old expired posting', canonicalJobs, oldPosting],
      ['old audit event', auditEvents, oldAudit],
    ];
    for (const [label, table, id] of gone) expect(await exists(table, id), label).toBe(false);

    const kept: [string, { id: unknown }, string][] = [
      ['recent sign-in transaction', authTransactions, newTx],
      ['recently revoked session', authSessions, newRevoked],
      ['live session', authSessions, live],
      ['live refresh token', authRefreshTokens, liveToken],
      ['unexpired idempotency key', idempotencyKeys, newKey],
      ['recent finished job', jobs, newJob],
      ['waiting job', jobs, waitingJob],
      ['recent search', searchRuns, newRun],
      ['recent superseded draft', applicationDrafts, newDraft],
      ['current draft', applicationDrafts, currentDraft],
      ['old draft that was never replaced', applicationDrafts, oldUnreplacedDraft],
      ['recently expired posting', canonicalJobs, youngPosting],
      ['expired posting with an application', canonicalJobs, appliedPosting],
      ['expired posting with a label', canonicalJobs, labelledPosting],
      ['expired posting that is a merge target', canonicalJobs, mergeTarget],
      ['private manual job', canonicalJobs, manualPosting],
      ['active posting', canonicalJobs, keptJob],
      ['recent audit event', auditEvents, newAudit],
    ];
    for (const [label, table, id] of kept) expect(await exists(table, id), label).toBe(true);

    // The results of the deleted search went with it; the kept search still has its own.
    const results = await ctx.db
      .select()
      .from(searchResults)
      .where(inArray(searchResults.runId, [oldRun, newRun]));
    expect(results.map((row) => row.runId)).toEqual([newRun]);

    const log = sweepLog();
    expect(log).toMatchObject({
      deletedAuthTransactions: 1,
      deletedSessions: 2,
      deletedRefreshRecords: 1,
      deletedIdempotencyKeys: 1,
      deletedQueueJobs: 2,
      deletedSearchRuns: 1,
      deletedSupersededDrafts: 1,
      deletedExpiredJobs: 1,
      deletedAuditEvents: 1,
      failedSteps: 0,
    });
  });
});

describe('maintenance.sweep: expiry and abandoned state', () => {
  it('expires a run past its expiry and hands its pending items back', async () => {
    const user = await createUser(ctx);
    const now = ctx.clock.now();
    const jobId = await insertFeedJob();
    const inFlightJob = await insertFeedJob();
    const [receipt] = await ctx.db
      .insert(consentReceipts)
      .values({
        userId: user.userId,
        kind: 'auto_run',
        scope: {} as never,
        textVersion: 'test',
        grantedAt: ago(2 * DAY),
        expiresAt: ago(MINUTE),
      })
      .returning({ id: consentReceipts.id });
    const [run] = await ctx.db
      .insert(autoRuns)
      .values({
        userId: user.userId,
        consentReceiptId: receipt?.id ?? '',
        status: 'paused',
        perRunCap: 5,
        perDayCap: 5,
        rulesSnapshot: {} as never,
        expiresAt: ago(MINUTE),
        pausedAt: ago(DAY),
        createdAt: ago(2 * DAY),
        updatedAt: ago(DAY),
      })
      .returning({ id: autoRuns.id });
    const runId = run?.id ?? '';
    const pending = await insertApplication(user.userId, jobId, { status: 'queued', mode: 'auto', runId });
    const sending = await insertApplication(user.userId, inFlightJob, {
      status: 'submitting',
      mode: 'auto',
      runId,
    });
    await ctx.db.insert(autoRunItems).values([
      { runId, applicationId: pending, position: 0, state: 'pending', createdAt: now, updatedAt: now },
      { runId, applicationId: sending, position: 1, state: 'in_flight', createdAt: now, updatedAt: now },
    ]);

    // A run that is still inside its consent window is left alone.
    const other = await createUser(ctx);
    const [otherReceipt] = await ctx.db
      .insert(consentReceipts)
      .values({
        userId: other.userId,
        kind: 'auto_run',
        scope: {} as never,
        textVersion: 'test',
        grantedAt: now,
      })
      .returning({ id: consentReceipts.id });
    const [liveRun] = await ctx.db
      .insert(autoRuns)
      .values({
        userId: other.userId,
        consentReceiptId: otherReceipt?.id ?? '',
        status: 'active',
        perRunCap: 5,
        perDayCap: 5,
        rulesSnapshot: {} as never,
        expiresAt: ahead(DAY),
      })
      .returning({ id: autoRuns.id });
    const otherJob = await insertFeedJob();
    const otherApplication = await insertApplication(other.userId, otherJob, {
      status: 'queued',
      mode: 'auto',
      runId: liveRun?.id ?? '',
    });
    await ctx.db
      .insert(autoRunItems)
      .values({ runId: liveRun?.id ?? '', applicationId: otherApplication, position: 0, state: 'pending' });

    await sweepThroughQueue();

    const [runAfter] = await ctx.db.select().from(autoRuns).where(eq(autoRuns.id, runId));
    expect(runAfter?.status).toBe('expired');
    const [pendingAfter] = await ctx.db.select().from(applications).where(eq(applications.id, pending));
    expect(pendingAfter?.status).toBe('draft_ready');
    // The in-flight item is not touched by the expiry: it finishes through reconciliation.
    const [sendingAfter] = await ctx.db.select().from(applications).where(eq(applications.id, sending));
    expect(sendingAfter?.status).toBe('submitting');
    const items = await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.runId, runId));
    expect(Object.fromEntries(items.map((item) => [item.applicationId, item.state]))).toEqual({
      [pending]: 'cancelled',
      [sending]: 'in_flight',
    });

    const [liveAfter] = await ctx.db
      .select()
      .from(autoRuns)
      .where(eq(autoRuns.id, liveRun?.id ?? ''));
    expect(liveAfter?.status).toBe('active');
    const [otherAfter] = await ctx.db
      .select()
      .from(applications)
      .where(eq(applications.id, otherApplication));
    expect(otherAfter?.status).toBe('queued');

    expect(sweepLog()).toMatchObject({ runsExpired: 1 });
    // Clean up so the open rows do not leak into the next tests' counts.
    await ctx.db.delete(autoRuns).where(inArray(autoRuns.id, [runId, liveRun?.id ?? '']));
  });

  it('closes work whose job is gone: CVs, searches, postings, queue jobs', async () => {
    const user = await createUser(ctx);
    const now = ctx.clock.now();
    const cv = (versionNo: number, updatedAt: Date) =>
      ctx.db
        .insert(cvAssets)
        .values({
          userId: user.userId,
          versionNo,
          originalFilename: 'cv.pdf',
          declaredMime: 'application/pdf',
          detectedType: 'pdf',
          sizeBytes: 10,
          sha256: sha256Hex(unique('cv')),
          storageKey: `quarantine/${user.userId}/x/original.pdf`,
          status: 'parsing',
          createdAt: updatedAt,
          updatedAt,
        })
        .returning({ id: cvAssets.id })
        .then((rows) => rows[0]?.id ?? '');
    const abandonedCv = await cv(1, ago(MAINTENANCE_SETTINGS.cvAbandonedAfterMs + MINUTE));
    const recentCv = await cv(2, ago(MINUTE));
    const workedOnCv = await cv(3, ago(MAINTENANCE_SETTINGS.cvAbandonedAfterMs + MINUTE));
    await ctx.queue.enqueue(ctx.db, {
      kind: 'cv.process',
      payload: { cvAssetId: workedOnCv },
      runAt: ahead(DAY),
    });

    const old = ago(MAINTENANCE_SETTINGS.searchAbandonedAfterMs + MINUTE);
    const abandonedSearch = await insertSearchRun(user.userId, {
      status: 'running',
      createdAt: old,
      updatedAt: old,
    });
    const recentSearch = await insertSearchRun(user.userId, { status: 'queued', updatedAt: ago(MINUTE) });
    const workedOnSearch = await insertSearchRun(user.userId, {
      status: 'queued',
      createdAt: old,
      updatedAt: old,
    });
    await ctx.queue.enqueue(ctx.db, {
      kind: 'search.execute',
      payload: { runId: workedOnSearch },
      runAt: ahead(DAY),
    });

    const unseen = await insertFeedJob({ lastSeenAt: ago(2 * DAY) });
    const seen = await insertFeedJob({ lastSeenAt: ago(MINUTE) });

    const [crashed] = await ctx.db
      .insert(jobs)
      .values({
        kind: 'storage.purge',
        payload: { keys: [] },
        status: 'running',
        runAt: ago(DAY),
        attempts: 5,
        maxAttempts: 5,
        lockedBy: 'worker-that-died',
        lockedUntil: ago(MINUTE),
        createdAt: ago(DAY),
        updatedAt: ago(DAY),
      })
      .returning({ id: jobs.id });

    await sweepThroughQueue();

    const cvs = await ctx.db.select().from(cvAssets).where(eq(cvAssets.userId, user.userId));
    const cvStatus = Object.fromEntries(cvs.map((row) => [row.id, [row.status, row.statusReason]]));
    expect(cvStatus[abandonedCv]).toEqual(['failed', 'processing_abandoned']);
    expect(cvStatus[recentCv]).toEqual(['parsing', null]);
    expect(cvStatus[workedOnCv]).toEqual(['parsing', null]);

    const runs = await ctx.db.select().from(searchRuns).where(eq(searchRuns.userId, user.userId));
    const runStatus = Object.fromEntries(runs.map((row) => [row.id, row.status]));
    expect(runStatus[abandonedSearch]).toBe('failed');
    expect(runs.find((row) => row.id === abandonedSearch)?.finishedAt).toEqual(now);
    expect(runStatus[recentSearch]).toBe('queued');
    expect(runStatus[workedOnSearch]).toBe('queued');

    const postings = await ctx.db
      .select()
      .from(canonicalJobs)
      .where(inArray(canonicalJobs.id, [unseen, seen]));
    expect(Object.fromEntries(postings.map((row) => [row.id, row.status]))).toEqual({
      [unseen]: 'stale',
      [seen]: 'active',
    });

    const [crashedAfter] = await ctx.db
      .select()
      .from(jobs)
      .where(eq(jobs.id, crashed?.id ?? ''));
    expect(crashedAfter).toMatchObject({ status: 'dead', lastError: 'lease_expired' });

    expect(sweepLog()).toMatchObject({
      jobsBuried: 1,
      cvsAbandoned: 1,
      searchesAbandoned: 1,
      jobsMarkedStale: 1,
    });
  });

  it('removes quarantined files no CV row names, once they are old enough', async () => {
    const user = await createUser(ctx);
    const put = (assetId: string) => {
      const key = cvObjectKey('quarantine', user.userId, assetId, 'pdf');
      return t.storage
        .put(key, Buffer.from('%PDF-1.7 orphan'), { contentType: 'application/pdf' })
        .then(() => key);
    };
    const [asset] = await ctx.db
      .insert(cvAssets)
      .values({
        userId: user.userId,
        versionNo: 1,
        originalFilename: 'cv.pdf',
        declaredMime: 'application/pdf',
        detectedType: 'pdf',
        sizeBytes: 10,
        sha256: sha256Hex(unique('cv')),
        storageKey: 'pending',
        status: 'rejected',
      })
      .returning({ id: cvAssets.id });
    const orphan = await put('0f8fad5b-d9cb-469f-a165-70867728950e');
    const named = await put(asset?.id ?? '');
    const clean = cvObjectKey('clean', user.userId, '7c9e6679-7425-40de-944b-e07fc1f90ae7', 'pdf');
    await t.storage.put(clean, Buffer.from('%PDF-1.7 clean'), { contentType: 'application/pdf' });
    t.clock.advance(MAINTENANCE_SETTINGS.orphanObjectAfterMs + MINUTE);
    const fresh = await put('16fd2706-8baf-433b-82eb-8c7fada847da');

    const result = await runMaintenanceSweep(ctx);

    expect(result.orphanObjects).toBe(1);
    expect(await t.storage.head(orphan)).toBeNull();
    expect(await t.storage.head(named)).not.toBeNull();
    expect(await t.storage.head(fresh)).not.toBeNull();
    expect(await t.storage.head(clean)).not.toBeNull();
    await t.storage.delete(fresh);
    await t.storage.delete(named);
  });
});

describe('maintenance.sweep: reporting', () => {
  it('logs the alert numbers as numbers and nothing that names a person', async () => {
    const user = await createUser(ctx, { email: 'priya.raman@example.test', displayName: 'Priya Raman' });
    const jobA = await insertFeedJob();
    const jobB = await insertFeedJob();
    await insertApplication(user.userId, jobA, { status: 'unknown_outcome' });
    await insertApplication(user.userId, jobB, { status: 'unknown_outcome' });
    await ctx.queue.enqueue(ctx.db, { kind: 'storage.purge', payload: { keys: [] }, runAt: ago(90_000) });
    t.logger.clear();

    const result = await runMaintenanceSweep(ctx);

    expect(result.unknownOutcomes).toBe(2);
    expect(result.oldestQueuedJobAgeSeconds).toBe(90);
    expect(result.queuedJobs).toBe(1);
    const log = sweepLog();
    expect(log['unknownOutcomes']).toBe(2);
    expect(log['oldestQueuedJobAgeSeconds']).toBe(90);
    // Every field of the summary line is a number (or the job name the logger was bound to).
    for (const [name, value] of Object.entries(log)) {
      if (name === 'job') continue;
      expect(typeof value, name).toBe('number');
    }
    const alert = t.logger.entries.find(
      (entry) => entry.message === 'applications awaiting manual reconciliation',
    );
    expect(alert?.fields['unknownOutcomes']).toBe(2);

    const raw = t.logger.rawText();
    for (const secret of [user.userId, user.email, 'Priya', jobA, jobB]) expect(raw).not.toContain(secret);

    await ctx.db
      .delete(applications)
      .where(and(eq(applications.userId, user.userId), eq(applications.status, 'unknown_outcome')));
  });

  it('keeps going when one step fails, and says which', async () => {
    const user = await createUser(ctx);
    const oldAudit = await ctx.db
      .insert(auditEvents)
      .values({
        userId: user.userId,
        type: 'test.event',
        at: ago((ctx.config.retention.auditEventsDays + 1) * DAY),
      })
      .returning({ id: auditEvents.id })
      .then((rows) => rows[0]?.id ?? '');
    const broken: AppContext = {
      ...ctx,
      storage: Object.assign(Object.create(t.storage) as typeof t.storage, {
        list: () => Promise.reject(new Error('bucket of priya.raman@example.test is unreachable')),
      }),
    };
    t.logger.clear();

    const result = await runMaintenanceSweep(broken);

    expect(result.failedSteps).toEqual(['orphan_objects']);
    expect(await exists(auditEvents, oldAudit)).toBe(false);
    const failure = t.logger.entries.find((entry) => entry.message === 'maintenance step failed');
    expect(failure?.fields).toMatchObject({ step: 'orphan_objects', failure: 'Error' });
    expect(t.logger.rawText()).not.toContain('priya.raman');
    expect(sweepLog()['failedSteps']).toBe(1);
  });

  it('stops between steps when the worker shuts down', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runMaintenanceSweep(ctx, { signal: controller.signal })).rejects.toThrow();
  });

  it('is safe to run twice in a row', async () => {
    const first = await runMaintenanceSweep(ctx);
    const second = await runMaintenanceSweep(ctx);
    expect(second.failedSteps).toEqual([]);
    expect(Object.values(second.retention).every((count) => count === 0)).toBe(true);
    expect(second.unknownOutcomes).toBe(first.unknownOutcomes);
  });
});
