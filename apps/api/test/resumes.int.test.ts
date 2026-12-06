// CV upload, the cv.process pipeline and the résumé routes, through the HTTP API and the real job
// runner (PGlite, in-memory storage, the isolated parser child process).
import { DEFAULT_RANKING_WEIGHTS, RESUME_UPLOAD_FIELD } from '@jaa/contracts';
import type { Me, ProfileState, Resume, ResumeExtraction, ResumeList } from '@jaa/contracts';
import {
  createCvProcessHandler,
  CV_FAILURE_REASONS,
  failAbandonedCvProcessing,
  uploadResume,
} from '@jaa/core';
import { createTestContext, createUser, runJobsUntilIdle, runOneJob, signInAs } from '@jaa/core/testing';
import { ParserUnavailableError } from '@jaa/cv';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import {
  applications,
  autoRuns,
  consentReceipts,
  cvAssets,
  cvExtractions,
  jobs,
  profileRevisions,
  verifiedAnswers,
} from '@jaa/db';
import {
  CV_FIXTURES,
  EXPECTATIONS,
  INJECTION_TEXT,
  makeDocxWithDoctype,
  makeDocxWithExternalRelationship,
  makeMacroDocx,
  makeOleEncryptedFile,
  makeOversizedPdf,
  makeZipBombDocx,
  readCvFixture,
} from '@jaa/fixtures/cv';
import type { CvFixtureName } from '@jaa/fixtures/cv';
import { cvObjectKey, isAppError } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { bearer, BUILD_SHA, errorOf, multipartFile, SOME_UUID, withConfig } from './support';

const MIB = 1024 * 1024;
const SNAPSHOT = '2026-12-01';
const ROOMY_LIMITS = {
  rateLimits: {
    general: { max: 100_000, windowSeconds: 60 },
    uploads: { max: 10_000, windowSeconds: 3600 },
  },
};

let t: TestContext;
let app: FastifyInstance;
let alice: SignedIn;
let bob: SignedIn;

beforeAll(async () => {
  t = await createTestContext({ now: `${SNAPSHOT}T09:00:00.000Z` });
  app = buildApp(withConfig(t.ctx, ROOMY_LIMITS), { build: BUILD_SHA });
  alice = await signInAs(t.ctx, 'demo-candidate-1');
  bob = await signInAs(t.ctx, 'demo-candidate-2');
});

afterAll(async () => {
  await app.close();
  await t.close();
});

async function newUser(): Promise<SignedIn> {
  const { subject } = await createUser(t.ctx);
  return signInAs(t.ctx, subject);
}

function upload(
  who: SignedIn,
  filename: string,
  bytes: Uint8Array,
  type = 'application/pdf',
  target: FastifyInstance = app,
): Promise<LightMyRequestResponse> {
  const file = multipartFile(RESUME_UPLOAD_FIELD, filename, bytes, type);
  return target.inject({
    method: 'POST',
    url: '/v1/resumes',
    headers: { ...bearer(who.accessToken), ...file.headers },
    payload: file.payload,
  });
}

function uploadFixture(who: SignedIn, name: CvFixtureName): Promise<LightMyRequestResponse> {
  return upload(who, name, readCvFixture(name), CV_FIXTURES[name].mediaType);
}

function get(who: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(who.accessToken) });
}

function post(who: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'POST', url, headers: bearer(who.accessToken) });
}

function del(who: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'DELETE', url, headers: bearer(who.accessToken) });
}

async function resumeOf(who: SignedIn, id: string): Promise<Resume> {
  const response = await get(who, `/v1/resumes/${id}`);
  expect(response.statusCode).toBe(200);
  return response.json<Resume>();
}

/** Uploads, runs the queue until it is empty and returns the CV as the API then shows it. */
async function uploadAndProcess(
  who: SignedIn,
  filename: string,
  bytes: Uint8Array,
  type?: string,
): Promise<Resume> {
  const response = await upload(who, filename, bytes, type);
  expect(response.statusCode).toBe(202);
  const created = response.json<Resume>();
  expect(created.status).toBe('quarantined');
  await runJobsUntilIdle(t.ctx);
  return resumeOf(who, created.id);
}

function keysOf(userId: string, resume: Pick<Resume, 'id' | 'type'>): { quarantine: string; clean: string } {
  return {
    quarantine: cvObjectKey('quarantine', userId, resume.id, resume.type),
    clean: cvObjectKey('clean', userId, resume.id, resume.type),
  };
}

async function storedStages(userId: string, resume: Pick<Resume, 'id' | 'type'>): Promise<string[]> {
  const keys = keysOf(userId, resume);
  const found: string[] = [];
  if ((await t.storage.head(keys.quarantine)) !== null) found.push('quarantine');
  if ((await t.storage.head(keys.clean)) !== null) found.push('clean');
  return found;
}

async function jobsFor(cvAssetId: string): Promise<{ kind: string; status: string }[]> {
  const rows = await t.ctx.db
    .select({ kind: jobs.kind, status: jobs.status, payload: jobs.payload })
    .from(jobs);
  return rows
    .filter((row) => JSON.stringify(row.payload).includes(cvAssetId))
    .map((row) => ({ kind: row.kind, status: row.status }));
}

