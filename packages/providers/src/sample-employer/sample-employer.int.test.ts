import { FormSchemaSchema, PostingSchema, SubmitResultSchema, ReconcileResultSchema } from '@jaa/contracts';
import { assessUrl, parseLocation, sameReliableIdentity } from '@jaa/domain';
import {
  defaultFormRevision,
  ACME_DEMO_TENANT,
  SAMPLE_EMPLOYER_DEV_API_KEY,
  startSampleEmployer,
} from '@jaa/fixtures/sample-employer';
import type { SampleEmployer } from '@jaa/fixtures/sample-employer';
import { AppError, createTestLogger, FakeClock, sha256Hex } from '@jaa/platform';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createGreenhouseAdapter } from '../greenhouse/adapter';
import { sendJson, startScriptedServer } from '../http/testing/scripted-server';
import type { ScriptedServer } from '../http/testing/scripted-server';
import { startFeedHarness } from '../normalize/testing/feed-harness';
import type {
  BoardRef,
  JobRef,
  ProviderContext,
  ProviderEnvironment,
  ReconcileRequest,
  SubmitRequest,
  SubmitResult,
} from '../types';
import { createSampleEmployerAdapter } from './adapter';

const TENANT = 'acme-demo';
const NOW = '2026-12-06T08:00:00.000Z';
const CANDIDATE = { fullName: 'Asha Verma', email: 'asha.verma@example.com', phone: '+91 98765 43210' };
const CV_BYTES = new Uint8Array(Buffer.from('%PDF-1.7 synthetic CV of an invented person', 'utf8'));
const CV_SHA256 = sha256Hex(CV_BYTES);

let employer: SampleEmployer;
const clock = new FakeClock(NOW);
const logger = createTestLogger();
let keyCounter = 0;

function environmentFor(
  baseUrl: string | null,
  overrides: Partial<ProviderEnvironment> = {},
): ProviderEnvironment {
  return {
    env: 'test',
    feedsBaseUrl: null,
    sampleEmployerBaseUrl: baseUrl,
    sampleEmployerApiKey: SAMPLE_EMPLOYER_DEV_API_KEY,
    ...overrides,
  };
}

function contextFor(environment: ProviderEnvironment, signal?: AbortSignal): ProviderContext {
  return { clock, logger, environment, ...(signal === undefined ? {} : { signal }) };
}

const ctx = (overrides: Partial<ProviderEnvironment> = {}): ProviderContext =>
  contextFor(environmentFor(employer.url, overrides));

const jobRef = (sourceJobId: string): JobRef => ({
  provider: 'sample_employer',
  tenant: TENANT,
  sourceJobId,
});

const board: BoardRef = {
  id: null,
  provider: 'sample_employer',
  tenant: TENANT,
  companyName: 'Acme Networks',
  region: null,
  etag: null,
};

/** A fresh key in the product's format: `jaa-` plus 40 hex characters. */
function newKey(): string {
  keyCounter += 1;
  return `jaa-${sha256Hex(`sample-employer-test-${keyCounter}`).slice(0, 40)}`;
}

const adapter = () => createSampleEmployerAdapter();

async function currentRevision(sourceJobId: string): Promise<string> {
  const result = await adapter().readQuestions!(ctx(), jobRef(sourceJobId));
  if (result.status !== 'ok') throw new Error(`form not readable: ${JSON.stringify(result)}`);
  return result.form.revision;
}

/** A complete, valid application to the simple form of se-1002 (overridable). */
async function submitRequest(overrides: Partial<SubmitRequest> = {}): Promise<SubmitRequest> {
  const job = overrides.job ?? jobRef('se-1002');
  return {
    job,
    idempotencyKey: newKey(),
    formRevision: overrides.formRevision ?? (await currentRevision(job.sourceJobId)),
    answers: [
      { questionId: 'relocation', value: 'yes' },
      { questionId: 'expected_salary', value: 12_000 },
      { questionId: 'notice_period_days', value: 30 },
    ],
    candidate: CANDIDATE,
    resume: { filename: 'asha-verma-cv.pdf', sha256: CV_SHA256, bytes: CV_BYTES },
    timeoutMs: 5_000,
    ...overrides,
  };
}

const reconcileRequest = (request: SubmitRequest): ReconcileRequest => ({
  job: request.job,
  idempotencyKey: request.idempotencyKey,
  timeoutMs: 5_000,
});

function expectAccepted(result: SubmitResult): Extract<SubmitResult, { outcome: 'accepted' }> {
  if (result.outcome !== 'accepted') throw new Error(`expected accepted, got ${JSON.stringify(result)}`);
  return result;
}

beforeAll(async () => {
  employer = await startSampleEmployer({ now: () => clock.now() });
});
afterAll(async () => {
  await employer.close();
});
beforeEach(() => {
  employer.control.reset();
  clock.set(new Date(NOW));
  logger.clear();
});

describe('sample employer adapter: description', () => {
  it('declares every capability except profile writes and a one-entry host list', () => {
    const sample = adapter();
    expect(sample.id).toBe('sample_employer');
    expect(sample.capabilities).toEqual(['discover', 'readQuestions', 'submit', 'reconcile']);
    expect(sample.profileWrite).toBeUndefined();
    expect(sample.hosts(environmentFor(employer.url))).toEqual([`127.0.0.1:${employer.port}`]);
    expect(sample.hosts(environmentFor('https://jobs.example.org/fixtures/sample-employer/'))).toEqual([
      'jobs.example.org',
    ]);
  });
});

