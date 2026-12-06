// Auto-apply runs end to end against the sample employer: consent and start, the submission
// pipeline with its failure modes, reconciliation, caps, pause / resume / stop / expiry and the
// isolation between candidates (30-api section 5, 40-worker sections 5 to 7).
//
// Every test uses its own candidate, so nothing a test leaves behind (applications, day counters,
// a closed run) can decide another test. The sample employer and the queue are reset between tests.
import { routes } from '@jaa/contracts';
import type {
  Application,
  ApplicationDetail,
  ApplicationEvent,
  ApplicationEventPage,
  AutoRun,
  AutoRunPreview,
  JobKind,
  Receipt,
  RunEventPage,
} from '@jaa/contracts';
import type { AppContext, JobHandler, SubmitCheckpoint } from '@jaa/core';
import {
  applicationIdempotencyKey,
  AUTO_RUN_CONSENT,
  createApplicationReconcileHandler,
  createApplicationSubmitHandler,
  loadApprovedProfile,
  refreshSourceBoard,
  saveVerifiedAnswer,
  setKillSwitch,
  sweepAutoRuns,
} from '@jaa/core';
import { createTestContext, createUser, runJobsUntilIdle, runOneJob, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import {
  applicationAttempts,
  applicationDrafts,
  applications,
  autoRunItems,
  autoRuns,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  jobs,
  profileRevisions,
  providerGrants,
  providerReceipts,
  userDailyCounters,
} from '@jaa/db';
import { AppError, sha256Hex } from '@jaa/platform';
import type { ProviderAdapter, SubmitRequest, SubmitResult } from '@jaa/providers';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { jobOfPosting, onboardCandidate, withAllProviders } from './discovery-support';
import { bearer, BUILD_SHA, errorOf, withConfig } from './support';

const TENANT = 'acme-demo';
const PHONE = '+91 98765 43210';
const EMAIL = 'asha.verma@example.com';
const HOUR = 3_600_000;
const PIPELINE: readonly JobKind[] = ['application.submit', 'application.reconcile'];

interface Candidate extends SignedIn {
  cvId: string;
}

let t: TestContext;
let ctx: AppContext;
let app: FastifyInstance;
let boardId: string;
let keyCounter = 0;
/** Canonical job ids of the sample employer postings, by source id (`se-1002`, ...). */
const jobIds = new Map<string, string>();
/** Where the next run of the submit worker "crashes" (once). */
let crashAt: SubmitCheckpoint | null = null;

const handlers: Partial<Record<JobKind, JobHandler>> = {
  'application.submit': createApplicationSubmitHandler({
    // The sample employer's `timeout_after_accept` holds the answer open: keep the wait short.
    submitTimeoutMs: 400,
    checkpoint: (stage) => {
      if (stage !== crashAt) return;
      crashAt = null;
      throw new Error('simulated worker crash');
    },
  }),
  'application.reconcile': createApplicationReconcileHandler({ reconcileTimeoutMs: 3_000 }),
};

function control() {
  return t.servers.sampleEmployer.control;
}

function idempotencyKey(): string {
  keyCounter += 1;
  return `runs-test-key-${String(keyCounter).padStart(6, '0')}`;
}

function get(user: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(user.accessToken) });
}