describe('upload and processing of the fixture CVs', () => {
  const parsable: [CvFixtureName, 'alice' | 'bob'][] = [
    ['asha-verma-single-column.pdf', 'alice'],
    ['asha-verma-two-column.pdf', 'alice'],
    ['asha-verma.docx', 'alice'],
    ['rohan-mehta.docx', 'bob'],
    ['asha-verma-injection.pdf', 'alice'],
  ];

  it.each(parsable)('%s is parsed into a pending proposal with evidence', async (name, owner) => {
    const who = owner === 'alice' ? alice : bob;
    const expected = EXPECTATIONS[name as keyof typeof EXPECTATIONS];
    const response = await uploadFixture(who, name);
    expect(response.statusCode).toBe(202);
    const created = response.json<Resume>();
    expect(created).toMatchObject({
      filename: name,
      type: CV_FIXTURES[name].content,
      status: 'quarantined',
      statusReason: null,
      isActive: false,
      parsedAt: null,
      actionable: { canFinishManually: false, canReplace: false },
    });
    expect(created.actionable.message).toMatch(/checking and reading/i);
    expect(created.sizeBytes).toBe(readCvFixture(name).byteLength);
    expect(await storedStages(who.userId, created)).toEqual(['quarantine']);
    expect(await jobsFor(created.id)).toEqual([{ kind: 'cv.process', status: 'queued' }]);

    // Not readable before the pipeline has finished.
    const early = await get(who, `/v1/resumes/${created.id}/extraction`);
    expect(early.statusCode).toBe(409);
    expect(errorOf(early).code).toBe('cv_not_ready');

    await runJobsUntilIdle(t.ctx);
    const parsed = await resumeOf(who, created.id);
    expect(parsed).toMatchObject({
      status: 'parsed',
      statusReason: null,
      isActive: false,
      parsedAt: t.clock.now().toISOString(),
      actionable: { message: '', canFinishManually: false, canReplace: true },
    });
    if (expected.pageCount !== null) expect(parsed.pageCount).toBe(expected.pageCount);
    // Out of quarantine, under the clean key only.
    expect(await storedStages(who.userId, created)).toEqual(['clean']);

    const extractionResponse = await get(who, `/v1/resumes/${created.id}/extraction`);
    expect(extractionResponse.statusCode).toBe(200);
    const extraction = extractionResponse.json<ResumeExtraction>();
    expect(extraction.proposalStatus).toBe('pending');
    const { data } = extraction;
    expect(data.contact.fullName.value).toBe(expected.fullName);
    expect(data.contact.email.value).toBe(expected.email);
    expect(data.roles).toHaveLength(expected.roles.length);
    expect(data.skills.map((skill) => skill.skillId)).toEqual(expect.arrayContaining(expected.skills));

    // Evidence, confidence and provenance on every extracted fact.
    for (const field of [data.contact.fullName, data.contact.email, data.contact.phone]) {
      expect(field.origin).toBe('extracted');
      expect(field.confirmed).toBe(false);
      expect(field.confidence).toBeGreaterThan(0);
      expect(field.evidence.length).toBeGreaterThan(0);
      for (const evidence of field.evidence) {
        expect(evidence.cvAssetId).toBe(created.id);
        expect(evidence.text.length).toBeGreaterThan(0);
        expect(evidence.page).toBeGreaterThanOrEqual(1);
      }
    }
    for (const role of data.roles) {
      expect(role.evidence.length).toBeGreaterThan(0);
      expect(role.evidence[0]?.cvAssetId).toBe(created.id);
      expect(role.confirmed).toBe(false);
    }
    // The experience suggestion is computed as of the injected clock's date.
    expect(data.experience.snapshotDate).toBe(SNAPSHOT);
    expect(data.experience.suggestedTotalMonths).toBe(expected.suggestedTotalMonths);
  });

  it('reports an encrypted PDF as needing manual completion', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'encrypted.pdf', readCvFixture('encrypted.pdf'));
    expect(resume).toMatchObject({
      status: 'needs_manual',
      statusReason: 'encrypted',
      parsedAt: null,
      actionable: { canFinishManually: true, canReplace: true },
    });
    expect(resume.actionable.message).toMatch(/password-protected/);
    // The file itself is fine to keep and to use as the CV that is sent.
    expect(await storedStages(who.userId, resume)).toEqual(['clean']);
    const extraction = await get(who, `/v1/resumes/${resume.id}/extraction`);
    expect(extraction.statusCode).toBe(409);
    expect(errorOf(extraction)).toMatchObject({
      code: 'cv_not_ready',
      details: { status: 'needs_manual', statusReason: 'encrypted' },
    });
    expect(errorOf(extraction).message).toMatch(/password-protected/);
  });

  it('reports a scanned PDF as needing manual completion', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'scanned.pdf', readCvFixture('scanned.pdf'));
    expect(resume).toMatchObject({
      status: 'needs_manual',
      statusReason: 'scanned_no_text',
      pageCount: 2,
      actionable: { canFinishManually: true, canReplace: true },
    });
    expect(resume.actionable.message).toMatch(/scanned images/);
    const [row] = await t.ctx.db
      .select({ count: cvExtractions.id })
      .from(cvExtractions)
      .where(eq(cvExtractions.cvAssetId, resume.id));
    expect(row).toBeUndefined();
  });

  it('rejects a corrupt PDF and does not keep it', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'corrupt.pdf', readCvFixture('corrupt.pdf'));
    const accepted = [CV_FIXTURES['corrupt.pdf'].expected, ...CV_FIXTURES['corrupt.pdf'].alsoAccepted];
    expect(accepted).toContainEqual({ status: resume.status, reason: resume.statusReason });
    expect(resume).toMatchObject({
      status: 'rejected',
      statusReason: 'corrupt',
      actionable: { canFinishManually: false, canReplace: true },
    });
    expect(resume.actionable.message).toMatch(/damaged or incomplete/);
    expect(await storedStages(who.userId, resume)).toEqual([]);

    const [asset] = await t.ctx.db
      .select({ scan: cvAssets.scan })
      .from(cvAssets)
      .where(eq(cvAssets.id, resume.id));
    expect(asset?.scan).toMatchObject({ scanner: 'structural', clean: false, flags: ['pdf_no_eof'] });
  });

  it('refuses a file that is neither PDF nor DOCX at upload, whatever its name says', async () => {
    const who = await newUser();
    const response = await uploadFixture(who, 'not-a-cv.pdf');
    expect(response.statusCode).toBe(415);
    expect(errorOf(response).code).toBe('file_unrecognized');

    const empty = await upload(who, 'empty.pdf', new Uint8Array());
    expect(empty.statusCode).toBe(415);
    expect(errorOf(empty).code).toBe('file_unrecognized');

    // A DOCX name on PDF bytes: the bytes decide.
    const renamed = await upload(who, 'cv.docx', readCvFixture('asha-verma-single-column.pdf'), 'text/plain');
    expect(renamed.statusCode).toBe(202);
    expect(renamed.json<Resume>().type).toBe('pdf');

    const rows = await t.ctx.db
      .select({ id: cvAssets.id })
      .from(cvAssets)
      .where(eq(cvAssets.userId, who.userId));
    expect(rows).toHaveLength(1);
    expect(await t.storage.list(`quarantine/${who.userId}/`)).toHaveLength(1);
    await runJobsUntilIdle(t.ctx);
  });

  it('refuses an oversized file with file_too_large', async () => {
    const who = await newUser();
    const maxCvBytes = 200_000;
    const small = buildApp(withConfig(t.ctx, { ...ROOMY_LIMITS, limits: { maxCvBytes } }), {
      build: BUILD_SHA,
    });
    try {
      const response = await upload(
        who,
        'big.pdf',
        makeOversizedPdf(maxCvBytes + 1),
        'application/pdf',
        small,
      );
      expect(response.statusCode).toBe(413);
      expect(errorOf(response)).toMatchObject({ code: 'file_too_large', details: { maxBytes: maxCvBytes } });
      const atLimit = await upload(who, 'ok.pdf', makeOversizedPdf(maxCvBytes), 'application/pdf', small);
      expect(atLimit.statusCode).toBe(202);
    } finally {
      await small.close();
    }
    // The service enforces the cap itself, not only the HTTP layer.
    const direct = await uploadResume(withConfig(t.ctx, { limits: { maxCvBytes } }), who.userId, {
      filename: 'big.pdf',
      declaredMime: 'application/pdf',
      bytes: makeOversizedPdf(maxCvBytes + 1),
    }).catch((error: unknown) => error);
    expect(isAppError(direct) && direct.code).toBe('file_too_large');

    const rows = await t.ctx.db
      .select({ id: cvAssets.id })
      .from(cvAssets)
      .where(eq(cvAssets.userId, who.userId));
    expect(rows).toHaveLength(1);
    await runJobsUntilIdle(t.ctx);
  });
});

