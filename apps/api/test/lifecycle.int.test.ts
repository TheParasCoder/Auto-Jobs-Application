// The full lifecycle after the search: outcomes and follow-ups, the Home summary and its journey,
// background preparation, the guided queue and the Auto apply switch (owner feedback 2).
//
// Real sample employer fixture, real adapters, PGlite, fake clock. Every test uses its own
// candidate; the sample employer and the queue are reset between tests.
import { AccountExportSchema, routes } from '@jaa/contracts';
import type {
  Application,
  ApplicationDetail,
  ApplicationEventPage,
  AutoApplyState,
  GuidedQueue,
  HomeSummary,
  JobDetail,
  JobKind,
  PrepareBatchResult,
  SearchRun,
} from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import {
  applicationIdempotencyKey,
  AUTO_RUN_CONSENT,
  getGuidedQueue,
  loadApprovedProfile,
  prepareApplicationsBatch,
  refreshSourceBoard,
  saveVerifiedAnswer,
  switchAutoApply,
} from '@jaa/core';
import { createTestContext, createUser, runJobsUntilIdle, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import {
  applicationAttempts,
  applications,
  autoRunItems,
  autoRuns,
  consentReceipts,
  cvAssets,
  jobs,
  profileRevisions,
  providerReceipts,
  userDailyCounters,
  verifiedAnswers,
} from '@jaa/db';
import { sha256Hex } from '@jaa/platform';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { jobOfPosting, onboardCandidate, withAllProviders } from './discovery-support';
import { bearer, BUILD_SHA, errorOf, withConfig } from './support';

const TENANT = 'acme-demo';
const PHONE = '+91 98765 43210';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WORK: readonly JobKind[] = [
  'search.execute',
  'application.prepare',
  'application.submit',
  'application.reconcile',
];
/** Sample employer postings the standard candidate can be sent to automatically. */
const SENDABLE = ['se-1002', 'se-1007', 'se-1008', 'se-1009', 'se-1010'];

interface Candidate extends SignedIn {
  cvId: string;
}

let t: TestContext;
let ctx: AppContext;
let app: FastifyInstance;
let boardId: string;
let keyCounter = 0;
const jobIds = new Map<string, string>();

function control() {
  return t.servers.sampleEmployer.control;
}

function idempotencyKey(): string {
  keyCounter += 1;
  return `lifecycle-key-${String(keyCounter).padStart(6, '0')}`;
}

function get(user: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(user.accessToken) });
}

