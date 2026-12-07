// Applications over HTTP: one history per user and job, drafts against the sample employer forms,
// job-specific confirmations, manual handoff and reports, the state machine and its events
// (30-api section 5, 10-domain sections 5 and 8, 60-fixtures section 4).
import { DEFAULT_PREFERENCES, ROUTE_LIST, routes } from '@jaa/contracts';
import type {
  Application,
  ApplicationDetail,
  ApplicationEvent,
  ApplicationEventPage,
  ApplicationPage,
  ApplicationStatus,
  Handoff,
  JobDetail,
  Receipt,
  ResolvedAnswer,
} from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import {
  applicationIdempotencyKey,
  buildReceiptSummary,
  buildSubmitRequest,
  currentDraft,
  hashSubmitRequest,
  loadApplicationForRun,
  loadApprovedProfile,
  mergeJob,
  refreshSourceBoard,
  saveVerifiedAnswer,
  selectDraftCv,
  setKillSwitch,
  transitionApplication,
} from '@jaa/core';
import { createTestContext, createUser, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import {
  applicationAttempts,
  applicationDrafts,
  applicationEvents,
  applications,
  autoRunItems,
  autoRuns,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  profileRevisions,
  providerReceipts,
  verifiedAnswers,
} from '@jaa/db';
import { AppError, sha256Hex } from '@jaa/platform';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { insertApplication, jobOfPosting, onboardCandidate, withAllProviders } from './discovery-support';
import { bearer, BUILD_SHA, errorOf, SOME_UUID, withConfig } from './support';

const TENANT = 'acme-demo';
const PHONE = '+91 98765 43210';

let t: TestContext;
let ctx: AppContext;
let app: FastifyInstance;
let asha: SignedIn;
let rohan: SignedIn;
let keyCounter = 0;
/** Canonical job ids of the sample employer postings, by source id (`se-1002`, ...). */
const jobIds = new Map<string, string>();

function idempotencyKey(): string {
  keyCounter += 1;
  return `applications-test-key-${String(keyCounter).padStart(6, '0')}`;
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

function jobId(sourceJobId: string): string {
  const id = jobIds.get(sourceJobId);
  if (id === undefined) throw new Error(`posting ${sourceJobId} was not ingested`);
  return id;
}

async function create(user: SignedIn, job: string): Promise<Application> {
  const response = await send(user, 'POST', routes.applicationCreate.path, { jobId: job }, idempotencyKey());
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Application>();
}

async function prepare(user: SignedIn, applicationId: string, body: object = {}): Promise<ApplicationDetail> {
  const response = await send(user, 'POST', `/v1/applications/${applicationId}/draft`, body);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ApplicationDetail>();
}

function answer(
  user: SignedIn,
  applicationId: string,
  questionId: string,
  body: object,
): Promise<LightMyRequestResponse> {
  return send(user, 'PUT', `/v1/applications/${applicationId}/draft/answers/${questionId}`, body);
}

async function detail(user: SignedIn, applicationId: string): Promise<ApplicationDetail> {
  const response = await get(user, `/v1/applications/${applicationId}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ApplicationDetail>();
}

async function eventsOf(user: SignedIn, applicationId: string): Promise<ApplicationEvent[]> {
  const response = await get(user, `/v1/applications/${applicationId}/events?limit=100`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<ApplicationEventPage>().items;
}

function draftOf(application: ApplicationDetail): NonNullable<ApplicationDetail['draft']> {
  if (application.draft === null) throw new Error('the application has no draft');
  return application.draft;
}

function answerTo(application: ApplicationDetail, questionId: string): ResolvedAnswer {
  const found = draftOf(application).answers.find((item) => item.questionId === questionId);
  if (found === undefined) throw new Error(`no answer for ${questionId}`);
  return found;
}

function openQuestions(application: ApplicationDetail): { id: string; reason: string }[] {
  return draftOf(application).answers.flatMap((item) =>
    item.status === 'needs_review' ? [{ id: item.questionId, reason: item.reason }] : [],
  );
}

function statusChanges(events: readonly ApplicationEvent[]): string[] {
  return events
    .filter((event) => event.type === 'status_changed')
    .map((event) => `${event.fromStatus ?? 'none'}>${event.toStatus ?? 'none'}`);
}

async function activeAnswers(userId: string) {
  return ctx.db
    .select()
    .from(verifiedAnswers)
    .where(and(eq(verifiedAnswers.userId, userId), isNull(verifiedAnswers.supersededAt)));
}

async function importJob(user: SignedIn, body: Record<string, unknown>): Promise<JobDetail> {
  const response = await send(user, 'POST', routes.jobImportManual.path, body, idempotencyKey());
  expect(response.statusCode, response.body).toBe(201);
  return response.json<JobDetail>();
}

/** Walks an application through statuses the way the run slice will: only through `transitionApplication`. */
async function drive(
  userId: string,
  applicationId: string,
  path: readonly ApplicationStatus[],
): Promise<void> {
  for (const to of path) {
    await transitionApplication(ctx.db, { applicationId, userId, to, reason: null, now: ctx.clock.now() });
  }
}

async function insertAttempt(
  userId: string,
  applicationId: string,
  sourceJobId: string,
  status: 'unknown' | 'accepted',
): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(applicationAttempts)
    .values({
      applicationId,
      userId,
      attemptNo: 1,
      idempotencyKey: `jaa-${sha256Hex(applicationId).slice(0, 40)}`,
      provider: 'sample_employer',
      tenant: TENANT,
      sourceJobId,
      draftVersion: 1,
      formRevision: 'test-revision',
      status,
      requestHash: sha256Hex('request'),
      preparedAt: now,
      sendingAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: applicationAttempts.id });
  if (row === undefined) throw new Error('no attempt row');
  return row.id;
}

/** An application left in `unknown_outcome` with its attempt still open, as after a failed reconciliation. */
async function unknownOutcome(sourceJobId: string): Promise<string> {
  const created = await create(asha, jobId(sourceJobId));
  expect((await prepare(asha, created.id)).status).toBe('draft_ready');
  await drive(asha.userId, created.id, ['queued', 'submitting']);
  await insertAttempt(asha.userId, created.id, sourceJobId, 'unknown');
  await drive(asha.userId, created.id, ['unknown_outcome']);
  return created.id;
}

beforeAll(async () => {
  t = await createTestContext();
  ctx = withConfig(withAllProviders(t), {
    features: { submissionsEnabled: true },
    rateLimits: { general: { max: 100_000, windowSeconds: 60 } },
  });
  app = buildApp(ctx, { build: BUILD_SHA });
  asha = await signInAs(ctx, 'demo-candidate-1');
  rohan = await signInAs(ctx, 'demo-candidate-2');
  await onboardCandidate(ctx, asha.userId);
  await onboardCandidate(ctx, rohan.userId);

  // Asha (60-fixtures section 1): a confirmed phone number, 30 months of Fortinet, current pay withheld.
  const approved = await loadApprovedProfile(ctx.db, asha.userId);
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
  await saveVerifiedAnswer(ctx, ctx.db, asha.userId, {
    key: 'experience.skill',
    scope: { skillId: 'fortinet' },
    state: 'answered',
    value: { months: 30 },
    reusePermission: 'always',
    expiresAt: null,
  });
  await saveVerifiedAnswer(ctx, ctx.db, asha.userId, {
    key: 'relocation',
    scope: { country: 'AE', city: 'Abu Dhabi' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    reusePermission: 'always',
    expiresAt: null,
  });
  await saveVerifiedAnswer(ctx, ctx.db, asha.userId, {
    key: 'compensation.current',
    scope: {},
    state: 'prefer_not_to_say',
    value: null,
    reusePermission: 'always',
    expiresAt: null,
  });

  const board = t.seeded.boards[`sample_employer/${TENANT}`];
  if (board === undefined) throw new Error('the sample employer board is not seeded');
  expect((await refreshSourceBoard(ctx, board)).status).toBe('ok');
  for (const id of ['1001', '1002', '1003', '1004', '1006', '1007', '1008', '1009', '1010']) {
    const found = await jobOfPosting(ctx, { provider: 'sample_employer', tenant: TENANT, id: `se-${id}` });
    if (found === null) throw new Error(`se-${id} was not ingested`);
    jobIds.set(`se-${id}`, found.job.id);
  }
});

afterAll(async () => {
  await app.close();
  await t.close();
});

describe('one application per user and canonical job', () => {
  it('creates it once and returns the same one afterwards', async () => {
    const first = await create(asha, jobId('se-1002'));
    expect(first).toMatchObject({
      jobId: jobId('se-1002'),
      status: 'shortlisted',
      bucket: null,
      mode: null,
      currentDraftId: null,
      submittedAt: null,
      manualReportedAt: null,
    });
    expect(first.job.title).toBe('IT Support Engineer');

    // A different Idempotency-Key, so this is the service's own rule and not a replayed response.
    const second = await create(asha, jobId('se-1002'));
    expect(second.id).toBe(first.id);
    expect(second.version).toBe(first.version);
    const rows = await ctx.db.select().from(applications).where(eq(applications.userId, asha.userId));
    expect(rows.filter((row) => row.canonicalJobId === jobId('se-1002'))).toHaveLength(1);
    expect(statusChanges(await eventsOf(asha, first.id))).toEqual(['none>shortlisted']);

    // Another candidate has their own history for the same job.
    const other = await create(rohan, jobId('se-1002'));
    expect(other.id).not.toBe(first.id);
  });

  it('needs the Idempotency-Key header and an existing job', async () => {
    const noKey = await send(asha, 'POST', routes.applicationCreate.path, { jobId: jobId('se-1002') });
    expect(errorOf(noKey).code).toBe('idempotency_key_required');
    const unknown = await send(
      asha,
      'POST',
      routes.applicationCreate.path,
      { jobId: SOME_UUID },
      idempotencyKey(),
    );
    expect(unknown.statusCode).toBe(404);
  });

  it("follows the candidate's own merges", async () => {
    const a = await importJob(asha, {
      url: 'https://jobs.initech.example/a',
      title: 'Network Admin',
      company: 'Initech',
    });
    const b = await importJob(asha, {
      url: 'https://jobs.initech.example/b',
      title: 'Network Admin',
      company: 'Initech',
    });
    const c = await importJob(asha, {
      url: 'https://jobs.initech.example/c',
      title: 'Network Admin',
      company: 'Initech',
    });

    // B is merged into A, which already has the application: asking for B returns it.
    const onA = await create(asha, a.id);
    await mergeJob(ctx, asha.userId, b.id, a.id);
    expect((await create(asha, b.id)).id).toBe(onA.id);

    // C is merged into A as well and has none of its own: it joins the same history.
    await mergeJob(ctx, asha.userId, c.id, a.id);
    const viaC = await create(asha, c.id);
    expect(viaC.id).toBe(onA.id);
    expect(viaC.jobId).toBe(a.id);
    const rows = await ctx.db.select().from(applications).where(eq(applications.userId, asha.userId));
    expect(rows.filter((row) => [a.id, b.id, c.id].includes(row.canonicalJobId))).toHaveLength(1);

    // The other way round: a job that HAS the application is merged into one that has none. The
    // history stays where it was; asking for either job returns it and no second one appears.
    const e = await importJob(asha, {
      url: 'https://jobs.initech.example/e',
      title: 'Desk Tech',
      company: 'Initech',
    });
    const f = await importJob(asha, {
      url: 'https://jobs.initech.example/f',
      title: 'Desk Tech',
      company: 'Initech',
    });
    const onE = await create(asha, e.id);
    await mergeJob(ctx, asha.userId, e.id, f.id);
    expect(await create(asha, f.id)).toMatchObject({ id: onE.id, jobId: e.id });
    expect((await create(asha, e.id)).id).toBe(onE.id);
    const after = await ctx.db.select().from(applications).where(eq(applications.userId, asha.userId));
    expect(after.filter((row) => [e.id, f.id].includes(row.canonicalJobId))).toHaveLength(1);
  });
});

describe('drafts against the sample employer forms (60-fixtures section 4, Asha)', () => {
  it('se-1002: every question resolves and the application is ready', async () => {
    const application = await create(asha, jobId('se-1002'));
    const formReads = t.servers.sampleEmployer.control.stats().formReads;
    const prepared = await prepare(asha, application.id);
    expect(t.servers.sampleEmployer.control.stats().formReads).toBe(formReads + 1);

    expect(prepared).toMatchObject({
      status: 'draft_ready',
      statusReason: null,
      bucket: 'ready',
      inFlight: false,
    });
    const draft = draftOf(prepared);
    expect(draft).toMatchObject({ version: 1, status: 'ready', fieldsSource: 'provider_form' });
    expect(draft.formRevision).not.toBeNull();
    expect(draft.expectedFields.map((question) => question.id)).toEqual([
      'full_name',
      'email',
      'phone',
      'resume',
      'relocation',
      'expected_salary',
      'notice_period_days',
    ]);
    expect(draft.answers.map((item) => item.status)).toEqual(Array<string>(7).fill('resolved'));
    expect(answerTo(prepared, 'full_name')).toMatchObject({
      value: 'Asha Verma',
      source: { profileField: 'contact.fullName' },
    });
    expect(answerTo(prepared, 'phone')).toMatchObject({ value: PHONE });
    expect(answerTo(prepared, 'relocation')).toMatchObject({ value: 'yes' });
    expect(answerTo(prepared, 'expected_salary')).toMatchObject({ value: 10_000, conversion: null });
    expect(answerTo(prepared, 'notice_period_days')).toMatchObject({ value: 30 });
    expect(answerTo(prepared, 'resume')).toMatchObject({
      value: 'cv.pdf',
      source: { cvAssetId: draft.cv?.resumeId },
    });
    expect(draft.cv).toMatchObject({ filename: 'cv.pdf', versionNo: 1 });
    expect(draft.consentChecklist.every((item) => item.satisfied)).toBe(true);
    // The same effective policy the worker uses: verified route, grants, fresh job, ready draft, parsed CV.
    expect(prepared.autoEligibility).toEqual({ eligible: true, blockers: [] });

    const events = await eventsOf(asha, application.id);
    expect(statusChanges(events)).toEqual(['none>shortlisted', 'shortlisted>draft_ready']);
    expect(events.filter((event) => event.type === 'draft_prepared')).toHaveLength(1);

    // Preparing again is a new draft version; the status did not change, so no status event.
    const again = await prepare(asha, application.id);
    expect(draftOf(again).version).toBe(2);
    expect(again.currentDraftId).not.toBe(prepared.currentDraftId);
    expect(again.version).toBeGreaterThan(prepared.version);
    const drafts = await ctx.db
      .select()
      .from(applicationDrafts)
      .where(eq(applicationDrafts.applicationId, application.id));
    expect(drafts.map((row) => `${row.version}:${row.status}`).sort()).toEqual(['1:superseded', '2:ready']);
    expect(statusChanges(await eventsOf(asha, application.id))).toHaveLength(2);
  });

  it('se-1002: submission switched off in configuration makes it ineligible, with the reason', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1002'))));
    const off = buildApp(withConfig(ctx, { features: { submissionsEnabled: false } }), { build: BUILD_SHA });
    const response = await off.inject({
      method: 'GET',
      url: `/v1/applications/${row?.id ?? ''}`,
      headers: bearer(asha.accessToken),
    });
    await off.close();
    expect(response.json<ApplicationDetail>().autoEligibility).toEqual({
      eligible: false,
      blockers: ['Automatic submission is not permitted for this employer.'],
    });
  });

  it('se-1001: needs the job-specific confirmation of the sensitive questions, then is ready', async () => {
    const application = await create(asha, jobId('se-1001'));
    const prepared = await prepare(asha, application.id);
    expect(prepared).toMatchObject({
      status: 'needs_review',
      statusReason: 'sensitive_confirmation_required',
      bucket: 'needs_review',
    });
    expect(openQuestions(prepared)).toEqual([
      { id: 'sponsorship_required', reason: 'sensitive_confirmation_required' },
      { id: 'accuracy_declaration', reason: 'sensitive_confirmation_required' },
    ]);
    // Per-skill experience comes from the Fortinet record (30 months), never from total experience.
    expect(answerTo(prepared, 'fortinet_years')).toMatchObject({
      value: 2.5,
      display: '2.5 years (30 months)',
    });
    expect(prepared.autoEligibility.eligible).toBe(false);
    expect(prepared.autoEligibility.blockers).toContain('Some required answers need your review.');

    // A sensitive answer can never be saved for reuse: refused, and nothing at all is recorded.
    const before = await activeAnswers(asha.userId);
    const refused = await answer(asha, application.id, 'sponsorship_required', {
      value: 'yes',
      saveForReuse: { reusePermission: 'always' },
    });
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused)).toMatchObject({
      code: 'validation_failed',
      details: { reason: 'sensitive_not_reusable' },
    });
    const declaration = await answer(asha, application.id, 'accuracy_declaration', {
      value: true,
      saveForReuse: { reusePermission: 'ask_each_time' },
    });
    expect(errorOf(declaration).details).toMatchObject({ reason: 'sensitive_not_reusable' });
    expect((await activeAnswers(asha.userId)).map((row) => row.id).sort()).toEqual(
      before.map((row) => row.id).sort(),
    );
    const untouched = await detail(asha, application.id);
    expect(openQuestions(untouched)).toHaveLength(2);
    expect(draftOf(untouched).confirmations).toEqual([]);

    // Values that do not fit the question are refused too.
    expect((await answer(asha, application.id, 'sponsorship_required', { value: 'maybe' })).statusCode).toBe(
      400,
    );
    expect((await answer(asha, application.id, 'no_such_question', { value: 'x' })).statusCode).toBe(404);
    const notAccepted = await answer(asha, application.id, 'accuracy_declaration', { value: false });
    expect(errorOf(notAccepted).details).toMatchObject({ reason: 'must_be_accepted' });

    const one = await answer(asha, application.id, 'sponsorship_required', { value: 'yes' });
    expect(one.statusCode, one.body).toBe(200);
    expect(one.json<ApplicationDetail>().status).toBe('needs_review');
    const two = await answer(asha, application.id, 'accuracy_declaration', { value: true });
    const ready = two.json<ApplicationDetail>();
    expect(ready).toMatchObject({ status: 'draft_ready', statusReason: null, bucket: 'ready' });
    expect(answerTo(ready, 'sponsorship_required')).toMatchObject({
      status: 'resolved',
      value: 'yes',
      display: 'Yes',
      source: {},
    });
    expect(draftOf(ready).confirmations.map((c) => [c.questionId, c.savedAnswerId])).toEqual([
      ['sponsorship_required', null],
      ['accuracy_declaration', null],
    ]);
    expect(ready.autoEligibility).toEqual({ eligible: true, blockers: [] });
    // The saved sponsorship PREFERENCE is still the questionnaire's record; the confirmation saved nothing.
    expect((await activeAnswers(asha.userId)).map((row) => row.id).sort()).toEqual(
      before.map((row) => row.id).sort(),
    );

    const events = await eventsOf(asha, application.id);
    expect(statusChanges(events)).toEqual([
      'none>shortlisted',
      'shortlisted>needs_review',
      'needs_review>draft_ready',
    ]);
    const confirmed = events.filter((event) => event.type === 'answer_confirmed');
    expect(confirmed.map((event) => event.detail)).toEqual([
      { questionId: 'sponsorship_required', draftVersion: 1, sensitive: true, savedForReuse: false },
      { questionId: 'accuracy_declaration', draftVersion: 1, sensitive: true, savedForReuse: false },
    ]);

    // The form did not change, so preparing again keeps the confirmations given for this job.
    const again = await prepare(asha, application.id);
    expect(again.status).toBe('draft_ready');
    expect(draftOf(again).version).toBe(2);
    expect(draftOf(again).confirmations).toHaveLength(2);
  });

  it('se-1001: a changed question or a changed form asks for the confirmation again', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1001'))));
    if (row === undefined || row.currentDraftId === null) throw new Error('no draft');

    // Same revision, but the wording the candidate agreed to is not the wording asked now.
    const [stored] = await ctx.db
      .select()
      .from(applicationDrafts)
      .where(eq(applicationDrafts.id, row.currentDraftId));
    if (stored === undefined) throw new Error('no draft row');
    await ctx.db
      .update(applicationDrafts)
      .set({
        expectedFields: stored.expectedFields.map((question) =>
          question.id === 'accuracy_declaration' ? { ...question, label: 'I confirm my details.' } : question,
        ),
      })
      .where(eq(applicationDrafts.id, stored.id));
    const reworded = await prepare(asha, row.id);
    expect(reworded.status).toBe('needs_review');
    expect(openQuestions(reworded).map((question) => question.id)).toEqual(['accuracy_declaration']);
    expect(draftOf(reworded).confirmations.map((c) => c.questionId)).toEqual(['sponsorship_required']);
    expect(
      (await answer(asha, row.id, 'accuracy_declaration', { value: true })).json<ApplicationDetail>().status,
    ).toBe('draft_ready');

    // A new form revision: nothing confirmed for the old form is taken over.
    expect(t.servers.sampleEmployer.control.setFormRevision('se-1001', 'rev-changed-by-employer')).toBe(true);
    const changed = await prepare(asha, row.id);
    expect(draftOf(changed).formRevision).toBe('rev-changed-by-employer');
    expect(changed).toMatchObject({
      status: 'needs_review',
      statusReason: 'sensitive_confirmation_required',
    });
    expect(openQuestions(changed).map((question) => question.id)).toEqual([
      'sponsorship_required',
      'accuracy_declaration',
    ]);
    expect(draftOf(changed).confirmations).toEqual([]);
  });

  it('se-1003: stays in review until the Crestron answer exists', async () => {
    const application = await create(asha, jobId('se-1003'));
    const prepared = await prepare(asha, application.id);
    expect(prepared).toMatchObject({ status: 'needs_review', statusReason: 'missing_answer' });
    expect(answerTo(prepared, 'crestron_years')).toMatchObject({
      status: 'needs_review',
      reason: 'missing_answer',
      suggestion: null,
    });
    // Total experience (78 months) and Fortinet (30 months) are saved; neither answers Crestron.
    expect((await prepare(asha, application.id)).status).toBe('needs_review');

    const saved = await send(asha, 'PUT', routes.answerPut.path, {
      key: 'experience.skill',
      scope: { skillId: 'crestron' },
      state: 'answered',
      value: { months: 18 },
      reusePermission: 'always',
      expiresAt: null,
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const ready = await prepare(asha, application.id);
    expect(ready).toMatchObject({ status: 'draft_ready', statusReason: null });
    expect(answerTo(ready, 'crestron_years')).toMatchObject({
      value: 1.5,
      display: '1.5 years (18 months)',
      source: { answerId: saved.json<{ id: string }>().id },
    });
    // The optional cover note is never filled in without the candidate.
    expect(answerTo(ready, 'cover_note').status).not.toBe('resolved');
  });

  it('se-1004: the AED monthly answer is not reused for the LPA question; current pay stays withheld', async () => {
    const application = await create(asha, jobId('se-1004'));
    const prepared = await prepare(asha, application.id);
    expect(prepared).toMatchObject({ status: 'needs_review', statusReason: 'currency_mismatch' });
    const expected = answerTo(prepared, 'expected_ctc_lpa');
    expect(expected).toMatchObject({ status: 'needs_review', reason: 'currency_mismatch', suggestion: null });
    expect(JSON.stringify(expected)).not.toMatch(/10[,.]?000|120[,.]?000|\b1\.2\b/);
    expect(answerTo(prepared, 'current_ctc_lpa')).toEqual({
      questionId: 'current_ctc_lpa',
      status: 'omitted',
    });
    expect(openQuestions(prepared).map((question) => question.id)).toEqual(['expected_ctc_lpa']);

    // The candidate answers it for this application only; current pay is still not sent.
    const answered = await answer(asha, application.id, 'expected_ctc_lpa', { value: 18 });
    const ready = answered.json<ApplicationDetail>();
    expect(ready.status).toBe('draft_ready');
    expect(answerTo(ready, 'expected_ctc_lpa')).toMatchObject({ value: 18, source: {} });
    expect(answerTo(ready, 'current_ctc_lpa').status).toBe('omitted');
    const expectedPay = (await activeAnswers(asha.userId)).filter(
      (row) => row.key === 'compensation.expected',
    );
    expect(expectedPay.map((row) => row.scope)).toEqual([{ country: 'AE' }]);
  });

  it('se-1006: a salary question without a stated basis goes to review', async () => {
    const application = await create(asha, jobId('se-1006'));
    const prepared = await prepare(asha, application.id);
    expect(prepared).toMatchObject({ status: 'needs_review', statusReason: 'basis_unspecified' });
    expect(openQuestions(prepared)).toEqual([{ id: 'expected_salary', reason: 'basis_unspecified' }]);

    // Such a figure cannot be saved for reuse either: the question does not say what it means.
    const vague = await answer(asha, application.id, 'expected_salary', {
      value: 10_000,
      saveForReuse: { reusePermission: 'always' },
    });
    expect(errorOf(vague)).toMatchObject({ code: 'validation_failed', details: { reason: 'not_reusable' } });
    expect((await detail(asha, application.id)).status).toBe('needs_review');
  });

  it('saves a non-sensitive answer for reuse when asked, for that candidate only', async () => {
    const application = await create(rohan, jobId('se-1003'));
    const prepared = await prepare(rohan, application.id);
    // Rohan's profile has no phone number and no Crestron record.
    expect(openQuestions(prepared)).toEqual([
      { id: 'phone', reason: 'profile_field_missing' },
      { id: 'crestron_years', reason: 'missing_answer' },
      // Optional: a draft from the profile is offered for review and never blocks or gets sent by itself.
      { id: 'cover_note', reason: 'long_answer_review' },
    ]);
    const profileField = await answer(rohan, application.id, 'phone', {
      value: '+91 90000 00000',
      saveForReuse: { reusePermission: 'always' },
    });
    expect(errorOf(profileField).details).toMatchObject({ reason: 'profile_field' });
    expect((await answer(rohan, application.id, 'phone', { value: '+91 90000 00000' })).statusCode).toBe(200);

    const saved = await answer(rohan, application.id, 'crestron_years', {
      value: 2,
      saveForReuse: { reusePermission: 'always' },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const ready = saved.json<ApplicationDetail>();
    expect(ready.status).toBe('draft_ready');
    const records = (await activeAnswers(rohan.userId)).filter((row) => row.key === 'experience.skill');
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      scope: { skillId: 'crestron' },
      value: { months: 24 },
      reusePermission: 'always',
    });
    expect(answerTo(ready, 'crestron_years')).toMatchObject({
      value: 2,
      source: { answerId: records[0]?.id },
    });
    expect(draftOf(ready).confirmations.find((c) => c.questionId === 'crestron_years')?.savedAnswerId).toBe(
      records[0]?.id,
    );
    const asRows = (await activeAnswers(asha.userId)).filter((row) => row.key === 'experience.skill');
    expect(asRows.map((row) => row.value)).not.toContainEqual({ months: 24 });

    const events = await eventsOf(rohan, application.id);
    expect(JSON.stringify(events)).not.toContain('90000');
    expect(events.filter((event) => event.type === 'answer_confirmed').at(-1)?.detail).toMatchObject({
      questionId: 'crestron_years',
      sensitive: false,
      savedForReuse: true,
    });
  });

  it('uses the generic field list when the policy does not allow reading the form', async () => {
    const application = await create(rohan, jobId('se-1007'));
    await setKillSwitch(ctx, { scope: 'global', engaged: true, reason: 'test', updatedBy: 'test' });
    const formReads = t.servers.sampleEmployer.control.stats().formReads;
    let generic: ApplicationDetail;
    try {
      generic = await prepare(rohan, application.id);
    } finally {
      await setKillSwitch(ctx, { scope: 'global', engaged: false, reason: 'test', updatedBy: 'test' });
    }
    expect(t.servers.sampleEmployer.control.stats().formReads).toBe(formReads);
    expect(draftOf(generic)).toMatchObject({ fieldsSource: 'generic', formRevision: null });
    expect(draftOf(generic).expectedFields.every((question) => question.id.startsWith('generic_'))).toBe(
      true,
    );
    expect(generic.autoEligibility.eligible).toBe(false);
    const prepared = (await eventsOf(rohan, application.id)).find((event) => event.type === 'draft_prepared');
    expect(prepared?.detail).toMatchObject({
      fieldsSource: 'generic',
      formRead: 'policy_kill_switch_engaged',
    });
    // A draft that was never read from the employer form cannot be sent by the integration, also
    // once the switch is off again: for auto-apply it counts as no draft.
    const blockers = (await detail(rohan, application.id)).autoEligibility.blockers;
    expect(blockers).toContain('No draft has been prepared.');
    expect(blockers).not.toContain('Automatic submission is not permitted for this employer.');

    // With the switch off again the next draft is read from the employer form.
    expect(draftOf(await prepare(rohan, application.id))).toMatchObject({
      version: 2,
      fieldsSource: 'provider_form',
    });
  });

  it("lets the candidate choose another of their CVs, and nobody else's", async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1002'))));
    if (row === undefined) throw new Error('no application');
    const now = ctx.clock.now();
    const [second] = await ctx.db
      .insert(cvAssets)
      .values({
        userId: asha.userId,
        versionNo: 2,
        originalFilename: 'cv-network.pdf',
        declaredMime: 'application/pdf',
        detectedType: 'pdf',
        sizeBytes: 2_048,
        sha256: sha256Hex('cv-2'),
        storageKey: `test/${asha.userId}/cv-2`,
        status: 'parsed',
        parsedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: cvAssets.id });
    if (second === undefined) throw new Error('no CV row');
    const selected = await selectDraftCv(ctx, asha.userId, row.id, second.id);
    expect(draftOf(selected).cv).toMatchObject({
      resumeId: second.id,
      filename: 'cv-network.pdf',
      versionNo: 2,
    });
    expect(answerTo(selected, 'resume')).toMatchObject({
      value: 'cv-network.pdf',
      source: { cvAssetId: second.id },
    });
    expect(selected.status).toBe('draft_ready');
    // The next draft keeps the CV chosen for this application.
    expect(draftOf(await prepare(asha, row.id)).cv?.resumeId).toBe(second.id);

    const [rohanCv] = await ctx.db.select().from(cvAssets).where(eq(cvAssets.userId, rohan.userId));
    await expect(selectDraftCv(ctx, asha.userId, row.id, rohanCv?.id ?? '')).rejects.toMatchObject({
      code: 'not_found',
    });
    const viaPrepare = await send(asha, 'POST', `/v1/applications/${row.id}/draft`, {
      cvAssetId: rohanCv?.id,
    });
    expect(viaPrepare.statusCode).toBe(404);
  });
});

describe('what the submit pipeline gets from a draft', () => {
  it('builds a request the sample employer accepts, from the draft alone', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1002'))));
    if (row === undefined) throw new Error('no application');
    const loaded = await loadApplicationForRun(ctx, ctx.db, { applicationId: row.id, userId: asha.userId });
    const profile = await loadApprovedProfile(ctx.db, asha.userId);
    if (loaded === null || loaded.draft === null || loaded.source === null || profile === null) {
      throw new Error('the application is not loadable');
    }
    expect(loaded.source).toMatchObject({
      provider: 'sample_employer',
      tenant: TENANT,
      sourceJobId: 'se-1002',
    });
    expect(await currentDraft(ctx.db, { applicationId: row.id, userId: asha.userId })).toMatchObject({
      id: loaded.draft.id,
    });
    expect(
      await loadApplicationForRun(ctx, ctx.db, { applicationId: row.id, userId: rohan.userId }),
    ).toBeNull();
    expect(await currentDraft(ctx.db, { applicationId: row.id, userId: rohan.userId })).toBeNull();

    const bytes = Buffer.from('%PDF-1.7 synthetic CV for the request test');
    const job = {
      provider: loaded.source.provider,
      tenant: loaded.source.tenant,
      sourceJobId: loaded.source.sourceJobId,
    };
    const key = applicationIdempotencyKey(loaded.application, job);
    expect(key).toMatch(/^jaa-[0-9a-f]{40}$/);
    const request = buildSubmitRequest(
      loaded.draft,
      profile.data,
      { filename: 'cv-network.pdf', sha256: sha256Hex(bytes), bytes },
      { job, idempotencyKey: key, timeoutMs: 5_000 },
    );
    expect(request.formRevision).toBe(loaded.draft.formRevision);
    expect(request.candidate).toEqual({
      fullName: 'Asha Verma',
      email: 'asha.verma@example.com',
      phone: PHONE,
    });
    expect(request.answers).toEqual([
      { questionId: 'full_name', value: 'Asha Verma' },
      { questionId: 'email', value: 'asha.verma@example.com' },
      { questionId: 'phone', value: PHONE },
      { questionId: 'relocation', value: 'yes' },
      { questionId: 'expected_salary', value: 10_000 },
      { questionId: 'notice_period_days', value: 30 },
    ]);
    expect(hashSubmitRequest(request)).toBe(hashSubmitRequest({ ...request, timeoutMs: 1 }));
    expect(
      buildReceiptSummary(loaded.draft, { sourceJobId: 'se-1002', cvSha256: sha256Hex(bytes), provider: {} }),
    ).toMatchObject({
      formRevision: loaded.draft.formRevision,
      questionIds: [
        'full_name',
        'email',
        'phone',
        'resume',
        'relocation',
        'expected_salary',
        'notice_period_days',
      ],
      cvAssetId: loaded.draft.cvAssetId,
    });

    const adapter = ctx.providers.get('sample_employer');
    const result = await adapter?.submit?.(
      { clock: ctx.clock, logger: ctx.logger, environment: ctx.providerEnvironment },
      request,
    );
    expect(result).toMatchObject({ outcome: 'accepted' });
    expect(t.servers.sampleEmployer.control.stats().acceptedByKey[key]).toBe(1);
  });

  it('refuses to build a request from a draft that still needs review', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1006'))));
    const loaded = await loadApplicationForRun(ctx, ctx.db, {
      applicationId: row?.id ?? '',
      userId: asha.userId,
    });
    const profile = await loadApprovedProfile(ctx.db, asha.userId);
    if (loaded === null || loaded.draft === null || profile === null) throw new Error('not loadable');
    const { draft } = loaded;
    const bytes = Buffer.from('cv');
    expect(() =>
      buildSubmitRequest(
        draft,
        profile.data,
        { filename: 'cv.pdf', sha256: sha256Hex(bytes), bytes },
        {
          job: { provider: 'sample_employer', tenant: TENANT, sourceJobId: 'se-1006' },
          idempotencyKey: 'k',
          timeoutMs: 1,
        },
      ),
    ).toThrowError(AppError);
  });
});

describe('manual handoff', () => {
  it('returns where the click leads, with the host name, and records the event', async () => {
    const job = await importJob(asha, {
      url: 'https://careers.globex-systems.example/jobs/42?ref=abc',
      title: 'Systems Engineer',
      company: 'Globex Systems',
    });
    const application = await create(asha, job.id);
    const response = await send(asha, 'POST', `/v1/applications/${application.id}/handoff`);
    expect(response.statusCode, response.body).toBe(200);
    const handoff = response.json<Handoff>();
    expect(handoff).toMatchObject({
      hostname: 'careers.globex-systems.example',
      idn: false,
      routeType: 'unknown',
      portal: null,
    });
    expect(new URL(handoff.url).hostname).toBe(handoff.hostname);

    const opened = (await eventsOf(asha, application.id)).filter((event) => event.type === 'handoff_opened');
    expect(opened).toHaveLength(1);
    expect(opened[0]?.detail).toMatchObject({
      hostname: 'careers.globex-systems.example',
      idn: false,
      portal: null,
    });
    // The feed names the host, never the address.
    expect(JSON.stringify(opened)).not.toContain('jobs/42');
    // Opening the page changes nothing about the application.
    expect((await detail(asha, application.id)).status).toBe('shortlisted');

    // A manual application has a generic draft: expected fields, CV, answers with evidence, checklist.
    const prepared = await prepare(asha, application.id);
    expect(draftOf(prepared)).toMatchObject({ fieldsSource: 'generic', formRevision: null });
    expect(prepared.status).toBe('draft_ready');
    expect(answerTo(prepared, 'generic_full_name')).toMatchObject({ value: 'Asha Verma' });
    expect(prepared.autoEligibility.eligible).toBe(false);
  });

  it('names the portal and shows an internationalised host in the form the browser opens', async () => {
    const portal = await importJob(asha, {
      url: 'https://www.linkedin.com/jobs/view/1234567890',
      title: 'IT Support Engineer',
      company: 'Umbrella Facilities',
    });
    const onPortal = await send(
      asha,
      'POST',
      `/v1/applications/${(await create(asha, portal.id)).id}/handoff`,
    );
    expect(onPortal.json<Handoff>()).toMatchObject({
      hostname: 'www.linkedin.com',
      portal: 'linkedin',
      idn: false,
    });

    const idn = await importJob(asha, {
      url: 'https://bücher.example/karriere/7',
      title: 'IT Support Engineer',
      company: 'Buecher GmbH',
    });
    const onIdn = await send(asha, 'POST', `/v1/applications/${(await create(asha, idn.id)).id}/handoff`);
    expect(onIdn.json<Handoff>()).toMatchObject({ hostname: 'xn--bcher-kva.example', idn: true });
  });

  it('refuses a dangerous stored link at the moment of the click', async () => {
    const job = await importJob(asha, {
      url: 'https://jobs.umbrella.example/apply/9',
      title: 'Helpdesk Engineer',
      company: 'Umbrella Facilities',
    });
    const application = await create(asha, job.id);
    const dangerous = [
      'javascript:alert(document.domain)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'https://support:secret@jobs.umbrella.example/apply/9',
      'http://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/apply',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/page.html',
      'https://intranet/apply',
    ];
    for (const url of dangerous) {
      // As if a stored value had been tampered with or had slipped through an older rule.
      await ctx.db.update(canonicalJobs).set({ applyUrl: url }).where(eq(canonicalJobs.id, job.id));
      const response = await send(asha, 'POST', `/v1/applications/${application.id}/handoff`);
      expect(response.statusCode, url).toBe(422);
      expect(errorOf(response).code).toBe('url_rejected');
      expect(response.body).not.toContain(url);
    }
    expect(
      (await eventsOf(asha, application.id)).filter((event) => event.type === 'handoff_opened'),
    ).toHaveLength(0);
    expect(t.logger.rawText()).not.toContain('support:secret');
  });

  it('accepts the loopback fixture link in tests only', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1002'))));
    const response = await send(asha, 'POST', `/v1/applications/${row?.id ?? ''}/handoff`);
    expect(response.json<Handoff>()).toMatchObject({
      hostname: '127.0.0.1',
      routeType: 'native',
      idn: false,
    });

    const production = buildApp(withConfig(ctx, { env: 'production' }), { build: BUILD_SHA });
    const refused = await production.inject({
      method: 'POST',
      url: `/v1/applications/${row?.id ?? ''}/handoff`,
      headers: bearer(asha.accessToken),
    });
    await production.close();
    expect(errorOf(refused).code).toBe('url_rejected');
  });
});

describe('manual report and provider-confirmed submission stay distinct', () => {
  it('records a manual report once, without a receipt', async () => {
    const job = await importJob(asha, {
      url: 'https://jobs.initech.example/openings/desktop-support',
      title: 'Desktop Support Engineer',
      company: 'Initech',
    });
    const application = await create(asha, job.id);
    const url = `/v1/applications/${application.id}/manual-report`;
    expect(errorOf(await send(asha, 'POST', url)).code).toBe('idempotency_key_required');

    const key = idempotencyKey();
    const reported = await send(asha, 'POST', url, undefined, key);
    expect(reported.statusCode, reported.body).toBe(200);
    const body = reported.json<Application>();
    expect(body).toMatchObject({
      status: 'submitted_manual',
      bucket: 'manually_reported',
      mode: 'manual',
      submittedAt: null,
    });
    expect(body.manualReportedAt).not.toBeNull();

    // The same key replays; a new key is answered by the service with the same application.
    expect((await send(asha, 'POST', url, undefined, key)).json<Application>()).toEqual(body);
    const again = await send(asha, 'POST', url, undefined, idempotencyKey());
    expect(again.json<Application>()).toMatchObject({
      id: body.id,
      version: body.version,
      manualReportedAt: body.manualReportedAt,
    });

    const events = await eventsOf(asha, application.id);
    expect(events.filter((event) => event.type === 'manual_reported')).toHaveLength(1);
    expect(statusChanges(events)).toEqual(['none>shortlisted', 'shortlisted>submitted_manual']);

    // Never a receipt: neither stored nor served, and the detail says so.
    expect(
      await ctx.db.select().from(providerReceipts).where(eq(providerReceipts.applicationId, application.id)),
    ).toEqual([]);
    expect((await get(asha, `/v1/applications/${application.id}/receipt`)).statusCode).toBe(404);
    expect(await detail(asha, application.id)).toMatchObject({
      status: 'submitted_manual',
      receipt: null,
      inFlight: false,
    });
    // Terminal: it cannot be skipped, prepared or turned into a confirmed submission.
    expect(errorOf(await send(asha, 'POST', `/v1/applications/${application.id}/skip`)).code).toBe(
      'invalid_transition',
    );
    expect(errorOf(await send(asha, 'POST', `/v1/applications/${application.id}/draft`, {})).code).toBe(
      'invalid_transition',
    );
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: asha.userId,
        to: 'submitted',
        reason: null,
        now: ctx.clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('shows a provider-confirmed submission with its receipt and refuses a manual report on it', async () => {
    const application = await create(asha, jobId('se-1007'));
    const prepared = await prepare(asha, application.id);
    expect(prepared.status).toBe('draft_ready');
    await drive(asha.userId, application.id, ['queued']);
    // Queued for a run: the draft the candidate consented to is not edited or replaced underneath it.
    const queuedEvents = await eventsOf(asha, application.id);
    expect(errorOf(await answer(asha, application.id, 'expected_salary', { value: 1 })).code).toBe(
      'invalid_transition',
    );
    expect(errorOf(await send(asha, 'POST', `/v1/applications/${application.id}/draft`, {})).code).toBe(
      'invalid_transition',
    );
    expect(await detail(asha, application.id)).toMatchObject({ status: 'queued', bucket: 'in_progress' });
    expect(await eventsOf(asha, application.id)).toEqual(queuedEvents);
    await drive(asha.userId, application.id, ['submitting']);
    expect(await detail(asha, application.id)).toMatchObject({
      status: 'submitting',
      bucket: 'in_progress',
      inFlight: true,
    });
    // What is being sent can no longer be edited, re-prepared or given another CV.
    const frozen = await ctx.db
      .select()
      .from(applicationDrafts)
      .where(eq(applicationDrafts.applicationId, application.id));
    expect(errorOf(await answer(asha, application.id, 'expected_salary', { value: 1 })).code).toBe(
      'invalid_transition',
    );
    expect(errorOf(await send(asha, 'POST', `/v1/applications/${application.id}/draft`, {})).code).toBe(
      'invalid_transition',
    );
    await expect(
      selectDraftCv(ctx, asha.userId, application.id, draftOf(prepared).cv?.resumeId ?? ''),
    ).rejects.toMatchObject({
      code: 'invalid_transition',
    });
    expect(
      await ctx.db
        .select()
        .from(applicationDrafts)
        .where(eq(applicationDrafts.applicationId, application.id)),
    ).toEqual(frozen);

    // `submitted` is refused until the provider's receipt is on record.
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: asha.userId,
        to: 'submitted',
        reason: null,
        now: ctx.clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition', details: { reason: 'receipt_required' } });

    const attemptId = await insertAttempt(asha.userId, application.id, 'se-1007', 'accepted');
    const draft = await currentDraft(ctx.db, { applicationId: application.id, userId: asha.userId });
    if (draft === null) throw new Error('no draft');
    const acceptedAt = ctx.clock.now();
    await ctx.db.insert(providerReceipts).values({
      attemptId,
      applicationId: application.id,
      userId: asha.userId,
      provider: 'sample_employer',
      tenant: TENANT,
      providerReceiptId: 'rcpt-test-0001',
      acceptedAt,
      summary: buildReceiptSummary(draft, {
        sourceJobId: 'se-1007',
        cvSha256: sha256Hex('cv'),
        provider: { tenant: TENANT },
      }),
      createdAt: acceptedAt,
    });
    await drive(asha.userId, application.id, ['submitted']);

    const confirmed = await detail(asha, application.id);
    expect(confirmed).toMatchObject({
      status: 'submitted',
      bucket: 'confirmed_submitted',
      manualReportedAt: null,
      inFlight: false,
      receipt: { providerReceiptId: 'rcpt-test-0001', reconciled: false },
    });
    expect(confirmed.submittedAt).toBe(acceptedAt.toISOString());
    expect(confirmed.autoEligibility.blockers).toContain('An application to this job was already confirmed.');
    const receipt = await get(asha, `/v1/applications/${application.id}/receipt`);
    expect(receipt.json<Receipt>()).toMatchObject({
      providerReceiptId: 'rcpt-test-0001',
      provider: 'sample_employer',
      tenant: TENANT,
    });
    // The receipt holds ids and digests: no answer value, no contact detail.
    expect(receipt.body).not.toMatch(/Asha|asha\.verma|\+91/);

    const refused = await send(
      asha,
      'POST',
      `/v1/applications/${application.id}/manual-report`,
      undefined,
      idempotencyKey(),
    );
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('invalid_transition');
    expect(await detail(asha, application.id)).toMatchObject({ status: 'submitted', manualReportedAt: null });
  });
});

describe('the state machine', () => {
  it('skips and restores, and refuses everything the table does not allow', async () => {
    const application = await create(asha, jobId('se-1008'));
    const base = `/v1/applications/${application.id}`;
    expect(errorOf(await send(asha, 'POST', `${base}/restore`)).code).toBe('invalid_transition');
    expect(errorOf(await answer(asha, application.id, 'phone', { value: PHONE }))).toMatchObject({
      code: 'conflict',
      details: { reason: 'no_draft' },
    });
    expect(
      errorOf(await send(asha, 'POST', `${base}/reconcile`, { resolution: 'confirmed_received' })).code,
    ).toBe('invalid_transition');
    expect((await send(asha, 'POST', `${base}/reconcile`, { resolution: 'whatever' })).statusCode).toBe(400);

    const skipped = await send(asha, 'POST', `${base}/skip`);
    expect(skipped.json<Application>()).toMatchObject({
      status: 'skipped',
      bucket: null,
      statusReason: 'skipped_by_candidate',
    });
    // Skipping twice is the same state, not a second event.
    expect((await send(asha, 'POST', `${base}/skip`)).json<Application>().version).toBe(
      skipped.json<Application>().version,
    );
    expect(errorOf(await send(asha, 'POST', `${base}/draft`, {})).code).toBe('invalid_transition');
    expect(errorOf(await send(asha, 'POST', `${base}/manual-report`, undefined, idempotencyKey())).code).toBe(
      'invalid_transition',
    );

    const restored = await send(asha, 'POST', `${base}/restore`);
    expect(restored.json<Application>()).toMatchObject({ status: 'shortlisted', statusReason: null });
    expect(statusChanges(await eventsOf(asha, application.id))).toEqual([
      'none>shortlisted',
      'shortlisted>skipped',
      'skipped>shortlisted',
    ]);

    // Directly: a move the table does not list, and a stale version.
    const before = await eventsOf(asha, application.id);
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: asha.userId,
        to: 'submitting',
        reason: null,
        now: ctx.clock.now(),
      }),
    ).rejects.toMatchObject({
      code: 'invalid_transition',
      details: { from: 'shortlisted', to: 'submitting' },
    });
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: asha.userId,
        to: 'skipped',
        reason: null,
        now: ctx.clock.now(),
        expectedVersion: restored.json<Application>().version - 1,
      }),
    ).rejects.toMatchObject({ code: 'version_conflict' });
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: rohan.userId,
        to: 'skipped',
        reason: null,
        now: ctx.clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      transitionApplication(ctx.db, {
        applicationId: application.id,
        userId: asha.userId,
        to: 'skipped',
        reason: 'Not A Code!',
        now: ctx.clock.now(),
      }),
    ).rejects.toMatchObject({ code: 'internal_error' });
    expect(await eventsOf(asha, application.id)).toEqual(before);
    expect((await detail(asha, application.id)).version).toBe(restored.json<Application>().version);
  });

  it('restores only what was skipped, and prepares a merely discovered job by legal steps', async () => {
    const fresh = await createUser(ctx);
    const carol = await signInAs(ctx, fresh.subject);
    await onboardCandidate(ctx, carol.userId);
    const id = await insertApplication(ctx, carol.userId, jobId('se-1002'), 'discovered');
    // `discovered -> shortlisted` is a legal move, but it is not what "restore" means.
    const refused = await send(carol, 'POST', `/v1/applications/${id}/restore`);
    expect(errorOf(refused).code).toBe('invalid_transition');
    expect((await detail(carol, id)).status).toBe('discovered');

    expect((await prepare(carol, id)).status).toBe('needs_review');
    expect(statusChanges(await eventsOf(carol, id))).toEqual([
      'discovered>shortlisted',
      'shortlisted>needs_review',
    ]);
  });

  it('settles an unknown outcome by hand: received, not received, not received and try again', async () => {
    const received = await unknownOutcome('se-1008');
    expect(await detail(asha, received)).toMatchObject({
      status: 'unknown_outcome',
      bucket: 'needs_review',
      inFlight: true,
    });
    const one = await send(asha, 'POST', `/v1/applications/${received}/reconcile`, {
      resolution: 'confirmed_received',
    });
    expect(one.json<Application>()).toMatchObject({
      status: 'submitted_manual',
      bucket: 'manually_reported',
      submittedAt: null,
      mode: 'manual',
    });
    expect(one.json<Application>().manualReportedAt).not.toBeNull();
    expect((await get(asha, `/v1/applications/${received}/receipt`)).statusCode).toBe(404);
    expect((await eventsOf(asha, received)).at(-1)).toMatchObject({
      type: 'manual_reconciled',
      detail: { resolution: 'confirmed_received' },
    });
    // Their word is not the provider's: the attempt is not marked accepted.
    const [kept] = await ctx.db
      .select()
      .from(applicationAttempts)
      .where(eq(applicationAttempts.applicationId, received));
    expect(kept).toMatchObject({ status: 'unknown', errorCode: 'manual_confirmed_received' });

    const final = await unknownOutcome('se-1009');
    const two = await send(asha, 'POST', `/v1/applications/${final}/reconcile`, {
      resolution: 'not_received_final',
    });
    expect(two.json<Application>()).toMatchObject({
      status: 'failed_final',
      bucket: null,
      manualReportedAt: null,
    });
    const [closed] = await ctx.db
      .select()
      .from(applicationAttempts)
      .where(eq(applicationAttempts.applicationId, final));
    expect(closed).toMatchObject({ status: 'failed_transport', errorCode: 'manual_not_received' });
    expect(
      errorOf(
        await send(asha, 'POST', `/v1/applications/${final}/reconcile`, { resolution: 'not_received_retry' }),
      ).code,
    ).toBe('invalid_transition');
    // The candidate can reopen it by preparing a new draft.
    expect((await prepare(asha, final)).status).toBe('draft_ready');

    const retry = await unknownOutcome('se-1010');
    const three = await send(asha, 'POST', `/v1/applications/${retry}/reconcile`, {
      resolution: 'not_received_retry',
    });
    expect(three.json<Application>()).toMatchObject({
      status: 'draft_ready',
      bucket: 'ready',
      statusReason: null,
    });
    expect(statusChanges(await eventsOf(asha, retry)).slice(-4)).toEqual([
      'draft_ready>queued',
      'queued>submitting',
      'submitting>unknown_outcome',
      'unknown_outcome>draft_ready',
    ]);
  });

  it('cancels the pending item of a run when a queued application is skipped', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1009'))));
    const draft = row === undefined ? null : await currentDraft(ctx.db, row);
    if (row === undefined || draft === null || draft.cvAssetId === null) throw new Error('not prepared');
    expect(row.status).toBe('draft_ready');
    const now = ctx.clock.now();
    const expiresAt = new Date(now.getTime() + 3_600_000);
    const rules = {
      titles: [],
      locations: [],
      routeFilter: DEFAULT_PREFERENCES.routeFilter,
      weights: { ...DEFAULT_PREFERENCES.rankingWeights },
    };
    const [consent] = await ctx.db
      .insert(consentReceipts)
      .values({
        userId: asha.userId,
        kind: 'auto_run',
        scope: {
          kind: 'auto_run',
          applicationIds: [row.id],
          targets: [{ provider: 'sample_employer', tenant: TENANT, employer: 'Acme Networks' }],
          cvAssetId: draft.cvAssetId,
          perRunCap: 5,
          perDayCap: 10,
          expiresAt: expiresAt.toISOString(),
          rules,
          answerPolicy: [],
          text: 'Consent text of the test.',
        },
        textVersion: 'test',
        grantedAt: now,
        expiresAt,
        createdAt: now,
      })
      .returning({ id: consentReceipts.id });
    const [run] = await ctx.db
      .insert(autoRuns)
      .values({
        userId: asha.userId,
        consentReceiptId: consent?.id ?? '',
        status: 'active',
        perRunCap: 5,
        perDayCap: 10,
        cvAssetId: draft.cvAssetId,
        rulesSnapshot: rules,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: autoRuns.id });
    if (run === undefined) throw new Error('no run');
    await ctx.db
      .insert(autoRunItems)
      .values({ runId: run.id, applicationId: row.id, position: 0, createdAt: now, updatedAt: now });
    // As the run slice will queue it: the status, the run on the row and the run on the event.
    const queued = await transitionApplication(ctx.db, {
      applicationId: row.id,
      userId: asha.userId,
      to: 'queued',
      reason: null,
      now,
      runId: run.id,
      set: { runId: run.id, mode: 'auto' },
    });
    expect(queued).toMatchObject({ status: 'queued', runId: run.id, mode: 'auto', version: row.version + 1 });

    const skipped = await send(asha, 'POST', `/v1/applications/${row.id}/skip`);
    expect(skipped.json<Application>()).toMatchObject({ status: 'skipped', runId: run.id });
    const [item] = await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.applicationId, row.id));
    expect(item?.state).toBe('cancelled');
    const tail = (await eventsOf(asha, row.id)).slice(-3);
    expect(tail.map((event) => [event.type, event.runId, event.toStatus])).toEqual([
      ['status_changed', run.id, 'queued'],
      ['status_changed', null, 'skipped'],
      ['run_item_cancelled', run.id, null],
    ]);
    // A skipped application can never be picked up for sending.
    await expect(
      transitionApplication(ctx.db, {
        applicationId: row.id,
        userId: asha.userId,
        to: 'submitting',
        reason: null,
        now,
      }),
    ).rejects.toMatchObject({ code: 'invalid_transition' });
  });

  it('wrote exactly one status event for every change of every application', async () => {
    for (const user of [asha, rohan]) {
      const rows = await ctx.db.select().from(applications).where(eq(applications.userId, user.userId));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const events = await ctx.db
          .select()
          .from(applicationEvents)
          .where(
            and(eq(applicationEvents.applicationId, row.id), eq(applicationEvents.type, 'status_changed')),
          )
          .orderBy(applicationEvents.seq);
        // The chain starts at creation, each event starts where the previous one ended, and it ends at the row.
        expect(events[0]?.fromStatus ?? null).toBeNull();
        for (const [index, event] of events.entries()) {
          if (index > 0) expect(event.fromStatus).toBe(events[index - 1]?.toStatus);
          expect(event.userId).toBe(user.userId);
        }
        expect(events.at(-1)?.toStatus).toBe(row.status);
      }
    }
  });
});

describe('lists and feeds', () => {
  it('pages the event feed by sequence number', async () => {
    const [row] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1001'))));
    const base = `/v1/applications/${row?.id ?? ''}/events`;
    const all = await eventsOf(asha, row?.id ?? '');
    expect(all.length).toBeGreaterThan(4);
    expect(all.map((event) => event.seq)).toEqual([...all.map((event) => event.seq)].sort((a, b) => a - b));
    expect(all.every((event) => event.applicationId === row?.id)).toBe(true);

    const first = (await get(asha, `${base}?limit=2`)).json<ApplicationEventPage>();
    expect(first.items.map((event) => event.seq)).toEqual(all.slice(0, 2).map((event) => event.seq));
    expect(first.nextAfter).toBe(all[1]?.seq);
    const rest = (await get(asha, `${base}?after=${first.nextAfter}&limit=100`)).json<ApplicationEventPage>();
    expect(rest.items.map((event) => event.seq)).toEqual(all.slice(2).map((event) => event.seq));
    const empty = (await get(asha, `${base}?after=${rest.nextAfter}`)).json<ApplicationEventPage>();
    expect(empty).toEqual({ items: [], nextAfter: rest.nextAfter });
  });

  it('lists applications by bucket and status, page by page, most recently changed first', async () => {
    const mine = await ctx.db.select().from(applications).where(eq(applications.userId, asha.userId));
    const everything = (await get(asha, '/v1/applications?limit=100')).json<ApplicationPage>();
    expect(everything.nextCursor).toBeNull();
    expect(everything.items.map((item) => item.id).sort()).toEqual(mine.map((row) => row.id).sort());
    expect(everything.items.every((item) => item.job.id === item.jobId)).toBe(true);

    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/v1/applications?limit=3${cursor === null ? '' : `&cursor=${cursor}`}`;
      const page = (await get(asha, url)).json<ApplicationPage>();
      expect(page.items.length).toBeLessThanOrEqual(3);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(paged).toEqual(everything.items.map((item) => item.id));

    const ready = (await get(asha, '/v1/applications?bucket=ready&limit=100')).json<ApplicationPage>();
    expect(ready.items.length).toBeGreaterThan(0);
    expect(ready.items.every((item) => item.status === 'draft_ready' && item.bucket === 'ready')).toBe(true);
    const review = (
      await get(asha, '/v1/applications?bucket=needs_review&limit=100')
    ).json<ApplicationPage>();
    // se-1001 (form changed by the employer) and se-1006 (no pay basis stated).
    expect(review.items.map((item) => [item.status, item.statusReason]).sort()).toEqual([
      ['needs_review', 'basis_unspecified'],
      ['needs_review', 'sensitive_confirmation_required'],
    ]);
    const manual = (
      await get(asha, '/v1/applications?status=submitted_manual&limit=100')
    ).json<ApplicationPage>();
    expect(manual.items.length).toBe(2);
    const confirmed = (
      await get(asha, '/v1/applications?bucket=confirmed_submitted')
    ).json<ApplicationPage>();
    expect(confirmed.items.map((item) => item.status)).toEqual(['submitted']);
    // A status outside the bucket matches nothing.
    const none = (await get(asha, '/v1/applications?bucket=ready&status=submitted')).json<ApplicationPage>();
    expect(none).toEqual({ items: [], nextCursor: null });

    expect((await get(asha, '/v1/applications?cursor=bm90LWEtY3Vyc29y')).statusCode).toBe(400);
    expect((await get(asha, '/v1/applications?bucket=everything')).statusCode).toBe(400);
  });
});