function post(user: SignedIn, url: string, payload?: unknown, key?: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    headers: { ...bearer(user.accessToken), ...(key === undefined ? {} : { 'idempotency-key': key }) },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

function jobId(sourceJobId: string): string {
  const id = jobIds.get(sourceJobId);
  if (id === undefined) throw new Error(`posting ${sourceJobId} was not ingested`);
  return id;
}

/** The key the provider sees for this candidate and posting: the same on every attempt. */
function providerKey(user: SignedIn, sourceJobId: string): string {
  return applicationIdempotencyKey(
    { userId: user.userId, canonicalJobId: jobId(sourceJobId) },
    { provider: 'sample_employer', tenant: TENANT, sourceJobId },
  );
}

function acceptedFor(user: SignedIn, sourceJobId: string): number {
  return control().stats().acceptedByKey[providerKey(user, sourceJobId)] ?? 0;
}

/** A candidate who finished onboarding, with a phone number and a CV whose bytes are really stored. */
async function newCandidate(): Promise<Candidate> {
  const user = await createUser(ctx);
  await onboardCandidate(ctx, user.userId);
  const approved = await loadApprovedProfile(ctx.db, user.userId);
  if (approved === null) throw new Error('no approved profile');
  approved.data.contact.phone = {
    value: PHONE,
    confidence: 0.9,
    evidence: [{ text: PHONE, page: 1, line: 2, cvAssetId: null }],
    origin: 'extracted',
    confirmed: true,
  };
  await ctx.db
    .update(profileRevisions)
    .set({ data: approved.data })
    .where(eq(profileRevisions.id, approved.revisionId));
  await saveVerifiedAnswer(ctx, ctx.db, user.userId, {
    key: 'relocation',
    scope: { country: 'AE', city: 'Abu Dhabi' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    reusePermission: 'always',
    expiresAt: null,
  });
  const [cv] = await ctx.db.select().from(cvAssets).where(eq(cvAssets.userId, user.userId));
  if (cv === undefined) throw new Error('no CV row');
  const bytes = Buffer.from(`%PDF-1.7 synthetic CV of ${user.userId}`);
  await t.storage.put(cv.storageKey, bytes, { contentType: 'application/pdf' });
  await ctx.db
    .update(cvAssets)
    .set({ sha256: sha256Hex(bytes), sizeBytes: bytes.length })
    .where(eq(cvAssets.id, cv.id));
  return { ...(await signInAs(ctx, user.subject)), cvId: cv.id };
}

/** An application to one sample posting with a prepared draft; returns its id. */
async function prepared(user: SignedIn, sourceJobId: string, expected = 'draft_ready'): Promise<string> {
  const created = await post(
    user,
    routes.applicationCreate.path,
    { jobId: jobId(sourceJobId) },
    idempotencyKey(),
  );
  expect(created.statusCode, created.body).toBe(200);
  const { id } = created.json<Application>();
  const draft = await post(user, `/v1/applications/${id}/draft`, {});
  expect(draft.statusCode, draft.body).toBe(200);
  expect(draft.json<ApplicationDetail>().status).toBe(expected);
  return id;
}

function startBody(user: Candidate, applicationIds: string[], overrides: Record<string, unknown> = {}) {
  return {
    applicationIds,
    cvAssetId: user.cvId,
    perRunCap: 5,
    perDayCap: 10,
    expiresAt: new Date(ctx.clock.now().getTime() + 6 * HOUR).toISOString(),
    consent: { textVersion: AUTO_RUN_CONSENT.textVersion, acknowledged: true },
    ...overrides,
  };
}

function startRun(
  user: Candidate,
  applicationIds: string[],
  overrides: Record<string, unknown> = {},
): Promise<LightMyRequestResponse> {
  return post(user, routes.autoRunStart.path, startBody(user, applicationIds, overrides), idempotencyKey());
}

async function started(
  user: Candidate,
  applicationIds: string[],
  overrides: Record<string, unknown> = {},
): Promise<AutoRun> {
  const response = await startRun(user, applicationIds, overrides);
  expect(response.statusCode, response.body).toBe(201);
  return response.json<AutoRun>();
}

async function runOf(user: SignedIn, runId: string): Promise<AutoRun> {
  const response = await get(user, `/v1/auto-runs/${runId}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<AutoRun>();
}

async function detail(user: SignedIn, applicationId: string): Promise<ApplicationDetail> {
  const response = await get(user, `/v1/applications/${applicationId}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ApplicationDetail>();
}

async function statusOf(user: SignedIn, applicationId: string): Promise<[string, string | null]> {
  const application = await detail(user, applicationId);
  return [application.status, application.statusReason];
}

async function statusChanges(user: SignedIn, applicationId: string): Promise<string[]> {
  const response = await get(user, `/v1/applications/${applicationId}/events?limit=100`);
  expect(response.statusCode, response.body).toBe(200);
  return response
    .json<ApplicationEventPage>()
    .items.filter((event: ApplicationEvent) => event.type === 'status_changed')
    .map((event) => `${event.fromStatus ?? 'none'}>${event.toStatus ?? 'none'}`);
}

function attemptsOf(applicationId: string) {
  return ctx.db
    .select()
    .from(applicationAttempts)
    .where(eq(applicationAttempts.applicationId, applicationId))
    .orderBy(asc(applicationAttempts.attemptNo));
}

function receiptsOf(applicationId: string) {
  return ctx.db.select().from(providerReceipts).where(eq(providerReceipts.applicationId, applicationId));
}

async function itemState(runId: string, applicationId: string): Promise<string | undefined> {
  const [row] = await ctx.db
    .select({ state: autoRunItems.state })
    .from(autoRunItems)
    .where(and(eq(autoRunItems.runId, runId), eq(autoRunItems.applicationId, applicationId)));
  return row?.state;
}

async function sentToday(user: SignedIn): Promise<number> {
  const [row] = await ctx.db
    .select({ sentCount: userDailyCounters.sentCount })
    .from(userDailyCounters)
    .where(
      and(
        eq(userDailyCounters.userId, user.userId),
        eq(userDailyCounters.day, ctx.clock.now().toISOString().slice(0, 10)),
      ),
    );
  return row?.sentCount ?? 0;
}

function pipelineJobs(status: 'queued' | 'running' = 'queued') {
  return ctx.db
    .select()
    .from(jobs)
    .where(and(inArray(jobs.kind, [...PIPELINE]), eq(jobs.status, status)))
    .orderBy(asc(jobs.runAt));
}

/** Runs the pipeline jobs that are due now. */
function runDue(): Promise<number> {
  return runJobsUntilIdle(ctx, { kinds: PIPELINE, handlers });
}

/** Runs the pipeline until nothing is left, moving the clock to each scheduled retry (within the budget). */
async function drain(budgetMs = 3 * HOUR): Promise<void> {
  let left = budgetMs;
  for (let round = 0; round < 200; round += 1) {
    await runDue();
    const [next] = await pipelineJobs();
    if (next === undefined) return;
    const wait = next.runAt.getTime() - ctx.clock.now().getTime();
    if (wait > left) return;
    if (wait > 0) {
      t.clock.advance(wait);
      left -= wait;
    }
  }
  throw new Error('drain: the queue never went idle');
}

async function setGrant(capability: 'submit' | 'reconcile', revoked: boolean): Promise<void> {
  await ctx.db
    .update(providerGrants)
    .set({ revokedAt: revoked ? ctx.clock.now() : null })
    .where(
      and(
        eq(providerGrants.provider, 'sample_employer'),
        eq(providerGrants.tenant, TENANT),
        eq(providerGrants.capability, capability),
      ),
    );
}

async function refreshBoard(): Promise<void> {
  expect((await refreshSourceBoard(ctx, boardId)).status).toBe('ok');
}

beforeAll(async () => {
  t = await createTestContext();
  const long = 90 * 24 * 3600;
  ctx = withConfig(withAllProviders(t), {
    features: { submissionsEnabled: true },
    rateLimits: { general: { max: 100_000, windowSeconds: 60 } },
    // Tests move the clock by hours and days: the session must outlive that.
    auth: { accessTokenTtlSeconds: long, refreshTokenTtlSeconds: long, sessionTtlSeconds: long },
  });
  app = buildApp(ctx, { build: BUILD_SHA });
  const board = t.seeded.boards[`sample_employer/${TENANT}`];
  if (board === undefined) throw new Error('the sample employer board is not seeded');
  boardId = board;
  await refreshBoard();
  for (const id of ['1001', '1002', '1007', '1008', '1009', '1010']) {
    const found = await jobOfPosting(ctx, { provider: 'sample_employer', tenant: TENANT, id: `se-${id}` });
    if (found === null) throw new Error(`se-${id} was not ingested`);
    jobIds.set(`se-${id}`, found.job.id);
  }
});

beforeEach(async () => {
  // Earlier tests moved the clock: the postings must have been seen recently again.
  await refreshBoard();
});

afterEach(async () => {
  crashAt = null;
  control().reset();
  await ctx.db.delete(jobs).where(inArray(jobs.kind, [...PIPELINE]));
});

afterAll(async () => {
  await app.close();
  await t.close();
});

describe('consent and start', () => {
  it('previews exactly what the consent screen shows and changes nothing', async () => {
    const user = await newCandidate();
    const ready = await prepared(user, 'se-1002');
    const sensitive = await prepared(user, 'se-1001', 'needs_review');

    const response = await post(user, routes.autoRunPreview.path, {});
    expect(response.statusCode, response.body).toBe(200);
    const preview = response.json<AutoRunPreview>();
    // Without ids the preview covers the `draft_ready` applications only.
    expect(preview.eligible).toHaveLength(1);
    expect(preview.eligible[0]).toMatchObject({
      applicationId: ready,
      provider: 'sample_employer',
      tenant: TENANT,
    });
    expect(preview.notEligible).toEqual([]);
    expect(preview.providers).toEqual(['Sample employer (fixture)']);
    expect(preview.employers).toEqual([preview.eligible[0]?.employer]);
    expect(preview.cv).toMatchObject({ resumeId: user.cvId, filename: 'cv.pdf', versionNo: 1 });
    expect(preview.rules.titles).toEqual(['IT Support Engineer', 'Network Engineer']);
    expect(preview.caps).toEqual({ perRun: 5, perDay: 10, remainingToday: 10 });
    expect(preview.defaultExpiresAt).toBe(new Date(ctx.clock.now().getTime() + 24 * HOUR).toISOString());
    expect(preview.consent).toEqual({
      textVersion: AUTO_RUN_CONSENT.textVersion,
      text: AUTO_RUN_CONSENT.text,
    });
    expect(preview.answerPolicy.length).toBeGreaterThan(0);

    // Named explicitly, the application that needs review is listed with the reason.
    const both = await post(user, routes.autoRunPreview.path, { applicationIds: [ready, sensitive] });
    const named = both.json<AutoRunPreview>();
    expect(named.eligible.map((item) => item.applicationId)).toEqual([ready]);
    expect(named.notEligible.map((item) => item.applicationId)).toEqual([sensitive]);
    expect(named.notEligible[0]?.blockers.length).toBeGreaterThan(0);

    // A preview is a read: no run, no job, no request to the employer's application endpoint.
    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, user.userId))).toEqual([]);
    expect(await pipelineJobs()).toEqual([]);
    expect(control().stats().totalPosts).toBe(0);
    expect(await statusOf(user, ready)).toEqual(['draft_ready', null]);
  });

  it('never starts without the acknowledgement of the current consent text', async () => {
    const user = await newCandidate();
    const ready = await prepared(user, 'se-1002');

    const notAcknowledged = await startRun(user, [ready], {
      consent: { textVersion: AUTO_RUN_CONSENT.textVersion, acknowledged: false },
    });
    expect(notAcknowledged.statusCode).toBe(400);
    const noConsent = await post(
      user,
      routes.autoRunStart.path,
      { ...startBody(user, [ready]), consent: undefined },
      idempotencyKey(),
    );
    expect(noConsent.statusCode).toBe(400);
    const oldText = await startRun(user, [ready], {
      consent: { textVersion: 'auto-run-older-text', acknowledged: true },
    });
    expect(errorOf(oldText).code).toBe('consent_required');
    const past = await startRun(user, [ready], {
      expiresAt: new Date(ctx.clock.now().getTime() - 1_000).toISOString(),
    });
    expect(past.statusCode).toBe(400);
    const noKey = await post(user, routes.autoRunStart.path, startBody(user, [ready]));
    expect(errorOf(noKey).code).toBe('idempotency_key_required');

    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, user.userId))).toEqual([]);
    expect(
      await ctx.db.select().from(consentReceipts).where(eq(consentReceipts.userId, user.userId)),
    ).toEqual([]);
    expect(await statusOf(user, ready)).toEqual(['draft_ready', null]);
    expect(await pipelineJobs()).toEqual([]);
    const current = await get(user, routes.autoRunCurrent.path);
    expect(current.json<{ run: AutoRun | null }>().run).toBeNull();
  });

  it('happy path: se-1002 is sent once and confirmed, se-1001 stays in review', async () => {
    const user = await newCandidate();
    const ready = await prepared(user, 'se-1002');
    const sensitive = await prepared(user, 'se-1001', 'needs_review');

    // Caps above the configured ceiling are clamped; the item that needs review is not queued.
    const body = startBody(user, [ready, sensitive], { perRunCap: 50, perDayCap: 200 });
    const key = idempotencyKey();
    const response = await post(user, routes.autoRunStart.path, body, key);
    expect(response.statusCode, response.body).toBe(201);
    const run = response.json<AutoRun>();
    expect(run).toMatchObject({
      status: 'active',
      caps: { perRun: ctx.config.limits.autoApplyMaxPerRun, perDay: ctx.config.limits.autoApplyMaxPerDay },
      sentCount: 0,
      expiresAt: body.expiresAt,
      counts: { total: 1, pending: 1, inFlight: 0, done: 0, review: 0, cancelled: 0, failed: 0 },
    });
    expect(run.items).toHaveLength(1);
    expect(run.items[0]).toMatchObject({
      applicationId: ready,
      state: 'pending',
      applicationStatus: 'queued',
      inFlight: false,
    });

    // The consent receipt holds the exact scope: only what is really queued.
    const [receipt] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.userId, user.userId));
    expect(receipt).toMatchObject({
      kind: 'auto_run',
      textVersion: AUTO_RUN_CONSENT.textVersion,
      revokedAt: null,
    });
    expect(receipt?.expiresAt?.toISOString()).toBe(body.expiresAt);
    expect(receipt?.scope).toMatchObject({
      kind: 'auto_run',
      applicationIds: [ready],
      targets: [{ provider: 'sample_employer', tenant: TENANT }],
      cvAssetId: user.cvId,
      perRunCap: ctx.config.limits.autoApplyMaxPerRun,
      perDayCap: ctx.config.limits.autoApplyMaxPerDay,
      expiresAt: body.expiresAt,
      text: AUTO_RUN_CONSENT.text,
    });

    // One job per item; the same request again returns the same run and queues nothing more.
    const queued = await pipelineJobs();
    expect(queued.map((job) => [job.kind, job.payload])).toEqual([
      ['application.submit', { applicationId: ready, runId: run.id }],
    ]);
    const replay = await post(user, routes.autoRunStart.path, body, key);
    expect(replay.json<AutoRun>().id).toBe(run.id);
    const again = await post(user, routes.autoRunStart.path, body, idempotencyKey());
    expect(again.json<AutoRun>().id).toBe(run.id);
    expect(await pipelineJobs()).toHaveLength(1);
    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, user.userId))).toHaveLength(1);
    // One open run per user: a different request is refused while this one is open.
    const other = await prepared(user, 'se-1007');
    const second = await startRun(user, [other]);
    expect(second.statusCode).toBe(409);
    expect(errorOf(second)).toMatchObject({ code: 'conflict', details: { reason: 'run_already_open' } });
    expect(await statusOf(user, other)).toEqual(['draft_ready', null]);
    const current = await get(user, routes.autoRunCurrent.path);
    expect(current.json<{ run: AutoRun | null }>().run?.id).toBe(run.id);
    expect(await statusOf(user, ready)).toEqual(['queued', null]);

    await drain();

    // Exactly one receipt, one attempt, one acceptance at the provider.
    const application = await detail(user, ready);
    expect(application).toMatchObject({ status: 'submitted', bucket: 'confirmed_submitted', mode: 'auto' });
    expect(application.submittedAt).not.toBeNull();
    const stored = await receiptsOf(ready);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ provider: 'sample_employer', tenant: TENANT, reconciled: false });
    const attempts = await attemptsOf(ready);
    expect(attempts.map((attempt) => [attempt.attemptNo, attempt.status])).toEqual([[1, 'accepted']]);
    expect(attempts[0]?.idempotencyKey).toBe(providerKey(user, 'se-1002'));
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await statusChanges(user, ready)).toEqual([
      'none>shortlisted',
      'shortlisted>draft_ready',
      'draft_ready>queued',
      'queued>submitting',
      'submitting>submitted',
    ]);

    // The receipt the candidate can read: ids, a revision and a digest. No answer, no contact data.
    const receiptResponse = await get(user, `/v1/applications/${ready}/receipt`);
    expect(receiptResponse.statusCode, receiptResponse.body).toBe(200);
    const shown = receiptResponse.json<Receipt>();
    expect(shown.summary).toMatchObject({ sourceJobId: 'se-1002', cvAssetId: user.cvId });
    expect(shown.summary.questionIds).toContain('expected_salary');
    expect(receiptResponse.body).not.toContain(PHONE);
    expect(receiptResponse.body).not.toContain(EMAIL);
    expect(receiptResponse.body).not.toContain('10000');

    // se-1001 was never queued and never sent: it waits for the candidate.
    expect((await statusOf(user, sensitive))[0]).toBe('needs_review');
    expect(await attemptsOf(sensitive)).toEqual([]);
    expect(acceptedFor(user, 'se-1001')).toBe(0);

    // The run is complete and no longer the current one.
    const finished = await runOf(user, run.id);
    expect(finished).toMatchObject({
      status: 'completed',
      sentCount: 1,
      counts: { total: 1, pending: 0, inFlight: 0, done: 1, review: 0, cancelled: 0, failed: 0 },
    });
    expect(finished.completedAt).not.toBeNull();
    expect(finished.items[0]).toMatchObject({
      state: 'done',
      applicationStatus: 'submitted',
      inFlight: false,
    });
    expect((await get(user, routes.autoRunCurrent.path)).json<{ run: AutoRun | null }>().run).toBeNull();
    expect(await sentToday(user)).toBe(1);

    // The event feed by cursor: in order, complete, and free of personal data.
    const first = await get(user, `/v1/auto-runs/${run.id}/events?limit=4`);
    expect(first.statusCode, first.body).toBe(200);
    const page = first.json<RunEventPage>();
    expect(page.items).toHaveLength(4);
    const rest = await get(user, `/v1/auto-runs/${run.id}/events?after=${page.nextAfter}&limit=100`);
    const tail = rest.json<RunEventPage>();
    const all = [...page.items, ...tail.items];
    expect(all.map((event) => event.seq)).toEqual([...all.map((event) => event.seq)].sort((a, b) => a - b));
    expect(new Set(all.map((event) => event.seq)).size).toBe(all.length);
    const types = all.map((event) => event.type);
    for (const type of [
      'run_started',
      'run_item_queued',
      'attempt_prepared',
      'attempt_sending',
      'attempt_accepted',
      'receipt_stored',
      'run_completed',
    ]) {
      expect(types, type).toContain(type);
    }
    expect(types.indexOf('attempt_prepared')).toBeLessThan(types.indexOf('attempt_sending'));
    expect(types.indexOf('attempt_sending')).toBeLessThan(types.indexOf('attempt_accepted'));
    expect(all.every((event) => event.runId === run.id)).toBe(true);
    const after = await get(user, `/v1/auto-runs/${run.id}/events?after=${tail.nextAfter}`);
    expect(after.json<RunEventPage>()).toEqual({ items: [], nextAfter: tail.nextAfter });
    expect(first.body + rest.body).not.toContain(PHONE);
    expect(first.body + rest.body).not.toContain(EMAIL);
    expect(t.logger.rawText()).not.toContain(PHONE);
    expect(t.logger.rawText()).not.toContain(EMAIL);
  });

  it('blocks a duplicate attempt: running the jobs again sends nothing', async () => {
    const user = await newCandidate();
    const ready = await prepared(user, 'se-1002');
    const run = await started(user, [ready]);
    await drain();
    expect((await statusOf(user, ready))[0]).toBe('submitted');
    const [attempt] = await attemptsOf(ready);
    if (attempt === undefined) throw new Error('no attempt');

    // The same jobs again (a lease that expired, a retry, an operator's replay).
    for (let round = 0; round < 3; round += 1) {
      await ctx.queue.enqueue(ctx.db, {
        kind: 'application.submit',
        payload: { applicationId: ready, runId: run.id },
      });
      await ctx.queue.enqueue(ctx.db, { kind: 'application.reconcile', payload: { attemptId: attempt.id } });
    }
    await drain();

    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0, lookups: 0 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await attemptsOf(ready)).toHaveLength(1);
    expect(await receiptsOf(ready)).toHaveLength(1);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(await sentToday(user)).toBe(1);

    // A new run cannot take an application that is already submitted.
    const again = await startRun(user, [ready]);
    expect(again.statusCode).toBe(409);
    expect(errorOf(again).details).toMatchObject({ reason: 'no_eligible_applications' });
  });
});