function send(
  user: SignedIn,
  method: 'POST' | 'PUT',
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

async function ok<T>(response: Promise<LightMyRequestResponse>, status = 200): Promise<T> {
  const answered = await response;
  expect(answered.statusCode, answered.body).toBe(status);
  return answered.json<T>();
}

function jobId(sourceJobId: string): string {
  const id = jobIds.get(sourceJobId);
  if (id === undefined) throw new Error(`posting ${sourceJobId} was not ingested`);
  return id;
}

function acceptedFor(user: SignedIn, sourceJobId: string): number {
  const key = applicationIdempotencyKey(
    { userId: user.userId, canonicalJobId: jobId(sourceJobId) },
    { provider: 'sample_employer', tenant: TENANT, sourceJobId },
  );
  return control().stats().acceptedByKey[key] ?? 0;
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

function consentFor(user: Candidate, overrides: Record<string, unknown> = {}) {
  return {
    cvAssetId: user.cvId,
    perRunCap: 10,
    perDayCap: 20,
    expiresAt: new Date(ctx.clock.now().getTime() + 6 * HOUR).toISOString(),
    consent: { textVersion: AUTO_RUN_CONSENT.textVersion, acknowledged: true as const },
    ...overrides,
  };
}

function switchTo(user: SignedIn, body: unknown): Promise<LightMyRequestResponse> {
  return send(user, 'PUT', routes.autoApplySwitch.path, body);
}

async function switchedOn(user: Candidate, overrides: Record<string, unknown> = {}): Promise<AutoApplyState> {
  return ok<AutoApplyState>(switchTo(user, { enabled: true, consent: consentFor(user, overrides) }));
}

/** Runs the given kinds until nothing is left, moving the clock to each scheduled job (within the budget). */
async function drain(
  kinds: readonly JobKind[] = WORK,
  budgetMs = 3 * HOUR,
  on: AppContext = ctx,
): Promise<void> {
  let left = budgetMs;
  for (let round = 0; round < 300; round += 1) {
    await runJobsUntilIdle(on, { kinds });
    const [next] = await ctx.db
      .select()
      .from(jobs)
      .where(and(inArray(jobs.kind, [...kinds]), eq(jobs.status, 'queued')))
      .orderBy(asc(jobs.runAt));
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

async function createApplication(user: SignedIn, sourceJobId: string): Promise<Application> {
  return ok<Application>(
    send(user, 'POST', routes.applicationCreate.path, { jobId: jobId(sourceJobId) }, idempotencyKey()),
  );
}

async function manuallyApplied(user: SignedIn, sourceJobId: string): Promise<Application> {
  const created = await createApplication(user, sourceJobId);
  await ok<ApplicationDetail>(send(user, 'POST', `/v1/applications/${created.id}/draft`, {}));
  return ok<Application>(
    send(user, 'POST', `/v1/applications/${created.id}/manual-report`, undefined, idempotencyKey()),
  );
}

function setOutcome(user: SignedIn, applicationId: string, body: unknown): Promise<LightMyRequestResponse> {
  return send(user, 'PUT', `/v1/applications/${applicationId}/outcome`, body);
}

async function eventTypes(user: SignedIn, applicationId: string): Promise<string[]> {
  const page = await ok<ApplicationEventPage>(
    get(user, `/v1/applications/${applicationId}/events?limit=100`),
  );
  return page.items.map((event) => event.type);
}

async function home(user: SignedIn): Promise<HomeSummary> {
  return ok<HomeSummary>(get(user, routes.homeSummary.path));
}

async function applicationsOf(user: SignedIn) {
  return ctx.db
    .select()
    .from(applications)
    .where(eq(applications.userId, user.userId))
    .orderBy(asc(applications.createdAt));
}

async function receiptsOf(user: SignedIn) {
  return ctx.db.select().from(providerReceipts).where(eq(providerReceipts.userId, user.userId));
}

async function runsOf(user: SignedIn) {
  return ctx.db
    .select()
    .from(autoRuns)
    .where(eq(autoRuns.userId, user.userId))
    .orderBy(asc(autoRuns.createdAt));
}

async function statusBySource(user: SignedIn, sourceJobId: string): Promise<string | undefined> {
  const [row] = await ctx.db
    .select({ status: applications.status })
    .from(applications)
    .where(and(eq(applications.userId, user.userId), eq(applications.canonicalJobId, jobId(sourceJobId))));
  return row?.status;
}

async function startSearch(user: SignedIn, body: Record<string, unknown> = {}): Promise<SearchRun> {
  return ok<SearchRun>(send(user, 'POST', routes.searchStart.path, body, idempotencyKey()), 202);
}

beforeAll(async () => {
  t = await createTestContext();
  const long = 90 * 24 * 3600;
  ctx = withConfig(withAllProviders(t), {
    features: { submissionsEnabled: true },
    rateLimits: { general: { max: 100_000, windowSeconds: 60 } },
    // Tests move the clock by days: the session must outlive that.
    auth: { accessTokenTtlSeconds: long, refreshTokenTtlSeconds: long, sessionTtlSeconds: long },
  });
  app = buildApp(ctx, { build: BUILD_SHA });
  const board = t.seeded.boards[`sample_employer/${TENANT}`];
  if (board === undefined) throw new Error('the sample employer board is not seeded');
  boardId = board;
  expect((await refreshSourceBoard(ctx, boardId)).status).toBe('ok');
  for (const id of ['1001', '1002', '1006', '1007', '1008', '1009', '1010']) {
    const found = await jobOfPosting(ctx, { provider: 'sample_employer', tenant: TENANT, id: `se-${id}` });
    if (found === null) throw new Error(`se-${id} was not ingested`);
    jobIds.set(`se-${id}`, found.job.id);
  }
});

beforeEach(async () => {
  // Earlier tests moved the clock: the postings must have been seen recently again.
  expect((await refreshSourceBoard(ctx, boardId)).status).toBe('ok');
});

afterEach(async () => {
  control().reset();
  await ctx.db.delete(jobs).where(inArray(jobs.kind, [...WORK]));
});

afterAll(async () => {
  await app.close();
  await t.close();
});

// ---------------------------------------------------------------------------------------------
describe('outcomes', () => {
  it('can be recorded only once the application was sent or applied, and never change its status', async () => {
    const user = await newCandidate();
    const created = await createApplication(user, 'se-1002');
    await ok<ApplicationDetail>(send(user, 'POST', `/v1/applications/${created.id}/draft`, {}));
    const early = await setOutcome(user, created.id, { outcome: 'interview' });
    expect(early.statusCode).toBe(409);
    expect(errorOf(early)).toMatchObject({ code: 'invalid_transition', details: { reason: 'not_sent' } });

    const applied = await ok<Application>(
      send(user, 'POST', `/v1/applications/${created.id}/manual-report`, undefined, idempotencyKey()),
    );
    const recorded = await ok<Application>(
      setOutcome(user, created.id, { outcome: 'interview', note: '  Call on Monday\r\nwith HR ' }),
    );
    expect(recorded).toMatchObject({
      status: 'submitted_manual',
      outcome: 'interview',
      outcomeAt: ctx.clock.now().toISOString(),
      outcomeNote: 'Call on Monday\nwith HR',
      manualReportedAt: applied.manualReportedAt,
      version: applied.version + 1,
    });

    // The same answer again (with or without the note) changes nothing and writes nothing.
    t.clock.advance(HOUR);
    expect(await ok<Application>(setOutcome(user, created.id, { outcome: 'interview' }))).toEqual(recorded);
    expect(
      await ok<Application>(
        setOutcome(user, created.id, { outcome: 'interview', note: 'Call on Monday\nwith HR' }),
      ),
    ).toEqual(recorded);
    // A new outcome is dated now and drops the note of the old one.
    const offer = await ok<Application>(setOutcome(user, created.id, { outcome: 'offer' }));
    expect(offer).toMatchObject({
      outcome: 'offer',
      outcomeAt: ctx.clock.now().toISOString(),
      outcomeNote: null,
    });
    const cleared = await ok<Application>(setOutcome(user, created.id, { outcome: null, note: 'ignored' }));
    expect(cleared).toMatchObject({
      status: 'submitted_manual',
      outcome: null,
      outcomeAt: null,
      outcomeNote: null,
    });

    expect((await setOutcome(user, created.id, { outcome: 'offer', note: 'x'.repeat(501) })).statusCode).toBe(
      400,
    );
    expect((await setOutcome(user, created.id, { outcome: 'offer', note: 'bad\u0007note' })).statusCode).toBe(
      400,
    );
    expect((await setOutcome(user, created.id, { outcome: 'hired' })).statusCode).toBe(400);

    // One event per real change; the note itself is never written to an event.
    const page = await ok<ApplicationEventPage>(get(user, `/v1/applications/${created.id}/events?limit=100`));
    const outcomeEvents = page.items.filter((event) => event.type === 'outcome_recorded');
    expect(outcomeEvents.map((event) => event.detail)).toEqual([
      { outcome: 'interview', previous: null, hasNote: true },
      { outcome: 'offer', previous: 'interview', hasNote: false },
      { outcome: null, previous: 'offer', hasNote: false },
    ]);
    expect(JSON.stringify(page)).not.toContain('Monday');
    expect(outcomeEvents.every((event) => event.fromStatus === null && event.toStatus === null)).toBe(true);
    expect(t.logger.rawText()).not.toContain('Monday');
  });

  it('belongs to its owner: another candidate can neither set nor see it', async () => {
    const owner = await newCandidate();
    const other = await newCandidate();
    const applied = await manuallyApplied(owner, 'se-1007');
    await ok<Application>(
      setOutcome(owner, applied.id, { outcome: 'heard_back', note: 'Recruiter emailed' }),
    );

    const foreign = await setOutcome(other, applied.id, { outcome: 'rejected' });
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign).code).toBe('not_found');
    const [row] = await ctx.db.select().from(applications).where(eq(applications.id, applied.id));
    expect(row).toMatchObject({ outcome: 'heard_back', outcomeNote: 'Recruiter emailed' });

    const otherHome = await home(other);
    expect(otherHome.outcomes.heard_back).toBe(0);
    expect(otherHome.counters.applications.manuallyReported).toBe(0);
    expect((await home(owner)).outcomes.heard_back).toBe(1);
  });

  it('is part of the account export, with its event and the Auto apply switch', async () => {
    const user = await newCandidate();
    const applied = await manuallyApplied(user, 'se-1008');
    await ok<Application>(setOutcome(user, applied.id, { outcome: 'interview', note: 'Panel on Friday' }));
    await switchedOn(user);

    const response = await get(user, routes.accountExport.path);
    expect(response.statusCode, response.body).toBe(200);
    const document = AccountExportSchema.parse(JSON.parse(response.body));
    expect(document.applications.find((item) => item.id === applied.id)).toMatchObject({
      outcome: 'interview',
      outcomeNote: 'Panel on Friday',
      outcomeAt: ctx.clock.now().toISOString(),
    });
    expect(
      document.events.filter((event) => event.applicationId === applied.id).map((event) => event.type),
    ).toContain('outcome_recorded');
    expect(document.autoApply).toMatchObject({ enabled: true });
    const standing = document.consents.find((consent) => consent.id === document.autoApply?.consentReceiptId);
    expect(standing).toMatchObject({
      kind: 'auto_apply',
      scope: { kind: 'auto_apply', cvAssetId: user.cvId },
    });
  });

  it('asks for a follow-up 14 days after sending, by the server clock, until an outcome is recorded', async () => {
    const user = await newCandidate();
    const applied = await manuallyApplied(user, 'se-1009');
    const sentAt = applied.manualReportedAt;
    expect((await home(user)).followUps).toEqual({ items: [], total: 0 });
    expect((await home(user)).journeyStep).toBe('track');

    t.clock.advance(14 * DAY - 1_000);
    expect((await home(user)).followUps.total).toBe(0);
    t.clock.advance(1_000);
    const due = await home(user);
    expect(due.followUps.total).toBe(1);
    expect(due.followUps.items[0]).toMatchObject({
      applicationId: applied.id,
      status: 'submitted_manual',
      sentAt,
      daysSince: 14,
      job: { id: jobId('se-1009') },
    });
    expect(due.journeyStep).toBe('outcome');
    expect(due.nextAction).toEqual({
      kind: 'record_outcome',
      count: 1,
      applicationId: applied.id,
      searchRunId: null,
    });

    await ok<Application>(setOutcome(user, applied.id, { outcome: 'no_reply' }));
    const after = await home(user);
    expect(after.followUps).toEqual({ items: [], total: 0 });
    expect(after.outcomes).toEqual({
      heard_back: 0,
      interview: 0,
      offer: 0,
      rejected: 0,
      no_reply: 1,
      withdrew: 0,
    });
    expect(after.nextAction.kind).not.toBe('record_outcome');
    expect(await eventTypes(user, applied.id)).toContain('outcome_recorded');
  });
});

// ---------------------------------------------------------------------------------------------
describe('the journey on Home', () => {
  it('walks a new candidate from the CV to the matches, and a search works with the profile defaults', async () => {
    const fresh = await createUser(ctx);
    const freshSession = await signInAs(ctx, fresh.subject);
    const start = await home(freshSession);
    expect(start.journeyStep).toBe('upload_cv');
    expect(start.nextAction).toEqual({ kind: 'upload_cv', count: 0, applicationId: null, searchRunId: null });
    expect(start.autoApply).toMatchObject({ enabled: false, consent: null, run: null });

    const user = await newCandidate();
    expect((await home(user)).nextAction.kind).toBe('start_search');
    expect((await home(user)).journeyStep).toBe('find_jobs');

    // Nothing named: the saved wishes and the profile decide. A reset form sending `titles: []`
    // means the same thing, so it is the same search.
    const search = await startSearch(user, {});
    expect(search.params).toMatchObject({
      titles: ['IT Support Engineer', 'Network Engineer'],
      locations: [{ city: 'Dubai', country: 'AE' }],
      routeFilter: 'all',
    });
    expect((await startSearch(user, { titles: [] })).id).toBe(search.id);
    const waiting = await home(user);
    expect(waiting.nextAction).toMatchObject({ kind: 'wait_for_search', searchRunId: search.id });

    await drain(['search.execute']);
    const done = await home(user);
    expect(done.journeyStep).toBe('find_jobs');
    expect(done.nextAction.kind).toBe('review_matches');
    expect(done.nextAction.searchRunId).toBe(search.id);
    expect(done.nextAction.count).toBeGreaterThan(5);
    expect(done.counters.search?.uniqueMatches).toBeGreaterThan(5);
    // The switch was off: nothing was prepared or sent on the candidate's behalf.
    expect(await applicationsOf(user)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('the Auto apply switch', () => {
  it('turns on only with the consent a run start needs, and keeps it for turning on again', async () => {
    const user = await newCandidate();
    const other = await newCandidate();

    const bare = await switchTo(user, { enabled: true });
    expect(bare.statusCode).toBe(409);
    expect(errorOf(bare)).toMatchObject({ code: 'consent_required', details: { reason: 'consent_missing' } });
    const notAcknowledged = await switchTo(user, {
      enabled: true,
      consent: consentFor(user, {
        consent: { textVersion: AUTO_RUN_CONSENT.textVersion, acknowledged: false },
      }),
    });
    expect(notAcknowledged.statusCode).toBe(400);
    const oldText = await switchTo(user, {
      enabled: true,
      consent: consentFor(user, { consent: { textVersion: 'auto-run-older-text', acknowledged: true } }),
    });
    expect(errorOf(oldText).code).toBe('consent_required');
    const othersCv = await switchTo(user, {
      enabled: true,
      consent: consentFor(user, { cvAssetId: other.cvId }),
    });
    expect(errorOf(othersCv).code).toBe('cv_not_ready');
    const past = await switchTo(user, {
      enabled: true,
      consent: consentFor(user, { expiresAt: new Date(ctx.clock.now().getTime() - 1_000).toISOString() }),
    });
    expect(past.statusCode).toBe(400);
    expect((await ok<AutoApplyState>(get(user, routes.autoApplyGet.path))).enabled).toBe(false);

    const on = await switchedOn(user, {
      perRunCap: 50,
      expiresAt: new Date(ctx.clock.now().getTime() + 30 * DAY).toISOString(),
    });
    expect(on).toMatchObject({
      enabled: true,
      enabledAt: ctx.clock.now().toISOString(),
      // Shortened to the longest consent a run may have (7 days); caps clamped to the configured ceiling.
      consent: {
        valid: true,
        reason: null,
        cvAssetId: user.cvId,
        expiresAt: new Date(ctx.clock.now().getTime() + 7 * DAY).toISOString(),
        perDayCap: 20,
      },
      run: null,
      submissionsEnabled: true,
    });
    expect(on.consent?.perRunCap).toBeLessThanOrEqual(ctx.config.limits.autoApplyMaxPerRun);
    const [standing] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.id, on.consentReceiptId ?? ''));
    expect(standing).toMatchObject({
      userId: user.userId,
      kind: 'auto_apply',
      textVersion: AUTO_RUN_CONSENT.textVersion,
    });

    // Off keeps the consent; on again within its validity needs no second consent.
    const off = await ok<AutoApplyState>(switchTo(user, { enabled: false }));
    expect(off).toMatchObject({
      enabled: false,
      consentReceiptId: on.consentReceiptId,
      consent: { valid: true },
    });
    t.clock.advance(HOUR);
    const again = await ok<AutoApplyState>(switchTo(user, { enabled: true }));
    expect(again).toMatchObject({
      enabled: true,
      consentReceiptId: on.consentReceiptId,
      enabledAt: ctx.clock.now().toISOString(),
    });
    expect(await ok<AutoApplyState>(switchTo(user, { enabled: true }))).toEqual(again);

    // A renewed consent replaces (and withdraws) the old one.
    const renewed = await switchedOn(user);
    expect(renewed.consentReceiptId).not.toBe(on.consentReceiptId);
    const [old] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.id, on.consentReceiptId ?? ''));
    expect(old?.revokedAt).not.toBeNull();

    // Once it expired, the switch stays on but acts on nothing, and Home asks to renew it.
    t.clock.advance(7 * HOUR);
    const expired = await ok<AutoApplyState>(get(user, routes.autoApplyGet.path));
    expect(expired).toMatchObject({ enabled: true, consent: { valid: false, reason: 'consent_expired' } });
    expect((await home(user)).nextAction.kind).toBe('renew_auto_apply');
    const offAndOn = await switchTo(user, { enabled: true });
    expect(errorOf(offAndOn)).toMatchObject({
      code: 'consent_required',
      details: { reason: 'consent_expired' },
    });

    // Another candidate's switch is untouched by all of this.
    expect((await ok<AutoApplyState>(get(other, routes.autoApplyGet.path))).enabled).toBe(false);
  });

  it('with the switch on, a search prepares drafts and sends what may be sent, exactly once each', async () => {
    const user = await newCandidate();
    const state = await switchedOn(user);
    await startSearch(user);
    await drain();

    const rows = await applicationsOf(user);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThanOrEqual(25);
    // Every sample employer posting that may be sent was sent once, with one receipt.
    for (const source of SENDABLE) {
      expect(await statusBySource(user, source), source).toBe('submitted');
      expect(acceptedFor(user, source), source).toBe(1);
    }
    const receipts = await receiptsOf(user);
    expect(receipts).toHaveLength(SENDABLE.length);
    expect(new Set(receipts.map((receipt) => receipt.applicationId)).size).toBe(SENDABLE.length);
    expect(control().stats().totalPosts).toBe(SENDABLE.length);
    // The posting with sensitive questions waits for the candidate and was never sent.
    expect(await statusBySource(user, 'se-1001')).toBe('needs_review');

    // Each run was started under the standing consent with its own receipt for exactly its items,
    // and only ever names the sample employer.
    for (const run of await runsOf(user)) {
      const [receipt] = await ctx.db
        .select()
        .from(consentReceipts)
        .where(eq(consentReceipts.id, run.consentReceiptId));
      if (receipt?.scope.kind !== 'auto_run') throw new Error('run without an auto_run receipt');
      expect(receipt.scope.standingConsentId).toBe(state.consentReceiptId);
      expect(receipt.scope.targets.every((target) => target.provider === 'sample_employer')).toBe(true);
      const items = await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.runId, run.id));
      expect(
        items.every(
          (item) =>
            receipt.scope.kind === 'auto_run' && receipt.scope.applicationIds.includes(item.applicationId),
        ),
      ).toBe(true);
    }

    // What may not be sent automatically is ready for guided mode, with where the click leads.
    const guided = await ok<GuidedQueue>(get(user, routes.guidedQueue.path));
    const drafts = rows.filter((row) => row.status === 'draft_ready').map((row) => row.id);
    expect(guided.total).toBe(drafts.length);
    expect(guided.items.map((item) => item.application.id).sort()).toEqual([...drafts].sort());
    expect(guided.items.length).toBeGreaterThan(0);
    for (const item of guided.items) {
      expect(item.application.status).toBe('draft_ready');
      expect(item.autoEligible).toBe(false);
      expect(item.handoff?.hostname).toBeTruthy();
    }
    const scores = guided.items.map((item) => item.score ?? -1);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    const summary = await home(user);
    expect(summary.nextAction.kind).toBe('answer_questions');
    expect(summary.counters.applications.confirmedSubmitted).toBe(SENDABLE.length);

    // Asking again prepares nothing new and sends nothing more.
    const batch = await ok<PrepareBatchResult>(
      send(user, 'POST', routes.applicationsPrepareBatch.path, { jobIds: SENDABLE.map(jobId) }),
      202,
    );
    expect(batch.queued).toBe(0);
    expect(batch.items.every((item) => item.status === 'submitted' && !item.preparing)).toBe(true);
    await drain();
    expect(control().stats().totalPosts).toBe(SENDABLE.length);
    expect(await receiptsOf(user)).toHaveLength(SENDABLE.length);
  });

  it('respects the caps of the consent', async () => {
    const user = await newCandidate();
    await switchedOn(user, { perRunCap: 1, perDayCap: 2 });
    const batch = await ok<PrepareBatchResult>(
      send(user, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: ['se-1002', 'se-1007', 'se-1008', 'se-1009'].map(jobId),
      }),
      202,
    );
    expect(batch.queued).toBe(4);
    await drain();

    expect(control().stats().totalPosts).toBe(2);
    expect(await receiptsOf(user)).toHaveLength(2);
    const runs = await runsOf(user);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((run) => run.perRunCap === 1 && run.sentCount <= 1 && run.perDayCap === 2)).toBe(true);
    const [counter] = await ctx.db
      .select()
      .from(userDailyCounters)
      .where(eq(userDailyCounters.userId, user.userId));
    expect(counter?.sentCount).toBe(2);
    // The rest is ready and waits for the candidate (or tomorrow's run).
    const statuses = await Promise.all(
      ['se-1002', 'se-1007', 'se-1008', 'se-1009'].map((id) => statusBySource(user, id)),
    );
    expect(statuses.filter((status) => status === 'submitted')).toHaveLength(2);
    expect(statuses.filter((status) => status === 'draft_ready')).toHaveLength(2);
    const guided = await ok<GuidedQueue>(get(user, routes.guidedQueue.path));
    expect(guided.total).toBe(2);
  });

  it('turning it off pauses the open run; turning it on again resumes it', async () => {
    const user = await newCandidate();
    await switchedOn(user);
    await ok<PrepareBatchResult>(
      send(user, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: [jobId('se-1002'), jobId('se-1007')],
      }),
      202,
    );
    // Only the preparations: both drafts land in ONE run (the second widens its consent receipt).
    await drain(['application.prepare']);
    const [run, ...more] = await runsOf(user);
    if (run === undefined) throw new Error('no run');
    expect(more).toEqual([]);
    expect(run.status).toBe('active');
    const items = await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.runId, run.id));
    expect(items.map((item) => item.state)).toEqual(['pending', 'pending']);
    const [receipt] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.id, run.consentReceiptId));
    expect(receipt?.scope.kind === 'auto_run' ? receipt.scope.applicationIds.length : 0).toBe(2);

    const off = await ok<AutoApplyState>(switchTo(user, { enabled: false }));
    expect(off.run).toMatchObject({ id: run.id, status: 'paused', startedBySwitch: true });
    await drain(['application.submit', 'application.reconcile']);
    expect(control().stats().totalPosts).toBe(0);
    expect(await statusBySource(user, 'se-1002')).toBe('queued');

    const on = await ok<AutoApplyState>(switchTo(user, { enabled: true }));
    expect(on.run).toMatchObject({ id: run.id, status: 'active' });
    await drain();
    expect(await statusBySource(user, 'se-1002')).toBe('submitted');
    expect(await statusBySource(user, 'se-1007')).toBe('submitted');
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(acceptedFor(user, 'se-1007')).toBe(1);
  });

  it('one answer saved for later settles the other waiting drafts, and the switch sends what is ready', async () => {
    const user = await newCandidate();
    // No expected salary yet: every sample employer form asks for it.
    await ctx.db
      .delete(verifiedAnswers)
      .where(and(eq(verifiedAnswers.userId, user.userId), eq(verifiedAnswers.key, 'compensation.expected')));
    await switchedOn(user);
    await ok<PrepareBatchResult>(
      send(user, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: [jobId('se-1002'), jobId('se-1007')],
      }),
      202,
    );
    await drain();
    expect(await statusBySource(user, 'se-1002')).toBe('needs_review');
    expect(await statusBySource(user, 'se-1007')).toBe('needs_review');
    expect(control().stats().totalPosts).toBe(0);

    // The candidate answers once, for this job only: nothing else changes and nothing is queued for the others.
    const [first] = (await applicationsOf(user)).filter((row) => row.canonicalJobId === jobId('se-1002'));
    if (first === undefined) throw new Error('no application for se-1002');
    const answerUrl = `/v1/applications/${first.id}/draft/answers/expected_salary`;
    const once = await ok<ApplicationDetail>(send(user, 'PUT', answerUrl, { value: 10_000 }));
    expect(once.status).toBe('draft_ready');
    const queued = await ctx.db.select().from(jobs).where(eq(jobs.kind, 'application.prepare'));
    expect(queued.filter((job) => job.status === 'queued').map((job) => job.payload)).toEqual([
      { applicationId: first.id },
    ]);
    await drain();
    // The ready draft went to the switch's run and was sent; the other one still waits.
    expect(await statusBySource(user, 'se-1002')).toBe('submitted');
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(await statusBySource(user, 'se-1007')).toBe('needs_review');

    // Saved for later on the waiting one: it is used there at once, and the draft is sent.
    const [second] = (await applicationsOf(user)).filter((row) => row.canonicalJobId === jobId('se-1007'));
    if (second === undefined) throw new Error('no application for se-1007');
    const another = await newCandidate();
    await ctx.db
      .delete(verifiedAnswers)
      .where(
        and(eq(verifiedAnswers.userId, another.userId), eq(verifiedAnswers.key, 'compensation.expected')),
      );
    await ok<PrepareBatchResult>(
      send(another, 'POST', routes.applicationsPrepareBatch.path, { jobIds: [jobId('se-1008')] }),
      202,
    );
    await drain();
    expect(await statusBySource(another, 'se-1008')).toBe('needs_review');
    await ok<ApplicationDetail>(
      send(user, 'PUT', `/v1/applications/${second.id}/draft/answers/expected_salary`, {
        value: 10_000,
        saveForReuse: { reusePermission: 'always' },
      }),
    );
    await drain();
    expect(await statusBySource(user, 'se-1007')).toBe('submitted');
    expect(acceptedFor(user, 'se-1007')).toBe(1);
    expect(control().stats().totalPosts).toBe(2);
    // Another candidate's waiting draft is never touched.
    expect(await statusBySource(another, 'se-1008')).toBe('needs_review');
  });

  it('an answer saved for later prepares the other waiting drafts again, also with the switch off', async () => {
    const user = await newCandidate();
    await ctx.db
      .delete(verifiedAnswers)
      .where(and(eq(verifiedAnswers.userId, user.userId), eq(verifiedAnswers.key, 'compensation.expected')));
    await ok<PrepareBatchResult>(
      send(user, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: ['se-1002', 'se-1007', 'se-1008'].map(jobId),
      }),
      202,
    );
    await drain();
    const rows = await applicationsOf(user);
    expect(rows.map((row) => row.status)).toEqual(['needs_review', 'needs_review', 'needs_review']);
    const [first] = rows;
    if (first === undefined) throw new Error('no application');
    await ok<ApplicationDetail>(
      send(user, 'PUT', `/v1/applications/${first.id}/draft/answers/expected_salary`, {
        value: 10_000,
        saveForReuse: { reusePermission: 'always' },
      }),
    );
    await drain();
    expect((await applicationsOf(user)).map((row) => row.status)).toEqual([
      'draft_ready',
      'draft_ready',
      'draft_ready',
    ]);
    // Switch off: nothing is sent, everything waits in guided mode.
    expect(control().stats().totalPosts).toBe(0);
    expect((await ok<GuidedQueue>(get(user, routes.guidedQueue.path))).total).toBe(3);
  });

  it('prepares a batch for its owner only, once per job, and only after onboarding', async () => {
    const owner = await newCandidate();
    const other = await newCandidate();
    const fresh = await signInAs(ctx, (await createUser(ctx)).subject);
    const refused = await send(fresh, 'POST', routes.applicationsPrepareBatch.path, {
      jobIds: [jobId('se-1002')],
    });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('onboarding_incomplete');
    const tooMany = await send(owner, 'POST', routes.applicationsPrepareBatch.path, {
      jobIds: Array.from({ length: 51 }, () => jobId('se-1002')),
    });
    expect(tooMany.statusCode).toBe(400);

    const privateJob = await ok<JobDetail>(
      send(
        owner,
        'POST',
        routes.jobImportManual.path,
        {
          url: 'https://careers.initech.example/jobs/lifecycle-1',
          title: 'Network Engineer',
          company: 'Initech',
        },
        idempotencyKey(),
      ),
      201,
    );
    const first = await ok<PrepareBatchResult>(
      send(owner, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: [jobId('se-1002'), privateJob.id, jobId('se-1002')],
      }),
      202,
    );
    expect(first.queued).toBe(2);
    expect(first.items.map((item) => [item.status, item.preparing, item.error])).toEqual([
      ['shortlisted', true, null],
      ['shortlisted', true, null],
    ]);
    const second = await ok<PrepareBatchResult>(
      send(owner, 'POST', routes.applicationsPrepareBatch.path, {
        jobIds: [jobId('se-1002'), privateJob.id],
      }),
      202,
    );
    expect(second.queued).toBe(0);
    expect(second.items.map((item) => item.applicationId)).toEqual(
      first.items.map((item) => item.applicationId),
    );

    const foreign = await ok<PrepareBatchResult>(
      send(other, 'POST', routes.applicationsPrepareBatch.path, { jobIds: [privateJob.id] }),
      202,
    );
    expect(foreign).toEqual({
      items: [
        { jobId: privateJob.id, applicationId: null, status: null, preparing: false, error: 'not_found' },
      ],
      queued: 0,
    });
    // The switch is off: the drafts are prepared, nothing is sent, and they wait in guided mode.
    expect((await home(owner)).nextAction.kind).toBe('wait_for_drafts');
    await drain();
    expect(control().stats().totalPosts).toBe(0);
    const guided = await ok<GuidedQueue>(get(owner, routes.guidedQueue.path));
    expect(guided.items.map((item) => item.application.jobId).sort()).toEqual(
      [jobId('se-1002'), privateJob.id].sort(),
    );
    expect((await ok<GuidedQueue>(get(other, routes.guidedQueue.path))).items).toEqual([]);
    expect(
      await ctx.db.select().from(applicationAttempts).where(eq(applicationAttempts.userId, owner.userId)),
    ).toEqual([]);
  });

  it('in production nothing is eligible, so nothing is sent and everything waits in guided mode', async () => {
    const production = withConfig(ctx, { env: 'production', features: { submissionsEnabled: false } });
    const user = await newCandidate();
    const state = await switchAutoApply(production, user.userId, {
      enabled: true,
      consent: consentFor(user),
    });
    expect(state).toMatchObject({ enabled: true, consent: { valid: true }, submissionsEnabled: false });

    const batch = await prepareApplicationsBatch(production, user.userId, {
      jobIds: ['se-1002', 'se-1007', 'se-1008'].map(jobId),
    });
    expect(batch.queued).toBe(3);
    await drain(WORK, 3 * HOUR, production);

    expect(control().stats()).toMatchObject({ totalPosts: 0, formReads: 0 });
    expect(await runsOf(user)).toEqual([]);
    expect(await receiptsOf(user)).toEqual([]);
    const rows = await applicationsOf(user);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(['draft_ready', 'needs_review']).toContain(row.status);
    const guided = await getGuidedQueue(production, user.userId);
    expect(guided.items.every((item) => !item.autoEligible)).toBe(true);
  });
});