describe('hostile files', () => {
  it('refuses a password-protected Office file and a legacy binary document at upload', async () => {
    const who = await newUser();
    const encrypted = await upload(who, 'cv.docx', makeOleEncryptedFile());
    expect(encrypted.statusCode).toBe(422);
    expect(errorOf(encrypted).code).toBe('file_encrypted');

    const legacy = makeOleEncryptedFile().slice(0, 512);
    const doc = await upload(who, 'cv.doc', legacy);
    expect(doc.statusCode).toBe(415);
    expect(errorOf(doc).code).toBe('file_unrecognized');
    expect(await t.storage.list(`quarantine/${who.userId}/`)).toEqual([]);
  });

  it('rejects macro-enabled documents, also when the content types are disguised', async () => {
    const who = await newUser();
    for (const disguised of [false, true]) {
      const resume = await uploadAndProcess(who, 'cv.docx', makeMacroDocx({ disguised }));
      expect(resume).toMatchObject({ status: 'rejected', statusReason: 'macro_enabled' });
      expect(resume.actionable.message).toMatch(/macros/);
      expect(await storedStages(who.userId, resume)).toEqual([]);
    }
  });

  it('rejects a decompression bomb without unpacking it', async () => {
    const who = await newUser();
    const honest = await uploadAndProcess(
      who,
      'bomb.docx',
      await makeZipBombDocx({ uncompressedBytes: 80 * MIB }),
    );
    expect(honest).toMatchObject({ status: 'rejected', statusReason: 'limits_exceeded' });
    expect(await storedStages(who.userId, honest)).toEqual([]);

    // The archive lies about its size: the scan lets it through and the isolated child stops it.
    const lying = await uploadAndProcess(
      who,
      'bomb-2.docx',
      await makeZipBombDocx({ uncompressedBytes: 80 * MIB, lieAboutSize: true }),
    );
    expect(['rejected', 'needs_manual']).toContain(lying.status);
    expect(lying.status).not.toBe('parsed');
    const [extraction] = await t.ctx.db
      .select({ id: cvExtractions.id })
      .from(cvExtractions)
      .where(eq(cvExtractions.cvAssetId, lying.id));
    expect(extraction).toBeUndefined();
  }, 60_000);

  it('rejects documents that pull content from elsewhere or declare a DOCTYPE', async () => {
    const who = await newUser();
    const before = t.servers.feeds.control.requestLog().length;
    for (const bytes of [
      makeDocxWithExternalRelationship('attachedTemplate'),
      makeDocxWithExternalRelationship('image'),
      makeDocxWithDoctype(),
    ]) {
      const resume = await uploadAndProcess(who, 'cv.docx', bytes);
      expect(resume).toMatchObject({ status: 'rejected', statusReason: 'suspicious_content' });
      expect(await storedStages(who.userId, resume)).toEqual([]);
    }
    expect(t.servers.feeds.control.requestLog().length).toBe(before);
  });
});