describe('caps', () => {
  it('enforces the per-run cap (1) and the per-day cap (2)', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const c = await prepared(user, 'se-1009');
    const d = await prepared(user, 'se-1008');
    const caps = { perRunCap: 1, perDayCap: 2 };

    // Run 1: two items, one unit. One is sent; the other returns to the candidate unsent.
    const first = await started(user, [a, b], caps);
    expect(first.caps).toEqual({ perRun: 1, perDay: 2 });
    await drain();
    const afterFirst = await runOf(user, first.id);
    expect(afterFirst).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(afterFirst.counts).toMatchObject({ done: 1, cancelled: 1, pending: 0 });
    const statuses = [await statusOf(user, a), await statusOf(user, b)];
    expect(statuses.map(([status]) => status).sort()).toEqual(['draft_ready', 'submitted']);
    expect(statuses.find(([status]) => status === 'draft_ready')).toEqual(['draft_ready', 'cap_exceeded']);
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    const events = (await get(user, `/v1/auto-runs/${first.id}/events?limit=100`)).json<RunEventPage>();
    expect(events.items.find((event) => event.type === 'run_cap_reached')?.detail).toMatchObject({
      cap: 'per_run',
    });
    const left = statuses[0]?.[0] === 'draft_ready' ? a : b;

    // Run 2: the one that was left over. The day now stands at 2 of 2.
    const second = await started(user, [left], caps);
    await drain();
    expect((await statusOf(user, left))[0]).toBe('submitted');
    expect(await runOf(user, second.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(await sentToday(user)).toBe(2);
    expect(control().stats()).toMatchObject({ totalPosts: 2, acceptedTotal: 2 });
    const preview = (
      await post(user, routes.autoRunPreview.path, { applicationIds: [c] })
    ).json<AutoRunPreview>();
    // The preview counts what the day has left under the candidate's own setting (10 a day).
    expect(preview.caps).toMatchObject({ perDay: 10, remainingToday: 8 });

    // Run 3 reaches past midnight: the day is full, so the item waits for the new day unsent.
    const midnight = new Date(ctx.clock.now());
    midnight.setUTCHours(24, 0, 0, 0);
    const third = await started(user, [c], {
      ...caps,
      expiresAt: new Date(midnight.getTime() + 2 * HOUR).toISOString(),
    });
    await runDue();
    expect(await statusOf(user, c)).toEqual(['queued', null]);
    expect(await runOf(user, third.id)).toMatchObject({ status: 'active', sentCount: 0 });
    expect(await itemState(third.id, c)).toBe('pending');
    expect(control().stats().totalPosts).toBe(2);
    expect(await attemptsOf(c)).toEqual([]);
    const [waiting] = await pipelineJobs();
    expect(waiting?.runAt.toISOString()).toBe(midnight.toISOString());

    t.clock.set(new Date(midnight.getTime() + 1_000));
    await refreshBoard();
    await drain();
    expect((await statusOf(user, c))[0]).toBe('submitted');
    expect(await runOf(user, third.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(await sentToday(user)).toBe(1);

    // Run 4 ends before the next day and the day (cap 1) is full: the item goes back unsent.
    const fourth = await started(user, [d], {
      perRunCap: 1,
      perDayCap: 1,
      expiresAt: new Date(ctx.clock.now().getTime() + HOUR).toISOString(),
    });
    await drain();
    expect(await statusOf(user, d)).toEqual(['draft_ready', 'cap_exceeded']);
    expect(await runOf(user, fourth.id)).toMatchObject({ status: 'completed', sentCount: 0 });
    expect(await attemptsOf(d)).toEqual([]);
    expect(await sentToday(user)).toBe(1);
    expect(control().stats()).toMatchObject({ totalPosts: 3, acceptedTotal: 3 });
    expect(acceptedFor(user, 'se-1008')).toBe(0);
  });
});

describe('pause, resume, stop and expiry', () => {
  it('pause holds pending items; resume sends them', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const run = await started(user, [a, b]);

    const paused = await post(user, `/v1/auto-runs/${run.id}/pause`);
    expect(paused.statusCode, paused.body).toBe(200);
    expect(paused.json<AutoRun>()).toMatchObject({ status: 'paused' });
    expect(paused.json<AutoRun>().pausedAt).not.toBeNull();
    // Pausing twice changes nothing.
    expect((await post(user, `/v1/auto-runs/${run.id}/pause`)).json<AutoRun>().status).toBe('paused');

    // The queued jobs run and send nothing.
    await drain();
    expect(control().stats().totalPosts).toBe(0);
    expect(await statusOf(user, a)).toEqual(['queued', null]);
    expect(await statusOf(user, b)).toEqual(['queued', null]);
    expect(await runOf(user, run.id)).toMatchObject({
      status: 'paused',
      counts: { total: 2, pending: 2, inFlight: 0 },
    });
    expect(await attemptsOf(a)).toEqual([]);
    expect(await pipelineJobs()).toEqual([]);

    const resumed = await post(user, `/v1/auto-runs/${run.id}/resume`);
    expect(resumed.statusCode, resumed.body).toBe(200);
    expect(resumed.json<AutoRun>()).toMatchObject({ status: 'active', pausedAt: null });
    expect(await pipelineJobs()).toHaveLength(2);
    await drain();
    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect((await statusOf(user, b))[0]).toBe('submitted');
    expect(control().stats()).toMatchObject({ totalPosts: 2, acceptedTotal: 2 });
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 2 });

    // A finished run can be neither paused nor resumed.
    expect(errorOf(await post(user, `/v1/auto-runs/${run.id}/pause`)).code).toBe('run_not_active');
    expect(errorOf(await post(user, `/v1/auto-runs/${run.id}/resume`)).code).toBe('run_not_active');
  });

  it('stop returns pending items to draft_ready while the in-flight one finishes', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const run = await started(user, [a, b]);

    // The first request is accepted by the employer but the answer carries no acceptance signal.
    control().failNext('accept_without_signal');
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    const flying = (await statusOf(user, a))[0] === 'submitting' ? a : b;
    const waiting = flying === a ? b : a;
    expect(await statusOf(user, flying)).toEqual(['submitting', null]);
    expect(await statusOf(user, waiting)).toEqual(['queued', null]);
    expect((await detail(user, flying)).inFlight).toBe(true);

    const stopped = await post(user, `/v1/auto-runs/${run.id}/stop`);
    expect(stopped.statusCode, stopped.body).toBe(200);
    const stopping = stopped.json<AutoRun>();
    expect(stopping).toMatchObject({
      status: 'stopping',
      counts: { total: 2, pending: 0, inFlight: 1, cancelled: 1 },
    });
    expect(stopping.items.find((item) => item.applicationId === flying)).toMatchObject({
      state: 'in_flight',
      inFlight: true,
    });
    expect(await statusOf(user, waiting)).toEqual(['draft_ready', 'run_stopped']);
    expect((await detail(user, waiting)).runId).toBeNull();
    // The consent is withdrawn with the stop.
    const [consent] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.userId, user.userId));
    expect(consent?.revokedAt).not.toBeNull();
    // Still the user's open run until the request on the wire is settled.
    expect((await get(user, routes.autoRunCurrent.path)).json<{ run: AutoRun | null }>().run?.id).toBe(
      run.id,
    );
    expect(errorOf(await post(user, `/v1/auto-runs/${run.id}/resume`)).code).toBe('run_not_active');

    await drain();

    // The in-flight one was left to finish: reconciliation found it and recorded it once.
    expect((await statusOf(user, flying))[0]).toBe('submitted');
    expect((await receiptsOf(flying))[0]).toMatchObject({ reconciled: true });
    // The stopped one was never sent, although its job was still in the queue.
    expect(await statusOf(user, waiting)).toEqual(['draft_ready', 'run_stopped']);
    expect(await attemptsOf(waiting)).toEqual([]);
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    const done = await runOf(user, run.id);
    expect(done).toMatchObject({ status: 'stopped', counts: { done: 1, cancelled: 1, inFlight: 0 } });
    expect(done.stoppedAt).not.toBeNull();
    // Stopping again changes nothing, and the released draft can enter a new run.
    expect((await post(user, `/v1/auto-runs/${run.id}/stop`)).json<AutoRun>().status).toBe('stopped');
    const next = await started(user, [waiting]);
    await drain();
    expect((await statusOf(user, waiting))[0]).toBe('submitted');
    expect(await runOf(user, next.id)).toMatchObject({ status: 'completed' });
  });

  it('an expired run cannot be resumed and sends nothing', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const soon = (): string => new Date(ctx.clock.now().getTime() + HOUR).toISOString();

    // Paused, then the consent runs out: resume asks for a new run.
    const first = await started(user, [a], { expiresAt: soon() });
    expect((await post(user, `/v1/auto-runs/${first.id}/pause`)).statusCode).toBe(200);
    t.clock.advance(HOUR + 1_000);
    const resume = await post(user, `/v1/auto-runs/${first.id}/resume`);
    expect(resume.statusCode).toBe(409);
    expect(errorOf(resume).code).toBe('consent_expired');
    expect(await runOf(user, first.id)).toMatchObject({
      status: 'expired',
      counts: { cancelled: 1, pending: 0 },
    });
    expect(await statusOf(user, a)).toEqual(['draft_ready', 'run_expired']);
    expect(errorOf(await post(user, `/v1/auto-runs/${first.id}/resume`)).code).toBe('consent_expired');
    expect(errorOf(await post(user, `/v1/auto-runs/${first.id}/pause`)).code).toBe('run_expired');
    await drain();
    expect(control().stats().totalPosts).toBe(0);

    // Active and past its expiry when the worker gets to it: the worker expires it instead of sending.
    const second = await started(user, [a], { expiresAt: soon() });
    t.clock.advance(HOUR + 1_000);
    await drain();
    expect(await runOf(user, second.id)).toMatchObject({ status: 'expired' });
    expect(await statusOf(user, a)).toEqual(['draft_ready', 'run_expired']);
    expect(control().stats().totalPosts).toBe(0);

    // The sweep does the same for a run nobody touches.
    const third = await started(user, [a], { expiresAt: soon() });
    t.clock.advance(HOUR + 1_000);
    expect(await sweepAutoRuns(ctx)).toMatchObject({ expired: 1 });
    expect(await runOf(user, third.id)).toMatchObject({ status: 'expired' });
    expect(await statusOf(user, a)).toEqual(['draft_ready', 'run_expired']);
    await drain();
    expect(control().stats().totalPosts).toBe(0);
    expect(await attemptsOf(a)).toEqual([]);
    expect((await get(user, routes.autoRunCurrent.path)).json<{ run: AutoRun | null }>().run).toBeNull();

    // Fresh consent is the only way on.
    const fresh = await started(user, [a]);
    await drain();
    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect(await runOf(user, fresh.id)).toMatchObject({ status: 'completed' });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
  });
});