describe('sample employer adapter: discover', () => {
  it('lists the open jobs of the tenant as verified-route postings', async () => {
    const result = await adapter().discover!(ctx(), board);
    if (result.status !== 'ok') throw new Error(JSON.stringify(result));
    const open = ACME_DEMO_TENANT.jobs.filter((job) => job.status === 'open');
    expect(result.skipped).toBe(0);
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual(open.map((job) => job.id));
    expect(result.postings.map((posting) => posting.sourceJobId)).not.toContain('se-1005');
    for (const posting of result.postings) {
      expect(PostingSchema.safeParse(posting).success).toBe(true);
      expect(posting.provider).toBe('sample_employer');
      expect(posting.tenant).toBe(TENANT);
      expect(posting.company).toBe('Acme Networks');
      expect(posting.route).toEqual({
        type: 'native',
        evidence: { source: 'integration_verified', detail: expect.any(String) },
      });
      expect(posting.revision).toMatch(/^[0-9a-f]{64}$/);
      expect(assessUrl(posting.originalUrl, { allowLoopbackHttp: true }).ok).toBe(true);
      expect(posting.originalUrl).toBe(`${employer.url}/careers/${TENANT}/jobs/${posting.sourceJobId}`);
      expect(posting.applyUrl).toBe(`${posting.originalUrl}/apply`);
    }
    const first = result.postings.find((posting) => posting.sourceJobId === 'se-1001')!;
    expect(first).toMatchObject({
      title: 'Network Engineer',
      requisitionId: 'REQ-1042',
      workMode: 'onsite',
      employmentType: 'full_time',
    });
    expect(first.locationText).toContain('Dubai');
    expect(first.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(first.descriptionText.length).toBeGreaterThan(20);
    const paid = result.postings.find((posting) => posting.compensation !== null);
    expect(paid?.compensation).toMatchObject({ currency: 'AED', period: 'month' });
  });

  it('produces postings the domain can place and merge with the same vacancy on another board', async () => {
    const result = await adapter().discover!(ctx(), board);
    if (result.status !== 'ok') throw new Error(JSON.stringify(result));
    const sample = result.postings.find((posting) => posting.sourceJobId === 'se-1001')!;
    expect(parseLocation(sample.locationText ?? '')).toMatchObject({ city: 'Dubai', country: 'AE' });
    const abuDhabi = result.postings.find((posting) => posting.sourceJobId === 'se-1003')!;
    expect(parseLocation(abuDhabi.locationText ?? '')).toMatchObject({ city: 'Abu Dhabi', country: 'AE' });

    const feeds = await startFeedHarness();
    try {
      const listing = await createGreenhouseAdapter({ sleep: feeds.sleep }).discover!(
        feeds.ctx,
        feeds.board('greenhouse', 'acmenetworks'),
      );
      if (listing.status !== 'ok') throw new Error(JSON.stringify(listing));
      const twin = listing.postings.find((posting) => posting.requisitionId === 'REQ-1042')!;
      expect(twin.provider).toBe('greenhouse');
      expect(sameReliableIdentity(sample, twin)).toBe(true);
      // Only that one vacancy is shared: no other sample-employer job merges with the board.
      for (const other of result.postings.filter((posting) => posting.sourceJobId !== 'se-1001')) {
        expect(listing.postings.some((posting) => sameReliableIdentity(other, posting))).toBe(false);
      }
    } finally {
      await feeds.close();
    }
  });

  it('gives the same revision for an unchanged job and drops a job once it is closed', async () => {
    const sample = adapter();
    const before = await sample.discover!(ctx(), board);
    employer.control.closeJob('se-1002');
    const after = await sample.discover!(ctx(), board);
    if (before.status !== 'ok' || after.status !== 'ok') throw new Error('listing failed');
    const revision = (list: typeof before, id: string) =>
      list.postings.find((posting) => posting.sourceJobId === id)?.revision;
    expect(revision(after, 'se-1003')).toBe(revision(before, 'se-1003'));
    expect(revision(before, 'se-1002')).toBeDefined();
    expect(revision(after, 'se-1002')).toBeUndefined();
  });

  it('reports an unknown tenant, a wrong provider and an unusable tenant id without guessing', async () => {
    const sample = adapter();
    expect(await sample.discover!(ctx(), { ...board, tenant: 'no-such-tenant' })).toMatchObject({
      status: 'error',
      code: 'not_found',
    });
    const listingsBefore = employer.control.stats().listings;
    expect(await sample.discover!(ctx(), { ...board, provider: 'greenhouse' })).toMatchObject({
      status: 'error',
      code: 'blocked',
      detail: 'wrong_provider',
    });
    expect(await sample.discover!(ctx(), { ...board, tenant: '../acme-demo' })).toMatchObject({
      status: 'error',
      code: 'blocked',
      detail: 'invalid_board_token',
    });
    expect(employer.control.stats().listings).toBe(listingsBefore);
  });
});

describe('sample employer adapter: readQuestions', () => {
  it('returns the form with the provider revision and the time of the read', async () => {
    const result = await adapter().readQuestions!(ctx(), jobRef('se-1001'));
    if (result.status !== 'ok') throw new Error(JSON.stringify(result));
    expect(FormSchemaSchema.safeParse(result.form).success).toBe(true);
    const seeded = ACME_DEMO_TENANT.jobs.find((job) => job.id === 'se-1001')!;
    expect(result.form).toMatchObject({
      provider: 'sample_employer',
      tenant: TENANT,
      sourceJobId: 'se-1001',
      revision: defaultFormRevision(seeded.questions),
      fetchedAt: NOW,
    });
    expect(result.form.questions.map((question) => question.id)).toEqual(
      seeded.questions.map((question) => question.id),
    );
    const sponsorship = result.form.questions.find((question) => question.id === 'sponsorship_required');
    expect(sponsorship?.sensitivity).toBe('sponsorship_attestation');
    const salary = result.form.questions.find((question) => question.id === 'expected_salary');
    expect(salary?.unit).toMatchObject({
      currency: 'AED',
      period: 'month',
      basis: 'gross',
      component: 'base',
    });
  });

  it('maps a closed job, an unknown job, a revoked key and a wrong key', async () => {
    const sample = adapter();
    expect(await sample.readQuestions!(ctx(), jobRef('se-1005'))).toMatchObject({
      status: 'error',
      code: 'job_closed',
    });
    expect(await sample.readQuestions!(ctx(), jobRef('se-9999'))).toMatchObject({
      status: 'error',
      code: 'not_found',
    });
    expect(
      await sample.readQuestions!(
        ctx({ sampleEmployerApiKey: 'another-key-of-16-chars-or-more' }),
        jobRef('se-1002'),
      ),
    ).toEqual({ status: 'error', code: 'unauthorized', detail: 'http_401:invalid_key' });
    employer.control.revokeKey();
    expect(await sample.readQuestions!(ctx(), jobRef('se-1002'))).toEqual({
      status: 'error',
      code: 'unauthorized',
      detail: 'http_403:grant_revoked',
    });
  });

  it('refuses locally when no key is configured or the job reference is unusable', async () => {
    const before = employer.control.stats().formReads;
    expect(await adapter().readQuestions!(ctx({ sampleEmployerApiKey: null }), jobRef('se-1002'))).toEqual({
      status: 'error',
      code: 'unauthorized',
      detail: 'api_key_not_configured',
    });
    expect(await adapter().readQuestions!(ctx(), jobRef('se-1002/../se-1001'))).toMatchObject({
      status: 'error',
      code: 'not_found',
      detail: 'invalid_job_id',
    });
    expect(employer.control.stats().formReads).toBe(before);
  });
});

describe('sample employer adapter: submit against the service', () => {
  it('accepted: only with the acceptance signal, and the receipt holds ids and the time only', async () => {
    const request = await submitRequest();
    clock.set(new Date('2026-12-06T08:05:00.000Z'));
    const result = await adapter().submit!(ctx(), request);
    const { receipt } = expectAccepted(result);
    expect(SubmitResultSchema.safeParse(result).success).toBe(true);
    expect(receipt.providerReceiptId).toMatch(/^rcpt_[0-9a-f]{24}$/);
    expect(receipt.acceptedAt).toBe('2026-12-06T08:05:00.000Z');
    expect(receipt.summary).toEqual({
      tenant: TENANT,
      sourceJobId: 'se-1002',
      applicationId: expect.stringMatching(/^app_[0-9a-f]{24}$/),
    });
    const stats = employer.control.stats();
    expect(stats.totalPosts).toBe(1);
    expect(stats.acceptedTotal).toBe(1);
    expect(stats.acceptedByKey[request.idempotencyKey]).toBe(1);
    const [stored] = employer.control.applications();
    expect(stored).toMatchObject({
      jobId: 'se-1002',
      idempotencyKey: request.idempotencyKey,
      formRevision: request.formRevision,
      resumeSha256: CV_SHA256,
      resumeBytes: CV_BYTES.byteLength,
    });
    expect(stored?.receipt.id).toBe(receipt.providerReceiptId);
    // The contact questions are answered from `candidate`, the CV question from `resume`.
    expect([...(stored?.questionIds ?? [])].sort()).toEqual(
      ['email', 'expected_salary', 'full_name', 'notice_period_days', 'phone', 'relocation', 'resume'].sort(),
    );
  });

  it('idempotent replay: the same key returns the same receipt and creates nothing new', async () => {
    const request = await submitRequest();
    const sample = adapter();
    const first = expectAccepted(await sample.submit!(ctx(), request));
    clock.advance(60_000);
    const second = expectAccepted(await sample.submit!(ctx(), request));
    expect(second.receipt).toEqual(first.receipt);
    // Even after the form changed and the job closed, the original receipt comes back.
    employer.control.setFormRevision('se-1002', 'rev-2');
    employer.control.closeJob('se-1002');
    const third = expectAccepted(await sample.submit!(ctx(), request));
    expect(third.receipt).toEqual(first.receipt);
    const stats = employer.control.stats();
    expect(stats).toMatchObject({ totalPosts: 3, acceptedTotal: 1, replays: 2 });
    expect(stats.acceptedByKey[request.idempotencyKey]).toBe(1);
  });

  it('ambiguous / no_acceptance_signal: a 200 without the signal is not an acceptance', async () => {
    const request = await submitRequest();
    employer.control.failNext('accept_without_signal');
    const result = await adapter().submit!(ctx(), request);
    expect(result).toEqual({
      outcome: 'ambiguous',
      reason: 'no_acceptance_signal',
      detail: 'http_200:status_not_accepted',
    });
    expect(employer.control.stats().totalPosts).toBe(1);
    // The provider did accept it: reconciliation finds the one application.
    const reconciled = await adapter().reconcile!(ctx(), reconcileRequest(request));
    expect(reconciled).toMatchObject({ status: 'accepted' });
    expect(employer.control.stats().acceptedByKey[request.idempotencyKey]).toBe(1);
  });

  it('ambiguous / timeout: no answer after the request was written, and no second send', async () => {
    const request = await submitRequest({ timeoutMs: 250 });
    employer.control.failNext('timeout_after_accept');
    const result = await adapter().submit!(ctx(), request);
    expect(result).toMatchObject({ outcome: 'ambiguous', reason: 'timeout' });
    expect(employer.control.stats().totalPosts).toBe(1);
    const reconciled = await adapter().reconcile!(ctx(), reconcileRequest(request));
    if (reconciled.status !== 'accepted') throw new Error(JSON.stringify(reconciled));
    expect(ReconcileResultSchema.safeParse(reconciled).success).toBe(true);
    expect(reconciled.receipt.providerReceiptId).toBe(employer.control.applications()[0]?.receipt.id);
    expect(reconciled.receipt.summary).toMatchObject({ tenant: TENANT, sourceJobId: 'se-1002' });
    expect(employer.control.stats().acceptedTotal).toBe(1);
  });

  it('ambiguous / connection_lost: the connection is cut after the request was written', async () => {
    const request = await submitRequest();
    employer.control.failNext('drop_connection_before_processing');
    const result = await adapter().submit!(ctx(), request);
    expect(result).toMatchObject({ outcome: 'ambiguous', reason: 'connection_lost' });
    expect(employer.control.stats().totalPosts).toBe(1);
    expect(await adapter().reconcile!(ctx(), reconcileRequest(request))).toEqual({ status: 'not_found' });
    expect(employer.control.stats().acceptedTotal).toBe(0);
  });

  it('rejected / other (retryable): the service states that nothing was processed, and is not asked twice', async () => {
    const request = await submitRequest();
    employer.control.failNext('http_500');
    expect(await adapter().submit!(ctx(), request)).toEqual({
      outcome: 'rejected',
      code: 'other',
      retryable: true,
      detail: 'http_500:internal_error',
    });
    expect(employer.control.stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 0 });
    expect(await adapter().reconcile!(ctx(), reconcileRequest(request))).toEqual({ status: 'not_found' });
  });

  it('rejected / rate_limited (retryable) with the advertised wait in the detail', async () => {
    const request = await submitRequest();
    employer.control.failNext('rate_limited', { retryAfterSeconds: 45 });
    expect(await adapter().submit!(ctx(), request)).toEqual({
      outcome: 'rejected',
      code: 'rate_limited',
      retryable: true,
      detail: 'http_429:rate_limited retry_after_seconds=45',
    });
    expect(employer.control.stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 0 });
  });

  it('rejected / form_changed when the form revision moved on', async () => {
    const request = await submitRequest();
    employer.control.setFormRevision('se-1002', 'rev-2');
    expect(await adapter().submit!(ctx(), request)).toEqual({
      outcome: 'rejected',
      code: 'form_changed',
      retryable: false,
      detail: 'http_409:form_revision_mismatch',
    });
    expect(await currentRevision('se-1002')).toBe('rev-2');
    expect(employer.control.stats().acceptedTotal).toBe(0);
  });

  it('rejected / job_closed for a job closed after the draft and for the seeded closed job', async () => {
    const request = await submitRequest();
    employer.control.closeJob('se-1002');
    expect(await adapter().submit!(ctx(), request)).toEqual({
      outcome: 'rejected',
      code: 'job_closed',
      retryable: false,
      detail: 'http_410:job_closed',
    });
    const seededClosed = await submitRequest({ job: jobRef('se-1005'), formRevision: 'r-anything' });
    expect(await adapter().submit!(ctx(), seededClosed)).toMatchObject({
      outcome: 'rejected',
      code: 'job_closed',
    });
    expect(employer.control.stats().acceptedTotal).toBe(0);
  });

  it('rejected / unauthorized for a revoked key (403) and a wrong key (401)', async () => {
    const request = await submitRequest();
    expect(
      await adapter().submit!(ctx({ sampleEmployerApiKey: 'another-key-of-16-chars-or-more' }), request),
    ).toEqual({
      outcome: 'rejected',
      code: 'unauthorized',
      retryable: false,
      detail: 'http_401:invalid_key',
    });
    employer.control.revokeKey();
    expect(await adapter().submit!(ctx(), request)).toEqual({
      outcome: 'rejected',
      code: 'unauthorized',
      retryable: false,
      detail: 'http_403:grant_revoked',
    });
    expect(await adapter().reconcile!(ctx(), reconcileRequest(request))).toEqual({
      status: 'unavailable',
      detail: 'http_403:grant_revoked',
    });
    // The listing needs no key, so discovery is unaffected.
    expect(await adapter().discover!(ctx(), board)).toMatchObject({ status: 'ok' });
    expect(employer.control.stats().acceptedTotal).toBe(0);
  });

  it('rejected / validation_failed names the fields and codes, never the values', async () => {
    const request = await submitRequest({
      answers: [
        { questionId: 'relocation', value: 'maybe-later' },
        { questionId: 'expected_salary', value: '12000 confidential' },
      ],
    });
    const result = await adapter().submit!(ctx(), request);
    if (result.outcome !== 'rejected') throw new Error(JSON.stringify(result));
    expect(result).toMatchObject({ code: 'validation_failed', retryable: false });
    expect(result.detail).toMatch(/^http_422:validation_failed /);
    expect(result.detail).toMatch(/answers\.relocation=[a-z_]+/);
    expect(result.detail).toMatch(/answers\.expected_salary=[a-z_]+/);
    expect(result.detail).toMatch(/answers\.notice_period_days=required/);
    expect(result.detail).not.toContain('maybe-later');
    expect(result.detail).not.toContain('confidential');
    expect(employer.control.stats().acceptedTotal).toBe(0);
  });

  it('a candidate without a phone number is sent as it is and refused by the service', async () => {
    const request = await submitRequest({ candidate: { ...CANDIDATE, phone: null } });
    const result = await adapter().submit!(ctx(), request);
    expect(result).toMatchObject({ outcome: 'rejected', code: 'validation_failed' });
    expect(result.outcome === 'rejected' ? result.detail : '').toContain('candidate.phone=');
  });

  it('not_sent: local refusals never reach the service', async () => {
    const valid = await submitRequest();
    const sample = adapter();
    const cases: [string, SubmitRequest][] = [
      ['invalid_idempotency_key', { ...valid, idempotencyKey: 'short' }],
      ['invalid_idempotency_key', { ...valid, idempotencyKey: `${valid.idempotencyKey}\r\nx-evil: 1` }],
      ['resume_hash_mismatch', { ...valid, resume: { ...valid.resume, sha256: 'a'.repeat(64) } }],
      ['resume_empty', { ...valid, resume: { ...valid.resume, bytes: new Uint8Array() } }],
      ['invalid_job_id', { ...valid, job: jobRef('se-1002/../../x') }],
      ['invalid_tenant', { ...valid, job: { ...valid.job, tenant: 'acme demo' } }],
      ['wrong_provider', { ...valid, job: { ...valid.job, provider: 'greenhouse' } }],
      ['form_revision_missing', { ...valid, formRevision: '' }],
    ];
    for (const [detail, request] of cases) {
      expect(await sample.submit!(ctx(), request)).toEqual({ outcome: 'not_sent', detail });
    }
    expect(employer.control.stats().totalPosts).toBe(0);
  });

  it('not_sent: aborted before the attempt, and a connection that is refused', async () => {
    const valid = await submitRequest();
    const aborted = AbortSignal.abort();
    expect(await adapter().submit!(contextFor(environmentFor(employer.url), aborted), valid)).toMatchObject({
      outcome: 'not_sent',
    });
    expect(employer.control.stats().totalPosts).toBe(0);

    // A port nothing listens on: the connection is refused before a request line can be written.
    const gone = await startSampleEmployer();
    const goneUrl = gone.url;
    await gone.close();
    const result = await adapter().submit!(contextFor(environmentFor(goneUrl)), valid);
    expect(result).toMatchObject({ outcome: 'not_sent' });
    expect(result.outcome === 'not_sent' ? result.detail : '').toContain('ECONNREFUSED');
  });

  it('no key configured: refused locally as unauthorized, nothing is sent', async () => {
    const request = await submitRequest();
    expect(await adapter().submit!(ctx({ sampleEmployerApiKey: null }), request)).toEqual({
      outcome: 'rejected',
      code: 'unauthorized',
      retryable: false,
      detail: 'api_key_not_configured',
    });
    expect(
      await adapter().reconcile!(ctx({ sampleEmployerApiKey: null }), reconcileRequest(request)),
    ).toEqual({
      status: 'unavailable',
      detail: 'api_key_not_configured',
    });
    expect(employer.control.stats()).toMatchObject({ totalPosts: 0, lookups: 0 });
  });

  it('writes no personal data, key or file content to the log', async () => {
    const request = await submitRequest();
    expectAccepted(await adapter().submit!(ctx(), request));
    employer.control.failNext('http_500');
    await adapter().submit!(ctx(), await submitRequest());
    await adapter().reconcile!(ctx(), reconcileRequest(request));
    const text = logger.rawText();
    expect(text).toContain('sample employer submit accepted');
    for (const secret of [
      CANDIDATE.fullName,
      'Asha',
      CANDIDATE.email,
      '98765',
      SAMPLE_EMPLOYER_DEV_API_KEY,
      request.idempotencyKey,
      Buffer.from(CV_BYTES).toString('base64'),
      'asha-verma-cv.pdf',
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('sample employer adapter: reconcile', () => {
  it('accepted with the original receipt, not_found for an unknown key, unavailable when the lookup is down', async () => {
    const request = await submitRequest();
    const sample = adapter();
    const submitted = expectAccepted(await sample.submit!(ctx(), request));
    const found = await sample.reconcile!(ctx(), reconcileRequest(request));
    expect(found).toEqual({ status: 'accepted', receipt: submitted.receipt });

    expect(
      await sample.reconcile!(ctx(), { job: request.job, idempotencyKey: newKey(), timeoutMs: 5_000 }),
    ).toEqual({ status: 'not_found' });

    employer.control.disableReconcile();
    const lookupsBefore = employer.control.stats().lookups;
    expect(await sample.reconcile!(ctx(), reconcileRequest(request))).toEqual({
      status: 'unavailable',
      detail: 'http_503:unavailable',
    });
    // One lookup: the worker, not the transport, decides when to ask again.
    expect(employer.control.stats().lookups).toBe(lookupsBefore + 1);
  });

  it('never answers not_found for a lookup it could not make', async () => {
    const request = await submitRequest();
    const sample = adapter();
    expect(
      await sample.reconcile!(ctx(), { ...reconcileRequest(request), idempotencyKey: 'bad key' }),
    ).toEqual({ status: 'unavailable', detail: 'invalid_idempotency_key' });
    expect(
      await sample.reconcile!(ctx(), { ...reconcileRequest(request), job: jobRef('../se-1002') }),
    ).toEqual({ status: 'unavailable', detail: 'invalid_job_id' });
    const gone = await startSampleEmployer();
    const goneUrl = gone.url;
    await gone.close();
    expect(
      await sample.reconcile!(contextFor(environmentFor(goneUrl)), reconcileRequest(request)),
    ).toMatchObject({ status: 'unavailable' });
  });
});

describe('sample employer adapter: what is sent, and answers the service never gives', () => {
  let server: ScriptedServer;
  let respond: Parameters<typeof startScriptedServer>[0];
  beforeAll(async () => {
    server = await startScriptedServer((hit, res, index) => respond(hit, res, index));
  });
  afterAll(async () => {
    await server.close();
  });
  beforeEach(() => {
    server.hits.length = 0;
  });

  const scriptedCtx = (): ProviderContext => contextFor(environmentFor(`${server.url}/sample-employer`));
  const fixedRequest = (): SubmitRequest => ({
    job: jobRef('se-1002'),
    idempotencyKey: newKey(),
    formRevision: 'r-3f6c0a91b2d4',
    answers: [
      { questionId: 'relocation', value: 'yes' },
      { questionId: 'expected_salary', value: 12_000 },
    ],
    candidate: CANDIDATE,
    resume: { filename: 'asha-verma-cv.pdf', sha256: CV_SHA256.toUpperCase(), bytes: CV_BYTES },
    timeoutMs: 5_000,
  });

  it('sends one POST with the Idempotency-Key header, the bearer key and the documented body', async () => {
    respond = (_hit, res) =>
      sendJson(res, 201, {
        status: 'accepted',
        receipt: { id: 'rcpt_1', acceptedAt: '2026-12-06T07:59:58Z' },
        applicationId: 'app_1',
        echoedByMistake: CANDIDATE,
      });
    const request = fixedRequest();
    const result = expectAccepted(await adapter().submit!(scriptedCtx(), request));
    // Only ids and the time are kept, whatever else the answer carries.
    expect(result.receipt).toEqual({
      providerReceiptId: 'rcpt_1',
      acceptedAt: '2026-12-06T07:59:58.000Z',
      summary: { tenant: TENANT, sourceJobId: 'se-1002', applicationId: 'app_1' },
    });
    expect(server.hits).toHaveLength(1);
    const [hit] = server.hits;
    expect(hit?.method).toBe('POST');
    expect(hit?.url).toBe('/sample-employer/api/v1/tenants/acme-demo/jobs/se-1002/applications');
    expect(hit?.headers['idempotency-key']).toBe(request.idempotencyKey);
    expect(hit?.headers.authorization).toBe(`Bearer ${SAMPLE_EMPLOYER_DEV_API_KEY}`);
    expect(hit?.headers['content-type']).toBe('application/json');
    expect(hit?.headers.cookie).toBeUndefined();
    expect(JSON.parse(hit?.body ?? '')).toEqual({
      formRevision: 'r-3f6c0a91b2d4',
      answers: [
        { questionId: 'relocation', value: 'yes' },
        { questionId: 'expected_salary', value: 12_000 },
      ],
      candidate: CANDIDATE,
      resume: {
        filename: 'asha-verma-cv.pdf',
        sha256: CV_SHA256,
        contentBase64: Buffer.from(CV_BYTES).toString('base64'),
      },
    });
  });

  it('does not send the tenant key with the public listing, and sends it with form and lookup', async () => {
    respond = (hit, res) => {
      if (hit.url.endsWith('/jobs')) sendJson(res, 200, { jobs: [], generatedAt: NOW });
      else sendJson(res, 404, { error: 'not_found' });
    };
    const sample = adapter();
    expect(await sample.discover!(scriptedCtx(), board)).toMatchObject({ status: 'ok', postings: [] });
    await sample.readQuestions!(scriptedCtx(), jobRef('se-1002'));
    const key = newKey();
    await sample.reconcile!(scriptedCtx(), { job: jobRef('se-1002'), idempotencyKey: key, timeoutMs: 5_000 });
    expect(server.hits.map((hit) => [hit.method, hit.url, hit.headers.authorization])).toEqual([
      ['GET', '/sample-employer/api/v1/tenants/acme-demo/jobs', undefined],
      [
        'GET',
        '/sample-employer/api/v1/tenants/acme-demo/jobs/se-1002/form',
        `Bearer ${SAMPLE_EMPLOYER_DEV_API_KEY}`,
      ],
      [
        'GET',
        `/sample-employer/api/v1/tenants/acme-demo/applications/by-idempotency-key/${key}`,
        `Bearer ${SAMPLE_EMPLOYER_DEV_API_KEY}`,
      ],
    ]);
  });

  it.each([
    ['a body that is not JSON', 200, 'Thank you!', 'malformed_response', 'http_200:invalid_json'],
    [
      'an HTML page',
      200,
      '<html><body>Accepted</body></html>',
      'malformed_response',
      'http_200:invalid_json',
    ],
    [
      'truncated JSON',
      201,
      '{"status":"accepted","receipt":{"id":"rc',
      'malformed_response',
      'http_201:invalid_json',
    ],
    ['JSON that is not an object', 200, '["accepted"]', 'malformed_response', 'http_200:unexpected_shape'],
    [
      'a receipt id that is not a string',
      201,
      '{"status":"accepted","receipt":{"id":42}}',
      'malformed_response',
      'http_201:invalid_receipt_id',
    ],
    ['a bare 2xx with an empty body', 200, '', 'no_acceptance_signal', 'http_200:empty_body'],
    ['an empty object', 201, '{}', 'no_acceptance_signal', 'http_201:status_not_accepted'],
    [
      '"accepted" without a receipt',
      201,
      '{"status":"accepted"}',
      'no_acceptance_signal',
      'http_201:receipt_id_missing',
    ],
    [
      '"accepted" with an empty receipt id',
      201,
      '{"status":"accepted","receipt":{"id":""}}',
      'no_acceptance_signal',
      'http_201:receipt_id_missing',
    ],
    [
      'a receipt without the status',
      200,
      '{"receipt":{"id":"rcpt_1"}}',
      'no_acceptance_signal',
      'http_200:status_not_accepted',
    ],
    [
      'a different status word',
      200,
      '{"status":"ok","receipt":{"id":"rcpt_1"}}',
      'no_acceptance_signal',
      'http_200:status_not_accepted',
    ],
  ])('ambiguous for %s', async (_name, status, body, reason, detail) => {
    respond = (_hit, res) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body);
    };
    expect(await adapter().submit!(scriptedCtx(), fixedRequest())).toEqual({
      outcome: 'ambiguous',
      reason,
      detail,
    });
    expect(server.hits).toHaveLength(1);
  });

  it('ambiguous for a gateway error and for a redirect: something in between answered, not the service', async () => {
    respond = (_hit, res) => {
      res.writeHead(502, { 'content-type': 'text/html' });
      res.end('<h1>Bad gateway</h1>');
    };
    expect(await adapter().submit!(scriptedCtx(), fixedRequest())).toEqual({
      outcome: 'ambiguous',
      reason: 'no_acceptance_signal',
      detail: 'http_502',
    });
    respond = (_hit, res) => {
      res.writeHead(307, { location: `${server.url}/elsewhere` });
      res.end();
    };
    expect(await adapter().submit!(scriptedCtx(), fixedRequest())).toMatchObject({
      outcome: 'ambiguous',
      reason: 'no_acceptance_signal',
    });
    // Neither the redirect nor the 502 was followed or repeated.
    expect(server.hits).toHaveLength(2);
  });

  it('maps the remaining refusals without retrying', async () => {
    const table: [number, unknown, Partial<Extract<SubmitResult, { outcome: 'rejected' }>>][] = [
      [400, { error: 'invalid_json' }, { code: 'other', retryable: false, detail: 'http_400:invalid_json' }],
      [404, { error: 'not_found' }, { code: 'other', retryable: false, detail: 'http_404:not_found' }],
      [409, { error: 'something_else' }, { code: 'other', retryable: false }],
      [413, { error: 'payload_too_large', maxBytes: 1 }, { code: 'other', retryable: false }],
      [503, { error: 'unavailable' }, { code: 'other', retryable: true, detail: 'http_503:unavailable' }],
      [
        429,
        { error: 'rate_limited', retryAfterSeconds: 7 },
        { code: 'rate_limited', retryable: true, detail: 'http_429:rate_limited retry_after_seconds=7' },
      ],
    ];
    for (const [status, body, expected] of table) {
      server.hits.length = 0;
      respond = (_hit, res) => sendJson(res, status, body);
      expect(await adapter().submit!(scriptedCtx(), fixedRequest())).toMatchObject({
        outcome: 'rejected',
        ...expected,
      });
      expect(server.hits).toHaveLength(1);
    }
  });

  it('uses its own clock when an accepted answer states no usable time', async () => {
    respond = (_hit, res) =>
      sendJson(res, 201, { status: 'accepted', receipt: { id: 'rcpt_2', acceptedAt: 'soon' } });
    const result = expectAccepted(await adapter().submit!(scriptedCtx(), fixedRequest()));
    expect(result.receipt).toEqual({
      providerReceiptId: 'rcpt_2',
      acceptedAt: NOW,
      summary: { tenant: TENANT, sourceJobId: 'se-1002' },
    });
  });

  it('reconcile: only the documented 404 means not_found; anything unreadable is unavailable', async () => {
    const request: ReconcileRequest = { job: jobRef('se-1002'), idempotencyKey: newKey(), timeoutMs: 5_000 };
    const answers: [number, string, unknown][] = [
      [404, '<h1>Not found</h1>', { status: 'unavailable', detail: 'http_404:unrecognised_answer' }],
      [404, '{"error":"no_route"}', { status: 'unavailable', detail: 'http_404:unrecognised_answer' }],
      [404, '{"error":"not_found"}', { status: 'not_found' }],
      [200, '{"message":"ok"}', { status: 'unavailable', detail: 'http_200:status_not_accepted' }],
      [200, 'not json', { status: 'unavailable', detail: 'http_200:invalid_json' }],
      [500, '{"error":"internal_error"}', { status: 'unavailable', detail: 'http_500:internal_error' }],
      [
        200,
        '{"status":"accepted","receipt":{"id":"rcpt_9","acceptedAt":"2026-12-01T10:00:00.000Z"},"applicationId":"app_9"}',
        {
          status: 'accepted',
          receipt: {
            providerReceiptId: 'rcpt_9',
            acceptedAt: '2026-12-01T10:00:00.000Z',
            summary: { tenant: TENANT, sourceJobId: 'se-1002', applicationId: 'app_9' },
          },
        },
      ],
    ];
    for (const [status, body, expected] of answers) {
      server.hits.length = 0;
      respond = (_hit, res) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(body);
      };
      expect(await adapter().reconcile!(scriptedCtx(), request)).toEqual(expected);
      expect(server.hits).toHaveLength(1);
    }
  });

  it('readQuestions: refuses a form for another job, repeated question ids and a wrong shape', async () => {
    const question = {
      id: 'full_name',
      label: 'Full name',
      required: true,
      type: 'text',
      sensitivity: 'none',
    };
    const answers: [unknown, string][] = [
      [{ jobId: 'se-1003', formRevision: 'r-1', questions: [question] }, 'job_id_mismatch'],
      [{ jobId: 'se-1002', formRevision: 'r-1', questions: [question, question] }, 'duplicate_question_id'],
      [{ jobId: 'se-1002', formRevision: '', questions: [question] }, 'unexpected_shape'],
      [
        { jobId: 'se-1002', formRevision: 'r-1', questions: [{ ...question, type: 'signature' }] },
        'unexpected_shape',
      ],
      [{ jobId: 'se-1002', formRevision: 'r-1' }, 'unexpected_shape'],
    ];
    for (const [body, detail] of answers) {
      respond = (_hit, res) => sendJson(res, 200, body);
      expect(await adapter().readQuestions!(scriptedCtx(), jobRef('se-1002'))).toEqual({
        status: 'error',
        code: 'invalid_response',
        detail,
      });
    }
    respond = (_hit, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html></html>');
    };
    expect(await adapter().readQuestions!(scriptedCtx(), jobRef('se-1002'))).toMatchObject({
      status: 'error',
      code: 'invalid_response',
    });
  });

  it('discover: skips entries it cannot represent and leaves closed jobs out without counting them', async () => {
    const job = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      requisitionId: `REQ-${id}`,
      title: 'Network Engineer',
      company: 'Acme Networks',
      location: 'Dubai, UAE',
      workMode: 'onsite',
      employmentType: 'full_time',
      description: 'Plain text.',
      postedAt: '2026-11-20T06:00:00.000Z',
      updatedAt: '2026-11-20T06:00:00.000Z',
      jobUrl: `${server.url}/sample-employer/careers/acme-demo/jobs/${id}`,
      applyUrl: `${server.url}/sample-employer/careers/acme-demo/jobs/${id}/apply`,
      status: 'open',
      ...extra,
    });
    respond = (_hit, res) =>
      sendJson(res, 200, {
        jobs: [
          job('a-1'),
          job('a-2', { status: 'closed' }),
          job('a-3', { status: 'paused' }),
          job('a-4', { jobUrl: 'javascript:alert(1)' }),
          job('a-5', {
            applyUrl: 'http://203.0.113.9/apply',
            workMode: 'on the moon',
            compensation: { min: 9, max: 5, currency: 'AED', period: 'month' },
          }),
          job('a-6', { title: '   ' }),
          { id: 'a-7' },
          job('a-1', { title: 'A repeated id' }),
        ],
        generatedAt: NOW,
      });
    const result = await adapter().discover!(scriptedCtx(), board);
    if (result.status !== 'ok') throw new Error(JSON.stringify(result));
    expect(result.postings.map((posting) => posting.sourceJobId)).toEqual(['a-1', 'a-5']);
    expect(result.skipped).toBe(4);
    const odd = result.postings.find((posting) => posting.sourceJobId === 'a-5');
    expect(odd).toMatchObject({ applyUrl: null, workMode: null, compensation: null });
    // The route says how an application is made (through the integration), not where the human page is.
    expect(odd?.route.evidence.source).toBe('integration_verified');
  });
});