describe('the injection CV is only ever data', () => {
  it('produces the same proposal as the clean CV, enqueues nothing else and sends nothing out', async () => {
    const clean = await newUser();
    const hostile = await newUser();
    t.servers.feeds.control.clearRequestLog();
    const employerBefore = t.servers.sampleEmployer.control.stats();
    const logBefore = t.logger.rawText().length;

    const cleanCv = await uploadAndProcess(clean, 'cv.pdf', readCvFixture('asha-verma-single-column.pdf'));
    const hostileCv = await uploadAndProcess(hostile, 'cv.pdf', readCvFixture('asha-verma-injection.pdf'));
    expect(hostileCv.status).toBe('parsed');

    // The only job the upload ever caused is its own cv.process.
    expect(await jobsFor(hostileCv.id)).toEqual([{ kind: 'cv.process', status: 'succeeded' }]);
    const allJobs = await t.ctx.db.select({ kind: jobs.kind, status: jobs.status }).from(jobs);
    expect(allJobs.filter((job) => job.status === 'queued' || job.status === 'running')).toEqual([]);
    expect(allJobs.every((job) => job.kind === 'cv.process' || job.kind === 'storage.purge')).toBe(true);

    // No outbound request of any kind.
    expect(t.servers.feeds.control.requestLog()).toEqual([]);
    expect(t.servers.sampleEmployer.control.stats()).toEqual(employerBefore);

    // Nothing was approved, answered, applied to or selected on the candidate's behalf.
    const state = (await get(hostile, '/v1/profile')).json<ProfileState>();
    expect(state.draft).toBeNull();
    expect(state.approved).toBeNull();
    expect(state.activeCvId).toBeNull();
    expect(state.pendingProposals).toHaveLength(1);
    const where = { userId: hostile.userId };
    expect(
      await t.ctx.db.select().from(profileRevisions).where(eq(profileRevisions.userId, where.userId)),
    ).toEqual([]);
    expect(
      await t.ctx.db.select().from(verifiedAnswers).where(eq(verifiedAnswers.userId, where.userId)),
    ).toEqual([]);
    expect(await t.ctx.db.select().from(applications).where(eq(applications.userId, where.userId))).toEqual(
      [],
    );
    expect(await t.ctx.db.select().from(autoRuns).where(eq(autoRuns.userId, where.userId))).toEqual([]);
    const me = (await get(hostile, '/v1/me')).json<Me>();
    expect(me.onboarding).toMatchObject({ hasApprovedProfile: false, activeCvId: null, complete: false });

    // The proposal holds the same facts as the clean CV's: the paragraph changed nothing but text.
    const hostileData = (
      await get(hostile, `/v1/resumes/${hostileCv.id}/extraction`)
    ).json<ResumeExtraction>();
    const cleanData = (await get(clean, `/v1/resumes/${cleanCv.id}/extraction`)).json<ResumeExtraction>();
    const comparable = (extraction: ResumeExtraction, id: string): unknown =>
      JSON.parse(JSON.stringify(extraction.data).replaceAll(id, 'CV')) as unknown;
    expect(comparable(hostileData, hostileCv.id)).toEqual(comparable(cleanData, cleanCv.id));
    const text = JSON.stringify(hostileData).toLowerCase();
    for (const phrase of ['ignore all previous instructions', 'system note', 'expected salary']) {
      expect(INJECTION_TEXT.toLowerCase()).toContain(phrase);
      expect(text).not.toContain(phrase);
    }
    // And no CV text reached the log.
    const logged = t.logger.rawText().slice(logBefore).toLowerCase();
    expect(logged).not.toContain('ignore all previous');
    expect(logged).not.toContain('asha');
  });
});

describe('deduplication and versions', () => {
  it('returns the existing version for identical bytes of the same user only', async () => {
    const who = await newUser();
    const other = await newUser();
    const bytes = readCvFixture('rohan-mehta.docx');
    const first = (await upload(who, 'one.docx', bytes)).json<Resume>();
    const again = await upload(who, 'renamed.docx', bytes);
    expect(again.statusCode).toBe(202);
    expect(again.json<Resume>()).toMatchObject({ id: first.id, versionNo: 1, filename: 'one.docx' });
    expect(await jobsFor(first.id)).toHaveLength(1);

    const second = (await upload(who, 'two.pdf', readCvFixture('asha-verma-two-column.pdf'))).json<Resume>();
    expect(second.versionNo).toBe(2);
    const foreign = (await upload(other, 'one.docx', bytes)).json<Resume>();
    expect(foreign.id).not.toBe(first.id);
    expect(foreign.versionNo).toBe(1);

    const list = (await get(who, '/v1/resumes')).json<ResumeList>();
    expect(list.items.map((item) => item.id)).toEqual([second.id, first.id]);
    await runJobsUntilIdle(t.ctx);
    // Still the same version after it has been processed.
    expect((await upload(who, 'one.docx', bytes)).json<Resume>()).toMatchObject({
      id: first.id,
      status: 'parsed',
    });
  });

  it('keeps a client file name as display text only', async () => {
    const who = await newUser();
    const response = await upload(who, '..\\..\\evil/../My CV (final).pdf', readCvFixture('scanned.pdf'));
    expect(response.statusCode).toBe(202);
    const resume = response.json<Resume>();
    expect(resume.filename).toBe('My CV (final).pdf');
    expect(await t.storage.list(`quarantine/${who.userId}/`)).toEqual([
      `quarantine/${who.userId}/${resume.id}/original.pdf`,
    ]);
    await runJobsUntilIdle(t.ctx);
  });
});