describe('worker restarts', () => {
  it('between prepared and sending: nothing left, so the next run sends (once)', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    crashAt = 'prepared';
    await runDue();
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['prepared']);
    expect(await itemState(run.id, a)).toBe('in_flight');
    expect(control().stats().totalPosts).toBe(0);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'active', sentCount: 1 });

    await drain();

    expect((await statusOf(user, a))[0]).toBe('submitted');
    const attempts = await attemptsOf(a);
    expect(attempts.map((attempt) => [attempt.attemptNo, attempt.status, attempt.errorCode])).toEqual([
      [1, 'failed_transport', 'interrupted_before_send'],
      [2, 'accepted', null],
    ]);
    // The same key on both attempts, one request, one acceptance, one receipt, one unit counted.
    expect(new Set(attempts.map((attempt) => attempt.idempotencyKey))).toEqual(
      new Set([providerKey(user, 'se-1002')]),
    );
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, lookups: 0 });
    expect(await receiptsOf(a)).toHaveLength(1);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(await sentToday(user)).toBe(1);
  });

  it('after sending, request never left: reconcile first, then one safe send', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    crashAt = 'sending';
    await runDue();
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['sending']);
    expect(control().stats().totalPosts).toBe(0);

    // The retried job must not send: it only schedules the lookup.
    t.clock.advance(60_000);
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    expect(control().stats()).toMatchObject({ totalPosts: 0, lookups: 0 });
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['sending']);
    expect((await pipelineJobs()).map((job) => job.kind)).toEqual(['application.reconcile']);

    await drain();

    // The provider said "not found": only then a second attempt, with the same key.
    expect((await statusOf(user, a))[0]).toBe('submitted');
    const attempts = await attemptsOf(a);
    expect(attempts.map((attempt) => [attempt.attemptNo, attempt.status, attempt.errorCode])).toEqual([
      [1, 'failed_transport', 'not_received'],
      [2, 'accepted', null],
    ]);
    expect(attempts[1]?.idempotencyKey).toBe(attempts[0]?.idempotencyKey);
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, lookups: 1 });
    expect(await receiptsOf(a)).toHaveLength(1);
    expect(await statusChanges(user, a)).toEqual([
      'none>shortlisted',
      'shortlisted>draft_ready',
      'draft_ready>queued',
      'queued>submitting',
      'submitting>failed_retryable',
      'failed_retryable>queued',
      'queued>submitting',
      'submitting>submitted',
    ]);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
  });

  it('after the employer accepted: reconcile finds the receipt, no second POST', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    crashAt = 'sent';
    await runDue();
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['sending']);
    expect(await receiptsOf(a)).toEqual([]);
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    expect((await detail(user, a)).inFlight).toBe(true);

    await drain();

    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect((await attemptsOf(a)).map((attempt) => [attempt.attemptNo, attempt.status])).toEqual([
      [1, 'accepted'],
    ]);
    const receipts = await receiptsOf(a);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ reconciled: true });
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0, lookups: 1 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
  });
});