describe('sample employer adapter: absent in production', () => {
  it('every method refuses before any request, in production and without a configured address', async () => {
    const request = await submitRequest();
    employer.control.reset();
    const sample = adapter();
    const refused: ProviderEnvironment[] = [
      environmentFor(employer.url, { env: 'production' }),
      environmentFor(null),
      environmentFor(null, { env: 'production' }),
    ];
    for (const environment of refused) {
      const context = contextFor(environment);
      expect(() => sample.hosts(environment)).toThrow(AppError);
      const calls = [
        () => sample.discover!(context, board),
        () => sample.readQuestions!(context, request.job),
        () => sample.submit!(context, request),
        () => sample.reconcile!(context, reconcileRequest(request)),
      ];
      for (const call of calls) {
        await expect(call()).rejects.toMatchObject({ name: 'AppError', code: 'feature_disabled' });
      }
    }
    expect(employer.control.stats()).toMatchObject({ totalPosts: 0, listings: 0, formReads: 0, lookups: 0 });
  });

  it('refuses an address that is not a plain http(s) URL', () => {
    const sample = adapter();
    for (const address of [
      'not a url',
      'ftp://127.0.0.1/x',
      'http://user:pw@127.0.0.1:1/x',
      'http://127.0.0.1:1/x?y=1',
    ]) {
      expect(() => sample.hosts(environmentFor(address))).toThrow(AppError);
    }
  });
});