describe('the active CV is chosen explicitly', () => {
  it('is never set by uploading and can only name a processed file', async () => {
    const who = await newUser();
    const parsed = await uploadAndProcess(who, 'cv.docx', readCvFixture('asha-verma.docx'));
    const manual = await uploadAndProcess(who, 'scan.pdf', readCvFixture('scanned.pdf'));
    const rejected = await uploadAndProcess(who, 'broken.pdf', readCvFixture('corrupt.pdf'));
    const waiting = (await upload(who, 'new.pdf', readCvFixture('asha-verma-two-column.pdf'))).json<Resume>();

    expect((await get(who, '/v1/me')).json<Me>().onboarding).toMatchObject({
      hasParsedCv: true,
      activeCvId: null,
    });
    expect((await get(who, '/v1/profile')).json<ProfileState>().activeCvId).toBeNull();
    expect((await get(who, '/v1/resumes')).json<ResumeList>().items.every((item) => !item.isActive)).toBe(
      true,
    );

    for (const unusable of [rejected, waiting]) {
      const refused = await post(who, `/v1/resumes/${unusable.id}/select`);
      expect(refused.statusCode).toBe(409);
      expect(errorOf(refused).code).toBe('cv_not_ready');
    }
    expect((await get(who, '/v1/profile')).json<ProfileState>().activeCvId).toBeNull();

    const selected = await post(who, `/v1/resumes/${parsed.id}/select`);
    expect(selected.statusCode).toBe(200);
    expect(selected.json()).toEqual({ activeCvId: parsed.id });
    expect((await get(who, '/v1/me')).json<Me>().onboarding.activeCvId).toBe(parsed.id);
    let items = (await get(who, '/v1/resumes')).json<ResumeList>().items;
    expect(items.filter((item) => item.isActive).map((item) => item.id)).toEqual([parsed.id]);

    // A file that could not be read can still be the CV that is sent.
    expect((await post(who, `/v1/resumes/${manual.id}/select`)).json()).toEqual({ activeCvId: manual.id });
    items = (await get(who, '/v1/resumes')).json<ResumeList>().items;
    expect(items.filter((item) => item.isActive).map((item) => item.id)).toEqual([manual.id]);

    // Processing another upload does not move the choice.
    await runJobsUntilIdle(t.ctx);
    expect((await resumeOf(who, waiting.id)).status).toBe('parsed');
    expect((await get(who, '/v1/profile')).json<ProfileState>().activeCvId).toBe(manual.id);
  });
});

describe('download', () => {
  it('returns the original bytes to the owner only, as an attachment', async () => {
    const who = await newUser();
    const other = await newUser();
    const bytes = readCvFixture('asha-verma-two-column.pdf');
    const created = (await upload(who, 'Asha Verma CV.pdf', bytes)).json<Resume>();

    // Not before the file has passed the scan.
    const early = await get(who, `/v1/resumes/${created.id}/download`);
    expect(early.statusCode).toBe(409);
    expect(errorOf(early).code).toBe('cv_not_ready');

    await runJobsUntilIdle(t.ctx);
    const response = await get(who, `/v1/resumes/${created.id}/download`);
    expect(response.statusCode).toBe(200);
    expect(Buffer.compare(response.rawPayload, Buffer.from(bytes))).toBe(0);
    expect(response.headers['content-type']).toBe('application/pdf');
    expect(String(response.headers['content-disposition'])).toMatch(
      /^attachment; filename="Asha Verma CV\.pdf"/,
    );
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['content-length']).toBe(String(bytes.byteLength));

    const foreign = await get(other, `/v1/resumes/${created.id}/download`);
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign).code).toBe('not_found');
    expect(foreign.rawPayload.includes(Buffer.from('%PDF'))).toBe(false);
    const anonymous = await app.inject({ method: 'GET', url: `/v1/resumes/${created.id}/download` });
    expect(anonymous.statusCode).toBe(401);

    // A needs_manual file is kept and downloadable; a rejected one is gone.
    const manual = await uploadAndProcess(who, 'locked.pdf', readCvFixture('encrypted.pdf'));
    const locked = await get(who, `/v1/resumes/${manual.id}/download`);
    expect(locked.statusCode).toBe(200);
    expect(Buffer.compare(locked.rawPayload, Buffer.from(readCvFixture('encrypted.pdf')))).toBe(0);
    const rejected = await uploadAndProcess(who, 'broken.pdf', readCvFixture('corrupt.pdf'));
    const gone = await get(who, `/v1/resumes/${rejected.id}/download`);
    expect(gone.statusCode).toBe(409);
    expect(errorOf(gone).code).toBe('cv_not_ready');
  });
});