describe('ambiguous outcomes and reconciliation', () => {
  it('timeout after accept: reconcile finds the receipt, exactly one acceptance', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    control().failNext('timeout_after_accept');
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    // The request timed out: the outcome is unknown and nothing is sent again.
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    const [unknown] = await attemptsOf(a);
    expect(unknown).toMatchObject({ status: 'unknown', errorCode: 'timeout' });
    expect((await pipelineJobs()).map((job) => job.kind)).toEqual(['application.reconcile']);
    expect((await runOf(user, run.id)).items[0]).toMatchObject({ state: 'in_flight', inFlight: true });

    await drain();

    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['accepted']);
    const receipts = await receiptsOf(a);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ reconciled: true });
    expect(control().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    const types = (await get(user, `/v1/auto-runs/${run.id}/events?limit=100`))
      .json<RunEventPage>()
      .items.map((event) => event.type);
    expect(types).toContain('attempt_ambiguous');
    expect(types).toContain('reconcile_scheduled');
    expect(types).toContain('reconcile_accepted');
    expect(types).not.toContain('attempt_accepted');
  });

  it('accept without signal and no reconciliation: unknown_outcome, never retried', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    control().failNext('accept_without_signal');
    control().disableReconcile();
    // An HTTP 200 alone is not acceptance.
    await runDue();
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    expect(await receiptsOf(a)).toEqual([]);

    await drain();

    // 30 s, 2 min, 10 min, 30 min, then it is the candidate's to resolve.
    expect(await statusOf(user, a)).toEqual(['unknown_outcome', 'reconcile_unavailable']);
    const application = await detail(user, a);
    expect(application).toMatchObject({ bucket: 'needs_review', inFlight: true });
    const [attempt] = await attemptsOf(a);
    expect(attempt).toMatchObject({ status: 'unknown', reconcileAttempts: 4 });
    expect(await receiptsOf(a)).toEqual([]);
    expect(control().stats()).toMatchObject({ totalPosts: 1, lookups: 5 });
    const finished = await runOf(user, run.id);
    expect(finished).toMatchObject({ status: 'completed', sentCount: 1, counts: { review: 1, done: 0 } });
    expect(finished.items[0]).toMatchObject({ state: 'review', applicationStatus: 'unknown_outcome' });

    // Nothing is queued and nothing more is ever sent, however long we wait.
    expect(await pipelineJobs()).toEqual([]);
    t.clock.advance(2 * HOUR);
    const sweep = await sweepAutoRuns(ctx);
    expect(sweep.recovered).toBe(0);
    expect(sweep.unknownOutcomes).toBeGreaterThanOrEqual(1);
    await drain();
    expect(control().stats()).toMatchObject({ totalPosts: 1, lookups: 5 });
    expect((await attemptsOf(a)).map((item) => item.attemptNo)).toEqual([1]);
    // Not even a new run: the application is not `draft_ready`.
    expect((await startRun(user, [a])).statusCode).toBe(409);

    // The candidate reconciles by hand.
    const manual = await post(user, `/v1/applications/${a}/reconcile`, { resolution: 'confirmed_received' });
    expect(manual.statusCode, manual.body).toBe(200);
    expect(manual.json<Application>().status).toBe('submitted_manual');
    expect(await receiptsOf(a)).toEqual([]);
  });

  it('reconciliation that is no longer permitted ends in unknown_outcome without a lookup', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    await started(user, [a]);

    control().failNext('accept_without_signal');
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    await setGrant('reconcile', true);
    try {
      await drain();
      expect(await statusOf(user, a)).toEqual(['unknown_outcome', 'reconcile_not_permitted']);
      expect(control().stats()).toMatchObject({ totalPosts: 1, lookups: 0 });
      expect(await pipelineJobs()).toEqual([]);
    } finally {
      await setGrant('reconcile', false);
    }
  });

  it('retries only what is safe: rate limit, lost connection, repeated server errors', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const c = await prepared(user, 'se-1009');

    // 429: the employer refused, so a later try is safe. It waits at least as long as advertised.
    control().failNext('rate_limited', { retryAfterSeconds: 45 });
    const first = await started(user, [a]);
    const startedAt = ctx.clock.now().getTime();
    await runDue();
    expect(await statusOf(user, a)).toEqual(['queued', null]);
    expect(await itemState(first.id, a)).toBe('pending');
    expect(await runOf(user, first.id)).toMatchObject({ status: 'active', sentCount: 0 });
    const [retry] = await pipelineJobs();
    expect(retry?.runAt.getTime()).toBeGreaterThanOrEqual(startedAt + 45_000);
    await drain();
    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect((await attemptsOf(a)).map((attempt) => [attempt.status, attempt.errorCode])).toEqual([
      ['rejected', 'rate_limited'],
      ['accepted', null],
    ]);
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await runOf(user, first.id)).toMatchObject({ status: 'completed', sentCount: 1 });

    // Connection lost before the employer processed it: unknown, so ask first; "not found" allows a resend.
    control().failNext('drop_connection_before_processing');
    const second = await started(user, [b]);
    await drain();
    expect((await statusOf(user, b))[0]).toBe('submitted');
    expect((await attemptsOf(b)).map((attempt) => [attempt.status, attempt.errorCode])).toEqual([
      ['failed_transport', 'not_received'],
      ['accepted', null],
    ]);
    expect((await receiptsOf(b))[0]).toMatchObject({ reconciled: false });
    expect(acceptedFor(user, 'se-1007')).toBe(1);
    expect(await runOf(user, second.id)).toMatchObject({ status: 'completed', sentCount: 1 });

    // The employer keeps failing: a bounded number of tries, then a final failure. Units are returned.
    const before = control().stats().totalPosts;
    const sentBefore = await sentToday(user);
    control().failNext('http_500', { times: 5 });
    const third = await started(user, [c]);
    await drain();
    expect(await statusOf(user, c)).toEqual(['failed_final', 'provider_unavailable']);
    expect((await attemptsOf(c)).map((attempt) => attempt.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
    ]);
    expect(control().stats().totalPosts - before).toBe(3);
    expect(acceptedFor(user, 'se-1009')).toBe(0);
    expect(await runOf(user, third.id)).toMatchObject({
      status: 'completed',
      sentCount: 0,
      counts: { failed: 1 },
    });
    expect(await sentToday(user)).toBe(sentBefore);
  });
});