describe("two candidates never see or change each other's applications", () => {
  it('answers not_found on every application route and changes nothing', async () => {
    const privateJob = await importJob(asha, {
      url: 'https://jobs.acme-networks.example/private/1',
      title: 'Network Engineer',
      company: 'Acme Networks',
    });
    const [target] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.canonicalJobId, jobId('se-1006'))));
    if (target === undefined) throw new Error('no application');
    const id = target.id;
    const eventsBefore = await eventsOf(asha, id);
    const draftsBefore = await ctx.db
      .select()
      .from(applicationDrafts)
      .where(eq(applicationDrafts.applicationId, id));

    const calls: Record<string, () => Promise<LightMyRequestResponse>> = {
      // The only way to name another user's data on create is their private job.
      applicationCreate: () =>
        send(rohan, 'POST', '/v1/applications', { jobId: privateJob.id }, idempotencyKey()),
      applicationGet: () => get(rohan, `/v1/applications/${id}`),
      applicationPrepareDraft: () => send(rohan, 'POST', `/v1/applications/${id}/draft`, {}),
      applicationAnswer: () => answer(rohan, id, 'expected_salary', { value: 1 }),
      applicationHandoff: () => send(rohan, 'POST', `/v1/applications/${id}/handoff`),
      applicationManualReport: () =>
        send(rohan, 'POST', `/v1/applications/${id}/manual-report`, undefined, idempotencyKey()),
      applicationSkip: () => send(rohan, 'POST', `/v1/applications/${id}/skip`),
      applicationRestore: () => send(rohan, 'POST', `/v1/applications/${id}/restore`),
      applicationReconcile: () =>
        send(rohan, 'POST', `/v1/applications/${id}/reconcile`, { resolution: 'confirmed_received' }),
      applicationEvents: () => get(rohan, `/v1/applications/${id}/events`),
      applicationReceipt: () => get(rohan, `/v1/applications/${id}/receipt`),
      applicationOutcome: () =>
        send(rohan, 'PUT', `/v1/applications/${id}/outcome`, { outcome: 'interview' }),
    };
    const applicationRoutes = ROUTE_LIST.map((route) => route.id).filter((routeId) =>
      routeId.startsWith('application'),
    );
    // The list and the batch name no application: they only ever act on the caller's own rows.
    expect([...Object.keys(calls), 'applicationList', 'applicationsPrepareBatch'].sort()).toEqual(
      [...applicationRoutes].sort(),
    );
    const batch = await send(rohan, 'POST', '/v1/applications/prepare-batch', { jobIds: [privateJob.id] });
    expect(batch.statusCode, batch.body).toBe(202);
    expect(batch.json<{ items: unknown[]; queued: number }>()).toEqual({
      items: [
        { jobId: privateJob.id, applicationId: null, status: null, preparing: false, error: 'not_found' },
      ],
      queued: 0,
    });
    for (const [routeId, call] of Object.entries(calls)) {
      const response = await call();
      expect(response.statusCode, routeId).toBe(404);
      expect(errorOf(response).code, routeId).toBe('not_found');
    }

    // The list is the one route without an id: it holds only the caller's own applications.
    const ashaIds = new Set(
      (await ctx.db.select().from(applications).where(eq(applications.userId, asha.userId))).map(
        (row) => row.id,
      ),
    );
    const rohanList = (await get(rohan, '/v1/applications?limit=100')).json<ApplicationPage>();
    expect(rohanList.items.length).toBeGreaterThan(0);
    expect(rohanList.items.some((item) => ashaIds.has(item.id))).toBe(false);

    // Nothing of Asha's moved, and the confirmed receipt of se-1007 is not served to Rohan either.
    const [after] = await ctx.db.select().from(applications).where(eq(applications.id, id));
    expect(after).toEqual(target);
    expect(await eventsOf(asha, id)).toEqual(eventsBefore);
    expect(
      await ctx.db.select().from(applicationDrafts).where(eq(applicationDrafts.applicationId, id)),
    ).toEqual(draftsBefore);
    const [confirmed] = await ctx.db
      .select()
      .from(applications)
      .where(and(eq(applications.userId, asha.userId), eq(applications.status, 'submitted')));
    expect((await get(rohan, `/v1/applications/${confirmed?.id ?? ''}/receipt`)).statusCode).toBe(404);
  });

  it('keeps answers, names and links out of the log', async () => {
    const log = t.logger.rawText();
    for (const secret of ['asha.verma@example.com', '+91 98765', '+91 90000', 'jobs/42', 'Asha Verma']) {
      expect(log, secret).not.toContain(secret);
    }
  });
});

describe('a posting the employer has closed', () => {
  it('cannot be prepared', async () => {
    // Last on purpose: the fixture job stays closed for the rest of the file.
    const application = await create(rohan, jobId('se-1010'));
    expect(t.servers.sampleEmployer.control.closeJob('se-1010')).toBe(true);
    const response = await send(rohan, 'POST', `/v1/applications/${application.id}/draft`, {});
    expect(response.statusCode).toBe(409);
    expect(errorOf(response)).toMatchObject({ code: 'job_expired', details: { reason: 'job_closed' } });
    expect(await detail(rohan, application.id)).toMatchObject({ status: 'shortlisted', draft: null });
  });
});