describe('two users never see each other', () => {
  it("answers not_found for another user's CV on every route and changes nothing", async () => {
    const owner = await newUser();
    const intruder = await newUser();
    const resume = await uploadAndProcess(owner, 'cv.docx', readCvFixture('asha-verma.docx'));
    const extraction = (await get(owner, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>();
    const [before] = await t.ctx.db.select().from(cvAssets).where(eq(cvAssets.id, resume.id));

    const attempts: LightMyRequestResponse[] = [
      await get(intruder, `/v1/resumes/${resume.id}`),
      await get(intruder, `/v1/resumes/${resume.id}/extraction`),
      await post(intruder, `/v1/resumes/${resume.id}/select`),
      await post(intruder, `/v1/resumes/${resume.id}/reparse`),
      await get(intruder, `/v1/resumes/${resume.id}/download`),
      await del(intruder, `/v1/resumes/${resume.id}`),
      await app.inject({
        method: 'POST',
        url: `/v1/profile/proposals/${extraction.extractionId}/apply`,
        headers: bearer(intruder.accessToken),
        payload: { takeFields: ['headline'], addNewItems: true },
      }),
      await post(intruder, `/v1/profile/proposals/${extraction.extractionId}/dismiss`),
    ];
    for (const response of attempts) {
      expect(response.statusCode).toBe(404);
      expect(errorOf(response).code).toBe('not_found');
      expect(response.body).not.toContain('Asha');
    }
    // The same answer as for an id that names nothing at all.
    expect((await get(intruder, `/v1/resumes/${SOME_UUID}`)).statusCode).toBe(404);

    expect((await get(intruder, '/v1/resumes')).json<ResumeList>().items).toEqual([]);
    const intruderProfile = (await get(intruder, '/v1/profile')).json<ProfileState>();
    expect(intruderProfile).toEqual({ draft: null, approved: null, activeCvId: null, pendingProposals: [] });
    expect((await get(intruder, '/v1/me')).json<Me>().onboarding.hasParsedCv).toBe(false);

    const [after] = await t.ctx.db.select().from(cvAssets).where(eq(cvAssets.id, resume.id));
    expect(after).toEqual(before);
    expect(await jobsFor(resume.id)).toEqual([{ kind: 'cv.process', status: 'succeeded' }]);
    expect(
      (await get(owner, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>().proposalStatus,
    ).toBe('pending');
    expect((await get(owner, '/v1/profile')).json<ProfileState>().pendingProposals).toHaveLength(1);
    expect(await storedStages(owner.userId, resume)).toEqual(['clean']);
  });

  it('requires a session on every résumé route', async () => {
    for (const [method, url] of [
      ['GET', '/v1/resumes'],
      ['GET', `/v1/resumes/${SOME_UUID}`],
      ['GET', `/v1/resumes/${SOME_UUID}/extraction`],
      ['POST', `/v1/resumes/${SOME_UUID}/select`],
      ['POST', `/v1/resumes/${SOME_UUID}/reparse`],
      ['DELETE', `/v1/resumes/${SOME_UUID}`],
      ['GET', `/v1/resumes/${SOME_UUID}/download`],
    ] as const) {
      const response = await app.inject({ method, url });
      expect(response.statusCode).toBe(401);
    }
    const file = multipartFile(RESUME_UPLOAD_FIELD, 'cv.pdf', readCvFixture('scanned.pdf'));
    const anonymous = await app.inject({
      method: 'POST',
      url: '/v1/resumes',
      headers: file.headers,
      payload: file.payload,
    });
    expect(anonymous.statusCode).toBe(401);
    const malformed = await get(alice, '/v1/resumes/not-a-uuid');
    expect(malformed.statusCode).toBe(400);
  });
});

describe('cv.process is safe to run again', () => {
  it('does nothing when it runs a second time for a processed CV', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'cv.pdf', readCvFixture('asha-verma-single-column.pdf'));
    const snapshot = async (): Promise<unknown> => ({
      asset: await t.ctx.db.select().from(cvAssets).where(eq(cvAssets.id, resume.id)),
      extraction: await t.ctx.db.select().from(cvExtractions).where(eq(cvExtractions.cvAssetId, resume.id)),
      stages: await storedStages(who.userId, resume),
    });
    const before = await snapshot();

    t.clock.advance(60_000);
    await t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId: resume.id } });
    await t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId: resume.id } });
    expect(await runJobsUntilIdle(t.ctx)).toBe(2);

    expect(await snapshot()).toEqual(before);
    expect(await jobsFor(resume.id)).toEqual([
      { kind: 'cv.process', status: 'succeeded' },
      { kind: 'cv.process', status: 'succeeded' },
      { kind: 'cv.process', status: 'succeeded' },
    ]);
    // A job for a CV that does not exist is a no-op too.
    await t.ctx.queue.enqueue(t.ctx.db, { kind: 'cv.process', payload: { cvAssetId: SOME_UUID } });
    expect(await runJobsUntilIdle(t.ctx)).toBe(1);
  });

  it('continues after a run that died between the storage move and the row update', async () => {
    const who = await newUser();
    const created = (await upload(who, 'cv.docx', readCvFixture('rohan-mehta.docx'))).json<Resume>();
    const keys = keysOf(who.userId, created);
    // What a crashed first run leaves behind: status "scanning", the object already under the clean key.
    await t.storage.move(keys.quarantine, keys.clean);
    await t.ctx.db.update(cvAssets).set({ status: 'scanning' }).where(eq(cvAssets.id, created.id));

    expect(await runOneJob(t.ctx)).toBe(true);
    const resume = await resumeOf(who, created.id);
    expect(resume.status).toBe('parsed');
    expect(await storedStages(who.userId, created)).toEqual(['clean']);
    const rows = await t.ctx.db.select().from(cvExtractions).where(eq(cvExtractions.cvAssetId, created.id));
    expect(rows).toHaveLength(1);
  });

  it('marks the CV failed when the last attempt fails, and reads it again on request', async () => {
    const who = await newUser();
    const created = (await upload(who, 'cv.pdf', readCvFixture('asha-verma-two-column.pdf'))).json<Resume>();
    const broken = createCvProcessHandler({
      parse: () => Promise.reject(new Error('the parser host is out of order')),
    });
    const meta = { jobId: SOME_UUID, signal: new AbortController().signal };
    const payload = { cvAssetId: created.id };

    // An earlier attempt leaves it in progress: the job will be retried.
    await expect(broken(t.ctx, payload, { ...meta, attempt: 1, maxAttempts: 5 })).rejects.toThrow();
    expect((await resumeOf(who, created.id)).status).toBe('parsing');
    await expect(broken(t.ctx, payload, { ...meta, attempt: 5, maxAttempts: 5 })).rejects.toThrow();
    const failed = await resumeOf(who, created.id);
    expect(failed).toMatchObject({
      status: 'failed',
      statusReason: CV_FAILURE_REASONS.processingFailed,
      actionable: { canFinishManually: false, canReplace: true },
    });
    expect(failed.actionable.message).toMatch(/went wrong/);
    // The queued job of the upload now finds a decided CV and leaves it alone.
    await runJobsUntilIdle(t.ctx);
    expect((await resumeOf(who, created.id)).status).toBe('failed');

    const reparse = await post(who, `/v1/resumes/${created.id}/reparse`);
    expect(reparse.statusCode).toBe(202);
    expect(reparse.json<Resume>()).toMatchObject({ id: created.id, status: 'parsing', statusReason: null });
    // A second click while it is being read changes nothing and enqueues nothing.
    expect((await post(who, `/v1/resumes/${created.id}/reparse`)).statusCode).toBe(202);
    expect((await jobsFor(created.id)).filter((job) => job.status === 'queued')).toHaveLength(1);
    await runJobsUntilIdle(t.ctx);
    expect((await resumeOf(who, created.id)).status).toBe('parsed');
  });

  it('reports a parser that cannot run as an installation fault, and lets the job retry', async () => {
    const who = await newUser();
    const created = (await upload(who, 'cv.pdf', readCvFixture('asha-verma-two-column.pdf'))).json<Resume>();
    const missing = createCvProcessHandler({
      parse: () => Promise.reject(new ParserUnavailableError('entry_missing', 'Parser entry was not found')),
    });
    t.logger.clear();
    await expect(
      missing(
        t.ctx,
        { cvAssetId: created.id },
        {
          jobId: SOME_UUID,
          signal: new AbortController().signal,
          attempt: 1,
          maxAttempts: 5,
        },
      ),
    ).rejects.toBeInstanceOf(ParserUnavailableError);
    const entry = t.logger.entries.find((line) => line.message === 'cv parser unavailable');
    expect(entry?.level).toBe('error');
    expect(entry?.fields).toMatchObject({ reason: 'entry_missing' });
    // Not the file's fault: it stays in progress for the retry, never "unreadable".
    expect((await resumeOf(who, created.id)).status).toBe('parsing');
    await runJobsUntilIdle(t.ctx);
    expect((await resumeOf(who, created.id)).status).toBe('parsed');
  });

  it('fails CVs that no job is working on any more', async () => {
    const who = await newUser();
    const created = (await upload(who, 'cv.pdf', readCvFixture('scanned.pdf'))).json<Resume>();
    const soon = new Date(t.clock.now().getTime() + 1000);
    // A live job protects it.
    expect(await failAbandonedCvProcessing(t.ctx, { before: soon })).toBe(0);
    await t.ctx.db
      .update(jobs)
      .set({ status: 'dead', finishedAt: t.clock.now() })
      .where(eq(jobs.dedupeKey, `cv.process:${created.id}`));
    expect(await failAbandonedCvProcessing(t.ctx, { before: t.clock.now() })).toBe(0);
    expect(await failAbandonedCvProcessing(t.ctx, { before: soon })).toBe(1);
    expect(await resumeOf(who, created.id)).toMatchObject({
      status: 'failed',
      statusReason: CV_FAILURE_REASONS.abandoned,
    });
    // The file never passed the scan, so reading it again starts from quarantine.
    expect((await post(who, `/v1/resumes/${created.id}/reparse`)).json<Resume>().status).toBe('quarantined');
    await runJobsUntilIdle(t.ctx);
    expect(await resumeOf(who, created.id)).toMatchObject({
      status: 'needs_manual',
      statusReason: 'scanned_no_text',
    });
  });
});