describe('pre-flight: what changed since the candidate reviewed the draft', () => {
  it('a changed form goes to review and is not sent', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);
    expect(control().setFormRevision('se-1002', 'rev-changed-after-review')).toBe(true);

    await drain();

    expect(await statusOf(user, a)).toEqual(['needs_review', 'form_changed']);
    expect(await attemptsOf(a)).toEqual([]);
    expect(control().stats().totalPosts).toBe(0);
    const finished = await runOf(user, run.id);
    expect(finished).toMatchObject({ status: 'completed', sentCount: 0, counts: { review: 1 } });
    const events = (await get(user, `/v1/auto-runs/${run.id}/events?limit=100`)).json<RunEventPage>();
    expect(events.items.find((event) => event.type === 'preflight_blocked')?.detail).toMatchObject({
      step: 'C6',
      reason: 'form_changed',
    });
    expect(await sentToday(user)).toBe(0);
  });

  it('a revoked grant and a revoked key go to review', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');

    // The operator revokes the submit grant after the run started.
    const first = await started(user, [a]);
    await setGrant('submit', true);
    try {
      await drain();
      expect(await statusOf(user, a)).toEqual(['needs_review', 'grant_revoked']);
      expect(await runOf(user, first.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
      // And no run can start on the strength of a revoked grant.
      const refused = await startRun(user, [b]);
      expect(refused.statusCode).toBe(403);
      expect(errorOf(refused).code).toBe('grant_revoked');
      expect(await statusOf(user, b)).toEqual(['draft_ready', null]);
    } finally {
      await setGrant('submit', false);
    }
    expect(control().stats().totalPosts).toBe(0);

    // The employer revokes the key: the form cannot be read, nothing is sent.
    const second = await started(user, [b]);
    control().revokeKey();
    await drain();
    expect(await statusOf(user, b)).toEqual(['needs_review', 'provider_unauthorized']);
    expect(await runOf(user, second.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
    expect(control().stats().totalPosts).toBe(0);
    expect(await attemptsOf(a)).toEqual([]);
    expect(await attemptsOf(b)).toEqual([]);
  });

  it('a closed job fails for good', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1009');
    const run = await started(user, [a]);
    expect(control().closeJob('se-1009')).toBe(true);

    await drain();

    expect(await statusOf(user, a)).toEqual(['failed_final', 'job_closed']);
    expect(await attemptsOf(a)).toEqual([]);
    expect(control().stats().totalPosts).toBe(0);
    expect(await runOf(user, run.id)).toMatchObject({
      status: 'completed',
      sentCount: 0,
      counts: { failed: 1 },
    });
    expect((await statusChanges(user, a)).slice(-2)).toEqual([
      'queued>submitting',
      'submitting>failed_final',
    ]);
  });

  it('an engaged kill switch blocks start and sending', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const engage = (engaged: boolean) =>
      setKillSwitch(ctx, { scope: 'global', engaged, reason: 'test', updatedBy: 'test' });

    await engage(true);
    try {
      const refused = await startRun(user, [a]);
      expect(refused.statusCode).toBe(503);
      expect(errorOf(refused).code).toBe('kill_switch_engaged');
      expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, user.userId))).toEqual([]);
      expect(await statusOf(user, a)).toEqual(['draft_ready', null]);
      expect(await pipelineJobs()).toEqual([]);
    } finally {
      await engage(false);
    }

    // Engaged after the candidate consented: the worker checks again immediately before sending.
    const run = await started(user, [a]);
    await engage(true);
    try {
      await drain();
      expect(await statusOf(user, a)).toEqual(['needs_review', 'kill_switch_engaged']);
      expect(await attemptsOf(a)).toEqual([]);
      expect(control().stats().totalPosts).toBe(0);
      expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
    } finally {
      await engage(false);
    }

    // The configuration switch does the same without a database change.
    const off = withConfig(ctx, { features: { writesKillSwitch: true } });
    const b = await prepared(user, 'se-1007');
    const second = await started(user, [b]);
    await runJobsUntilIdle(off, { kinds: PIPELINE, handlers });
    expect(await statusOf(user, b)).toEqual(['needs_review', 'kill_switch_engaged']);
    expect(control().stats().totalPosts).toBe(0);
    expect(await runOf(user, second.id)).toMatchObject({ status: 'completed' });
  });

  it('a stale, expired or changed posting is never sent', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const c = await prepared(user, 'se-1010');
    const later = (): string => new Date(ctx.clock.now().getTime() + 72 * HOUR).toISOString();

    // Not seen for longer than the freshness window by the time the worker gets to it.
    const first = await started(user, [a], { expiresAt: later() });
    t.clock.advance(25 * HOUR);
    await drain();
    expect(await statusOf(user, a)).toEqual(['needs_review', 'job_stale']);
    expect(await runOf(user, first.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });

    // Expired in the meantime.
    await refreshBoard();
    const second = await started(user, [b], { expiresAt: later() });
    await ctx.db
      .update(canonicalJobs)
      .set({ status: 'expired' })
      .where(eq(canonicalJobs.id, jobId('se-1007')));
    try {
      await drain();
      expect(await statusOf(user, b)).toEqual(['needs_review', 'job_expired']);
      expect(await runOf(user, second.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
    } finally {
      await ctx.db
        .update(canonicalJobs)
        .set({ status: 'active' })
        .where(eq(canonicalJobs.id, jobId('se-1007')));
    }

    // The posting itself changed after the draft was prepared.
    const [job] = await ctx.db
      .select()
      .from(canonicalJobs)
      .where(eq(canonicalJobs.id, jobId('se-1010')));
    if (job === undefined) throw new Error('no job');
    const third = await started(user, [c], { expiresAt: later() });
    await ctx.db
      .update(canonicalJobs)
      .set({ postingRevision: 'changed-by-the-employer' })
      .where(eq(canonicalJobs.id, job.id));
    try {
      await drain();
      expect(await statusOf(user, c)).toEqual(['needs_review', 'posting_changed']);
      expect(await runOf(user, third.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
    } finally {
      await ctx.db
        .update(canonicalJobs)
        .set({ postingRevision: job.postingRevision })
        .where(eq(canonicalJobs.id, job.id));
    }

    expect(control().stats().totalPosts).toBe(0);
    for (const id of [a, b, c]) expect(await attemptsOf(id)).toEqual([]);
    expect(await sentToday(user)).toBe(0);
  });

  it('consent that does not cover the application, or a CV that is gone, goes to review', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');

    // The receipt is revoked behind the run's back (a withdrawal that did not stop the run).
    const first = await started(user, [a]);
    await ctx.db
      .update(consentReceipts)
      .set({ revokedAt: ctx.clock.now() })
      .where(and(eq(consentReceipts.userId, user.userId), isNull(consentReceipts.revokedAt)));
    await drain();
    expect(await statusOf(user, a)).toEqual(['needs_review', 'consent_revoked']);
    expect(await runOf(user, first.id)).toMatchObject({ status: 'completed' });

    // The stored CV no longer matches the digest the candidate's CV was recorded with.
    const second = await started(user, [b]);
    await ctx.db
      .update(cvAssets)
      .set({ sha256: sha256Hex('another file') })
      .where(eq(cvAssets.id, user.cvId));
    await drain();
    expect(await statusOf(user, b)).toEqual(['needs_review', 'cv_integrity']);
    expect(await runOf(user, second.id)).toMatchObject({ status: 'completed' });
    expect(control().stats().totalPosts).toBe(0);
  });
});

/** The same context, with the sample employer's `submit` replaced (everything else is the real adapter). */
function withSubmit(
  submit: (request: SubmitRequest) => Promise<SubmitResult>,
  base: AppContext = ctx,
): AppContext {
  const real = base.providers.get('sample_employer');
  if (real === null) throw new Error('no sample employer adapter');
  const adapter: ProviderAdapter = Object.assign(Object.create(real) as ProviderAdapter, {
    submit: (_providerCtx: unknown, request: SubmitRequest) => submit(request),
  });
  return {
    ...base,
    providers: {
      get: (id) => (id === 'sample_employer' ? adapter : base.providers.get(id)),
      list: () => base.providers.list().map((entry) => (entry.id === 'sample_employer' ? adapter : entry)),
    },
  };
}

function runDueIn(context: AppContext): Promise<number> {
  return runJobsUntilIdle(context, { kinds: PIPELINE, handlers });
}

describe('provider answers that need the operator, not the candidate', () => {
  it('sends the form revision the employer serves now, read just before sending', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const [draft] = await ctx.db
      .select()
      .from(applicationDrafts)
      .where(eq(applicationDrafts.applicationId, a));
    const seen: SubmitRequest[] = [];
    const real = ctx.providers.get('sample_employer');
    const context = withSubmit(async (request) => {
      seen.push(request);
      if (real?.submit === undefined) throw new Error('no submit');
      return real.submit(
        { clock: ctx.clock, logger: ctx.logger, environment: ctx.providerEnvironment },
        request,
      );
    });
    await started(user, [a]);
    await runDueIn(context);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.formRevision).toBe(draft?.formRevision);
    expect(seen[0]?.candidate.phone).toBe(PHONE);
    expect((await statusOf(user, a))[0]).toBe('submitted');
  });

  it('a missing tenant key goes to review as a configuration problem, with nothing sent', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    await started(user, [a]);
    // The deployment lost its sample-employer key: the adapter refuses to call the employer at all.
    const unconfigured: AppContext = {
      ...ctx,
      providerEnvironment: { ...ctx.providerEnvironment, sampleEmployerApiKey: null },
    };
    t.logger.clear();
    await runDueIn(unconfigured);
    expect(await statusOf(user, a)).toEqual(['needs_review', 'provider_not_configured']);
    expect(await attemptsOf(a)).toEqual([]);
    expect(control().stats().totalPosts).toBe(0);
    expect(
      t.logger.entries.some((entry) => entry.message === 'provider credentials are not configured'),
    ).toBe(true);
  });

  it('a submit refused for a missing key at send time goes to review as a configuration problem', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    await started(user, [a]);
    await runDueIn(
      withSubmit(async () => ({
        outcome: 'rejected',
        code: 'unauthorized',
        retryable: false,
        detail: 'api_key_not_configured',
      })),
    );
    expect(await statusOf(user, a)).toEqual(['needs_review', 'provider_not_configured']);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['rejected']);
  });

  it('a rejection the employer marks as not retryable is final after one attempt', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);
    let calls = 0;
    await runDueIn(
      withSubmit(async () => {
        calls += 1;
        return { outcome: 'rejected', code: 'other', retryable: false, detail: 'http_413' };
      }),
    );
    t.clock.advance(HOUR);
    await runDueIn(withSubmit(async () => ({ outcome: 'not_sent', detail: 'unexpected second call' })));
    expect(calls).toBe(1);
    expect(await statusOf(user, a)).toEqual(['failed_final', 'provider_rejected']);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['rejected']);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', counts: { failed: 1 } });
    // The units taken for the attempt went back.
    expect(await sentToday(user)).toBe(0);
  });

  it('an adapter disabled by the deployment is a final failure, never an unknown outcome', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    await started(user, [a]);
    let calls = 0;
    const disabled = withSubmit(async () => {
      calls += 1;
      throw new AppError('feature_disabled');
    });
    await runDueIn(disabled);
    t.clock.advance(HOUR);
    await runDueIn(disabled);
    expect(calls).toBe(1);
    expect(await statusOf(user, a)).toEqual(['failed_final', 'destination_not_allowed']);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['rejected']);
    expect(await pipelineJobs()).toEqual([]);
  });
});