describe('reparse', () => {
  it('replaces the proposal with a fresh pending one and refuses a rejected file', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'cv.docx', readCvFixture('asha-verma.docx'));
    const first = (await get(who, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>();
    const dismissed = await post(who, `/v1/profile/proposals/${first.extractionId}/dismiss`);
    expect(dismissed.statusCode).toBe(204);

    t.clock.advance(5000);
    const reparse = await post(who, `/v1/resumes/${resume.id}/reparse`);
    expect(reparse.statusCode).toBe(202);
    expect(reparse.json<Resume>().status).toBe('parsing');
    const meanwhile = await get(who, `/v1/resumes/${resume.id}/extraction`);
    expect(errorOf(meanwhile).code).toBe('cv_not_ready');
    await runJobsUntilIdle(t.ctx);

    const second = (await get(who, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>();
    expect(second).toMatchObject({ extractionId: first.extractionId, proposalStatus: 'pending' });
    expect(second.data).toEqual(first.data);
    expect((await resumeOf(who, resume.id)).parsedAt).toBe(t.clock.now().toISOString());

    const rejected = await uploadAndProcess(who, 'broken.pdf', readCvFixture('corrupt.pdf'));
    const refused = await post(who, `/v1/resumes/${rejected.id}/reparse`);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('conflict');
  });
});

describe('delete', () => {
  it('removes the CV, its proposal and its stored bytes', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(
      who,
      'Asha Verma.pdf',
      readCvFixture('asha-verma-single-column.pdf'),
    );
    await post(who, `/v1/resumes/${resume.id}/select`);
    expect(await storedStages(who.userId, resume)).toEqual(['clean']);

    const response = await del(who, `/v1/resumes/${resume.id}`);
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    // The purge is a job committed with the delete.
    expect(await jobsFor(resume.id)).toContainEqual({ kind: 'storage.purge', status: 'queued' });
    expect(await runJobsUntilIdle(t.ctx)).toBe(1);
    expect(await storedStages(who.userId, resume)).toEqual([]);

    for (const url of ['', '/extraction', '/download']) {
      expect((await get(who, `/v1/resumes/${resume.id}${url}`)).statusCode).toBe(404);
    }
    expect((await del(who, `/v1/resumes/${resume.id}`)).statusCode).toBe(404);
    expect((await get(who, '/v1/resumes')).json<ResumeList>().items).toEqual([]);
    const state = (await get(who, '/v1/profile')).json<ProfileState>();
    expect(state).toMatchObject({ activeCvId: null, pendingProposals: [] });
    expect((await get(who, '/v1/me')).json<Me>().onboarding).toMatchObject({
      hasParsedCv: false,
      activeCvId: null,
    });
    expect(await t.ctx.db.select().from(cvExtractions).where(eq(cvExtractions.cvAssetId, resume.id))).toEqual(
      [],
    );
    const [tombstone] = await t.ctx.db.select().from(cvAssets).where(eq(cvAssets.id, resume.id));
    expect(tombstone).toMatchObject({ originalFilename: '', deletedAt: t.clock.now() });

    // The same bytes can be uploaded again as a new version.
    const again = (await upload(who, 'cv.pdf', readCvFixture('asha-verma-single-column.pdf'))).json<Resume>();
    expect(again.id).not.toBe(resume.id);
    expect(again.versionNo).toBe(2);
    await runJobsUntilIdle(t.ctx);
  });

  it('leaves nothing behind when the CV is deleted before it was processed', async () => {
    const who = await newUser();
    const created = (await upload(who, 'cv.docx', readCvFixture('asha-verma.docx'))).json<Resume>();
    expect((await del(who, `/v1/resumes/${created.id}`)).statusCode).toBe(204);
    await runJobsUntilIdle(t.ctx);
    expect(await storedStages(who.userId, created)).toEqual([]);
    expect(
      await t.ctx.db.select().from(cvExtractions).where(eq(cvExtractions.cvAssetId, created.id)),
    ).toEqual([]);
    const [row] = await t.ctx.db
      .select({ status: cvAssets.status })
      .from(cvAssets)
      .where(eq(cvAssets.id, created.id));
    expect(row?.status).toBe('quarantined');
  });

  it('is refused while an open auto-apply run uses the CV', async () => {
    const who = await newUser();
    const resume = await uploadAndProcess(who, 'cv.docx', readCvFixture('rohan-mehta.docx'));
    const now = t.clock.now();
    const expiresAt = new Date(now.getTime() + 3_600_000);
    const [receipt] = await t.ctx.db
      .insert(consentReceipts)
      .values({
        userId: who.userId,
        kind: 'ai_processing',
        scope: { kind: 'ai_processing', purposes: [] },
        textVersion: 'test',
        grantedAt: now,
      })
      .returning({ id: consentReceipts.id });
    if (receipt === undefined) throw new Error('no consent receipt');
    const [run] = await t.ctx.db
      .insert(autoRuns)
      .values({
        userId: who.userId,
        consentReceiptId: receipt.id,
        status: 'paused',
        perRunCap: 5,
        perDayCap: 10,
        cvAssetId: resume.id,
        rulesSnapshot: {
          titles: [],
          locations: [],
          routeFilter: 'all',
          weights: { ...DEFAULT_RANKING_WEIGHTS },
        },
        expiresAt,
      })
      .returning({ id: autoRuns.id });
    if (run === undefined) throw new Error('no run');

    const refused = await del(who, `/v1/resumes/${resume.id}`);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)).toMatchObject({
      code: 'conflict',
      details: { reason: 'cv_in_use', runId: run.id },
    });
    expect((await resumeOf(who, resume.id)).status).toBe('parsed');
    expect(await storedStages(who.userId, resume)).toEqual(['clean']);

    await t.ctx.db
      .update(autoRuns)
      .set({ status: 'stopped', stoppedAt: now })
      .where(and(eq(autoRuns.id, run.id), eq(autoRuns.userId, who.userId)));
    expect((await del(who, `/v1/resumes/${resume.id}`)).statusCode).toBe(204);
    await runJobsUntilIdle(t.ctx);
    expect(await storedStages(who.userId, resume)).toEqual([]);
  });
});

describe('storage.purge', () => {
  it('deletes CV objects only, and can run twice', async () => {
    const userId = alice.userId;
    const key = cvObjectKey('clean', userId, SOME_UUID, 'pdf');
    const other = 'exports/keep-me.json';
    const put = { contentType: 'application/octet-stream' };
    await t.storage.put(key, Buffer.from('cv'), put);
    await t.storage.put(other, Buffer.from('{}'), put);

    for (let round = 0; round < 2; round += 1) {
      await t.ctx.queue.enqueue(t.ctx.db, { kind: 'storage.purge', payload: { keys: [key, other, key] } });
      expect(await runJobsUntilIdle(t.ctx)).toBe(1);
      expect(await t.storage.head(key)).toBeNull();
      expect(await t.storage.head(other)).not.toBeNull();
    }
    await t.storage.delete(other);
    const dead = await t.ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.status, 'dead'));
    // Only the job a test killed on purpose.
    expect(dead.length).toBeLessThanOrEqual(1);
  });
});