describe('isolation', () => {
  it('a second user cannot see or control the run', async () => {
    const owner = await newCandidate();
    const other = await newCandidate();
    const a = await prepared(owner, 'se-1002');
    const theirs = await prepared(other, 'se-1002');
    const run = await started(owner, [a]);

    for (const path of ['', '/events']) {
      const response = await get(other, `/v1/auto-runs/${run.id}${path}`);
      expect(response.statusCode, path).toBe(404);
      expect(errorOf(response).code).toBe('not_found');
    }
    for (const action of ['pause', 'resume', 'stop']) {
      const response = await post(other, `/v1/auto-runs/${run.id}/${action}`);
      expect(response.statusCode, action).toBe(404);
    }
    expect((await get(other, routes.autoRunCurrent.path)).json<{ run: AutoRun | null }>().run).toBeNull();
    // Somebody else's application cannot be previewed or put into a run, alone or among one's own.
    expect((await post(other, routes.autoRunPreview.path, { applicationIds: [a] })).statusCode).toBe(404);
    expect((await startRun(other, [a])).statusCode).toBe(404);
    expect((await startRun(other, [theirs, a])).statusCode).toBe(404);
    // Nor with somebody else's CV.
    expect((await startRun(other, [theirs], { cvAssetId: owner.cvId })).statusCode).toBe(409);
    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, other.userId))).toEqual([]);
    expect(await statusOf(other, theirs)).toEqual(['draft_ready', null]);

    // Nothing of the owner's changed.
    expect(await runOf(owner, run.id)).toMatchObject({ status: 'active', counts: { pending: 1 } });
    expect(await statusOf(owner, a)).toEqual(['queued', null]);

    // Each candidate's application to the same posting is its own: both are sent, once each.
    const second = await started(other, [theirs]);
    await drain();
    expect((await statusOf(owner, a))[0]).toBe('submitted');
    expect((await statusOf(other, theirs))[0]).toBe('submitted');
    expect(acceptedFor(owner, 'se-1002')).toBe(1);
    expect(acceptedFor(other, 'se-1002')).toBe(1);
    expect(providerKey(owner, 'se-1002')).not.toBe(providerKey(other, 'se-1002'));
    expect(control().stats()).toMatchObject({ totalPosts: 2, acceptedTotal: 2 });
    expect(await runOf(other, second.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect((await get(other, `/v1/auto-runs/${run.id}`)).statusCode).toBe(404);
    expect((await get(owner, `/v1/auto-runs/${second.id}`)).statusCode).toBe(404);
    const rows = await ctx.db
      .select({ userId: applications.userId, runId: applications.runId })
      .from(applications)
      .where(inArray(applications.id, [a, theirs]));
    expect(rows.find((row) => row.userId === owner.userId)?.runId).toBe(run.id);
    expect(rows.find((row) => row.userId === other.userId)?.runId).toBe(second.id);
  });
});
