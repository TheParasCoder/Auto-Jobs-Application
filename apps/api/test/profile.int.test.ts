// The candidate profile through the HTTP API: CV proposals, the draft with optimistic versions and
// server-decided provenance, approval into an immutable revision, the kit and suggested titles.
import { PROFILE_SCALAR_PATHS, RESUME_UPLOAD_FIELD } from '@jaa/contracts';
import type {
  Me,
  ProfileData,
  ProfileKit,
  ProfileRevision,
  ProfileState,
  Resume,
  ResumeExtraction,
  SuggestedTitles,
} from '@jaa/contracts';
import { createTestContext, createUser, runJobsUntilIdle, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import { auditEvents, profileRevisions, verifiedAnswers } from '@jaa/db';
import { emptyProfile } from '@jaa/domain';
import { EXPECTATIONS, readCvFixture } from '@jaa/fixtures/cv';
import type { CvFixtureName } from '@jaa/fixtures/cv';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import {
  bearer,
  BUILD_SHA,
  errorOf,
  EXTENSION_ORIGIN,
  multipartFile,
  SOME_UUID,
  withConfig,
} from './support';

const SNAPSHOT = '2026-12-01';
const ASHA = EXPECTATIONS['asha-verma-single-column.pdf'];

let t: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  t = await createTestContext({ now: `${SNAPSHOT}T09:00:00.000Z` });
  app = buildApp(
    withConfig(t.ctx, {
      rateLimits: {
        general: { max: 100_000, windowSeconds: 60 },
        uploads: { max: 10_000, windowSeconds: 3600 },
      },
    }),
    { build: BUILD_SHA },
  );
});

afterAll(async () => {
  await app.close();
  await t.close();
});

async function newUser(): Promise<SignedIn> {
  const { subject } = await createUser(t.ctx);
  return signInAs(t.ctx, subject);
}

function get(who: SignedIn, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(who.accessToken) });
}

function send(
  who: SignedIn,
  method: 'POST' | 'PUT',
  url: string,
  payload?: unknown,
): Promise<LightMyRequestResponse> {
  return app.inject({
    method,
    url,
    headers: { ...bearer(who.accessToken), origin: EXTENSION_ORIGIN },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

async function profileOf(who: SignedIn): Promise<ProfileState> {
  const response = await get(who, '/v1/profile');
  expect(response.statusCode).toBe(200);
  return response.json<ProfileState>();
}

async function uploadParsed(who: SignedIn, name: CvFixtureName): Promise<Resume> {
  const file = multipartFile(RESUME_UPLOAD_FIELD, name, readCvFixture(name));
  const response = await app.inject({
    method: 'POST',
    url: '/v1/resumes',
    headers: { ...bearer(who.accessToken), ...file.headers },
    payload: file.payload,
  });
  expect(response.statusCode).toBe(202);
  await runJobsUntilIdle(t.ctx);
  const resume = (await get(who, `/v1/resumes/${response.json<Resume>().id}`)).json<Resume>();
  expect(resume.status).toBe('parsed');
  return resume;
}

async function applyProposal(
  who: SignedIn,
  extractionId: string,
  body: { takeFields: readonly string[]; addNewItems: boolean },
): Promise<LightMyRequestResponse> {
  return send(who, 'POST', `/v1/profile/proposals/${extractionId}/apply`, body);
}

async function saveDraft(
  who: SignedIn,
  data: ProfileData,
  expectedVersion: number | null,
): Promise<LightMyRequestResponse> {
  return send(who, 'PUT', '/v1/profile/draft', { data, expectedVersion });
}

async function approve(
  who: SignedIn,
  expectedVersion: number,
  confirmedTotalMonths: number | null,
): Promise<LightMyRequestResponse> {
  return send(who, 'POST', '/v1/profile/approve', { expectedVersion, confirmedTotalMonths });
}

/** A user whose first CV has been parsed and turned into a draft by taking the whole proposal. */
async function userWithDraft(name: CvFixtureName = 'asha-verma-single-column.pdf'): Promise<{
  who: SignedIn;
  resume: Resume;
  draft: ProfileRevision;
}> {
  const who = await newUser();
  const resume = await uploadParsed(who, name);
  const [proposal] = (await profileOf(who)).pendingProposals;
  if (proposal === undefined) throw new Error('no pending proposal');
  const applied = await applyProposal(who, proposal.extractionId, {
    takeFields: PROFILE_SCALAR_PATHS,
    addNewItems: true,
  });
  expect(applied.statusCode).toBe(200);
  return { who, resume, draft: applied.json<ProfileRevision>() };
}

async function activeAnswers(userId: string): Promise<(typeof verifiedAnswers.$inferSelect)[]> {
  const rows = await t.ctx.db
    .select()
    .from(verifiedAnswers)
    .where(eq(verifiedAnswers.userId, userId))
    .orderBy(asc(verifiedAnswers.createdAt));
  return rows.filter((row) => row.supersededAt === null);
}

describe('a new account', () => {
  it('has no profile, no kit and no suggested titles', async () => {
    const who = await newUser();
    expect(await profileOf(who)).toEqual({
      draft: null,
      approved: null,
      activeCvId: null,
      pendingProposals: [],
    });
    const kit = await get(who, '/v1/profile/kit');
    expect(kit.statusCode).toBe(409);
    expect(errorOf(kit).code).toBe('onboarding_incomplete');
    expect((await get(who, '/v1/profile/suggested-titles')).json<SuggestedTitles>()).toEqual({ titles: [] });
    const nothing = await approve(who, 1, null);
    expect(nothing.statusCode).toBe(409);
    expect(errorOf(nothing)).toMatchObject({ code: 'conflict', details: { reason: 'no_draft' } });
  });

  it('requires a session on every profile route', async () => {
    for (const [method, url] of [
      ['GET', '/v1/profile'],
      ['PUT', '/v1/profile/draft'],
      ['POST', `/v1/profile/proposals/${SOME_UUID}/apply`],
      ['POST', `/v1/profile/proposals/${SOME_UUID}/dismiss`],
      ['POST', '/v1/profile/approve'],
      ['GET', '/v1/profile/kit'],
      ['GET', '/v1/profile/suggested-titles'],
    ] as const) {
      expect((await app.inject({ method, url })).statusCode).toBe(401);
    }
  });
});

describe('a parsed CV is a proposal, never the profile', () => {
  it('waits for the candidate and becomes the first draft only when applied', async () => {
    const who = await newUser();
    const resume = await uploadParsed(who, 'asha-verma-single-column.pdf');
    const state = await profileOf(who);
    expect(state.draft).toBeNull();
    expect(state.approved).toBeNull();
    expect(state.pendingProposals).toEqual([
      {
        extractionId: expect.any(String) as string,
        resumeId: resume.id,
        createdAt: t.clock.now().toISOString(),
      },
    ]);
    const extractionId = state.pendingProposals[0]?.extractionId ?? '';

    // Only the name is taken explicitly; the other scalars fill empty fields unconfirmed.
    const applied = await applyProposal(who, extractionId, {
      takeFields: ['contact.fullName'],
      addNewItems: true,
    });
    expect(applied.statusCode).toBe(200);
    const draft = applied.json<ProfileRevision>();
    expect(draft).toMatchObject({
      status: 'draft',
      revisionNo: 1,
      version: 1,
      basedOnCvAssetId: resume.id,
      approvedAt: null,
    });
    expect(draft.data.contact.fullName).toMatchObject({
      value: ASHA.fullName,
      origin: 'extracted',
      confirmed: true,
    });
    expect(draft.data.contact.email).toMatchObject({
      value: ASHA.email,
      origin: 'extracted',
      confirmed: false,
    });
    expect(draft.data.contact.email.evidence[0]?.cvAssetId).toBe(resume.id);
    expect(draft.data.roles).toHaveLength(ASHA.roles.length);
    expect(draft.data.roles.every((role) => !role.confirmed && role.evidence.length > 0)).toBe(true);
    expect(draft.data.experience).toMatchObject({
      snapshotDate: SNAPSHOT,
      suggestedTotalMonths: ASHA.suggestedTotalMonths,
    });

    const after = await profileOf(who);
    expect(after.draft?.id).toBe(draft.id);
    expect(after.pendingProposals).toEqual([]);
    const extraction = (await get(who, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>();
    expect(extraction.proposalStatus).toBe('applied');

    // A proposal is dealt with once.
    const again = await applyProposal(who, extractionId, { takeFields: [], addNewItems: true });
    expect(again.statusCode).toBe(409);
    expect(errorOf(again)).toMatchObject({ code: 'conflict', details: { proposalStatus: 'applied' } });
    const dismiss = await send(who, 'POST', `/v1/profile/proposals/${extractionId}/dismiss`);
    expect(dismiss.statusCode).toBe(409);
    expect((await profileOf(who)).draft?.version).toBe(1);

    const unknown = await applyProposal(who, SOME_UUID, { takeFields: [], addNewItems: true });
    expect(unknown.statusCode).toBe(404);
    const invalid = await applyProposal(who, extractionId, { takeFields: ['roles'], addNewItems: true });
    expect(invalid.statusCode).toBe(400);
  });

  it('can be dismissed, which changes nothing in the profile', async () => {
    const who = await newUser();
    const resume = await uploadParsed(who, 'asha-verma.docx');
    const extractionId = (await profileOf(who)).pendingProposals[0]?.extractionId ?? '';
    const dismissed = await send(who, 'POST', `/v1/profile/proposals/${extractionId}/dismiss`);
    expect(dismissed.statusCode).toBe(204);
    // Repeating it is fine.
    expect((await send(who, 'POST', `/v1/profile/proposals/${extractionId}/dismiss`)).statusCode).toBe(204);
    expect(await profileOf(who)).toEqual({
      draft: null,
      approved: null,
      activeCvId: null,
      pendingProposals: [],
    });
    const extraction = (await get(who, `/v1/resumes/${resume.id}/extraction`)).json<ResumeExtraction>();
    expect(extraction.proposalStatus).toBe('dismissed');
    const late = await applyProposal(who, extractionId, { takeFields: [], addNewItems: true });
    expect(late.statusCode).toBe(409);
    expect(errorOf(late)).toMatchObject({ code: 'conflict', details: { proposalStatus: 'dismissed' } });
  });
});

describe('saving the draft', () => {
  it('decides provenance on the server and locks optimistically', async () => {
    const { who, draft } = await userWithDraft();
    const forged = structuredClone(draft.data);
    forged.headline = {
      value: 'Senior IT Support Engineer',
      // What a client must not be able to claim for its own edit.
      origin: 'extracted',
      confidence: 0.99,
      confirmed: false,
      evidence: [{ text: 'Senior IT Support Engineer', page: 1, line: 1, cvAssetId: null }],
    };
    forged.contact.email = { ...forged.contact.email, evidence: [], confidence: 1, origin: 'user' };
    forged.skills = [
      ...forged.skills,
      {
        id: 'skill:custom:barista',
        skillId: 'custom:barista',
        label: 'Barista',
        origin: 'extracted',
        confidence: 0.9,
        confirmed: false,
        evidence: [{ text: 'made up', page: 1, line: 1, cvAssetId: null }],
      },
    ];

    const saved = await saveDraft(who, forged, draft.version);
    expect(saved.statusCode).toBe(200);
    const next = saved.json<ProfileRevision>();
    expect(next).toMatchObject({ id: draft.id, status: 'draft', version: draft.version + 1 });
    expect(next.data.headline).toEqual({
      value: 'Senior IT Support Engineer',
      origin: 'user',
      confidence: null,
      confirmed: true,
      evidence: [],
    });
    // An untouched field keeps the stored evidence, confidence and origin whatever the client sent.
    expect(next.data.contact.email).toEqual(draft.data.contact.email);
    expect(next.data.skills.at(-1)).toMatchObject({
      skillId: 'custom:barista',
      origin: 'user',
      confidence: null,
      confirmed: true,
      evidence: [],
    });
    expect(next.data.roles).toEqual(draft.data.roles);

    // A stale version, or "there is no draft" while there is one, is refused and changes nothing.
    for (const stale of [draft.version, null, 99]) {
      const refused = await saveDraft(
        who,
        { ...forged, summary: { ...forged.summary, value: 'lost update' } },
        stale,
      );
      expect(refused.statusCode).toBe(409);
      expect(errorOf(refused)).toMatchObject({
        code: 'version_conflict',
        details: { currentVersion: next.version },
      });
    }
    expect((await profileOf(who)).draft).toEqual(next);

    // Unknown keys are refused, not stored.
    const extra = await saveDraft(who, { ...next.data, notes: 'x' } as unknown as ProfileData, next.version);
    expect(extra.statusCode).toBe(400);
    expect(errorOf(extra).code).toBe('validation_failed');
  });

  it('recomputes the experience suggestion when role dates change', async () => {
    const { who, draft } = await userWithDraft();
    const edited = structuredClone(draft.data);
    const current = edited.roles[0];
    if (current === undefined) throw new Error('no roles');
    edited.roles = edited.roles.slice(1);
    // Whatever the client claims about the total is ignored.
    edited.experience = { ...edited.experience, suggestedTotalMonths: 599 };
    const saved = (await saveDraft(who, edited, draft.version)).json<ProfileRevision>();
    expect(saved.data.roles).toHaveLength(ASHA.roles.length - 1);
    expect(saved.data.experience.snapshotDate).toBe(SNAPSHOT);
    expect(saved.data.experience.suggestedTotalMonths).toBeLessThan(ASHA.suggestedTotalMonths);
    expect(saved.data.experience.intervals.some((interval) => interval.roleId === current.id)).toBe(false);
  });

  it('lets a candidate without a readable CV fill the profile by hand', async () => {
    const who = await newUser();
    const data = emptyProfile();
    data.contact.fullName = {
      value: 'Meera Nair',
      origin: 'manual',
      confidence: null,
      confirmed: false,
      evidence: [],
    };
    data.roles = [
      {
        id: 'role:1',
        title: 'Network Engineer',
        employer: 'Northwind',
        location: null,
        start: '2024-01',
        end: 'present',
        description: null,
        skills: [],
        origin: 'manual',
        confidence: null,
        confirmed: false,
        evidence: [],
      },
    ];
    // A version for a draft that does not exist is a conflict.
    expect((await saveDraft(who, data, 1)).statusCode).toBe(409);
    const saved = await saveDraft(who, data, null);
    expect(saved.statusCode).toBe(200);
    const draft = saved.json<ProfileRevision>();
    expect(draft).toMatchObject({ status: 'draft', revisionNo: 1, version: 1, basedOnCvAssetId: null });
    expect(draft.data.contact.fullName).toMatchObject({
      value: 'Meera Nair',
      origin: 'user',
      confirmed: true,
    });
    expect(draft.data.roles[0]).toMatchObject({ origin: 'user', confirmed: true });
    // 2024-01 up to and including the snapshot month 2026-12.
    expect(draft.data.experience).toMatchObject({ snapshotDate: SNAPSHOT, suggestedTotalMonths: 36 });
    // A second "first save" loses.
    expect((await saveDraft(who, data, null)).statusCode).toBe(409);

    const approved = await approve(who, draft.version, 36);
    expect(approved.statusCode).toBe(200);
    expect((await get(who, '/v1/me')).json<Me>().onboarding).toMatchObject({
      hasParsedCv: false,
      hasApprovedProfile: true,
    });
  });

  it('refuses to approve an empty profile', async () => {
    const who = await newUser();
    const draft = (await saveDraft(who, emptyProfile(), null)).json<ProfileRevision>();
    const refused = await approve(who, draft.version, null);
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused).code).toBe('validation_failed');
    expect((await profileOf(who)).approved).toBeNull();
  });
});

describe('approval', () => {
  it('turns the draft into an immutable approved revision and saves the confirmed experience', async () => {
    const { who, resume, draft } = await userWithDraft();

    const stale = await approve(who, draft.version + 1, 100);
    expect(stale.statusCode).toBe(409);
    expect(errorOf(stale)).toMatchObject({
      code: 'version_conflict',
      details: { currentVersion: draft.version },
    });
    expect(await activeAnswers(who.userId)).toEqual([]);

    t.clock.advance(60_000);
    const response = await approve(who, draft.version, 100);
    expect(response.statusCode).toBe(200);
    const approved = response.json<ProfileRevision>();
    expect(approved).toMatchObject({
      id: draft.id,
      revisionNo: 1,
      status: 'approved',
      approvedAt: t.clock.now().toISOString(),
      basedOnCvAssetId: resume.id,
    });
    // Approval confirms every fact; evidence and origin stay.
    expect(approved.data.contact.email).toMatchObject({ confirmed: true, origin: 'extracted' });
    expect(approved.data.contact.email.evidence).toEqual(draft.data.contact.email.evidence);
    expect(approved.data.roles.every((role) => role.confirmed)).toBe(true);
    expect(approved.data.skills.every((skill) => skill.confirmed)).toBe(true);
    // The profile keeps only the suggestion; the confirmed figure is the answer record.
    expect(approved.data.experience.suggestedTotalMonths).toBe(ASHA.suggestedTotalMonths);
    const answers = await activeAnswers(who.userId);
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      key: 'experience.total',
      scope: {},
      state: 'answered',
      value: { months: 100 },
      source: 'user',
      reusePermission: 'always',
      approvedAt: t.clock.now(),
    });

    const state = await profileOf(who);
    expect(state.draft).toBeNull();
    expect(state.approved).toEqual(approved);
    expect((await get(who, '/v1/me')).json<Me>().onboarding.hasApprovedProfile).toBe(true);
    const audit = await t.ctx.db.select().from(auditEvents).where(eq(auditEvents.userId, who.userId));
    expect(audit.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'cv.uploaded',
        'profile.proposal_applied',
        'profile.approved',
        'answers.saved',
      ]),
    );
    expect(JSON.stringify(audit.map((event) => event.meta))).not.toContain('Asha');

    // Nothing left to approve.
    expect((await approve(who, draft.version, 100)).statusCode).toBe(409);

    // Editing after approval creates a new draft; the approved revision is never touched.
    const edited = structuredClone(approved.data);
    edited.headline = { ...edited.headline, value: 'IT Support Lead' };
    expect((await saveDraft(who, edited, approved.version)).statusCode).toBe(409);
    const saved = await saveDraft(who, edited, null);
    expect(saved.statusCode).toBe(200);
    const second = saved.json<ProfileRevision>();
    expect(second).toMatchObject({ status: 'draft', revisionNo: 2, version: 1, basedOnCvAssetId: resume.id });
    expect(second.id).not.toBe(approved.id);
    expect(second.data.headline).toMatchObject({ value: 'IT Support Lead', origin: 'user', confirmed: true });
    expect(second.data.contact.email).toEqual(approved.data.contact.email);
    const both = await profileOf(who);
    expect(both.approved).toEqual(approved);
    expect(both.draft).toEqual(second);

    // Approving without a figure keeps the existing confirmed total as it is.
    t.clock.advance(60_000);
    const reapproved = (await approve(who, second.version, null)).json<ProfileRevision>();
    expect(reapproved).toMatchObject({ id: second.id, status: 'approved', revisionNo: 2 });
    expect(await activeAnswers(who.userId)).toEqual(answers);
    const revisions = await t.ctx.db
      .select({ id: profileRevisions.id, status: profileRevisions.status, data: profileRevisions.data })
      .from(profileRevisions)
      .where(eq(profileRevisions.userId, who.userId))
      .orderBy(asc(profileRevisions.revisionNo));
    expect(revisions.map((row) => row.status)).toEqual(['superseded', 'approved']);
    expect(revisions[0]?.data).toEqual(approved.data);

    // The same figure again writes nothing; a new figure supersedes the old record.
    const third = (
      await saveDraft(who, { ...reapproved.data, summary: edited.summary }, null)
    ).json<ProfileRevision>();
    await approve(who, third.version, 100);
    expect(await activeAnswers(who.userId)).toEqual(answers);
    const fourth = (await saveDraft(who, structuredClone(reapproved.data), null)).json<ProfileRevision>();
    t.clock.advance(60_000);
    expect((await approve(who, fourth.version, 96)).statusCode).toBe(200);
    const latest = await activeAnswers(who.userId);
    expect(latest).toHaveLength(1);
    expect(latest[0]).toMatchObject({ key: 'experience.total', value: { months: 96 } });
    expect(latest[0]?.id).not.toBe(answers[0]?.id);
    const all = await t.ctx.db.select().from(verifiedAnswers).where(eq(verifiedAnswers.userId, who.userId));
    expect(all).toHaveLength(2);
  });
});

describe('uploading a replacement CV', () => {
  it('keeps the candidate edits, leaves the approved profile alone and yields a proposal', async () => {
    const { who, resume, draft } = await userWithDraft('asha-verma-single-column.pdf');
    const edited = structuredClone(draft.data);
    edited.headline = { ...edited.headline, value: 'Hands-on IT Support Engineer' };
    edited.contact.phone = { ...edited.contact.phone, value: '+971 50 000 0000' };
    const firstRole = edited.roles[0];
    if (firstRole === undefined) throw new Error('no roles');
    edited.roles[0] = { ...firstRole, description: 'Rewritten by the candidate.' };
    const saved = (await saveDraft(who, edited, draft.version)).json<ProfileRevision>();
    const approved = (await approve(who, saved.version, ASHA.suggestedTotalMonths)).json<ProfileRevision>();

    // The same person's CV in another layout and format.
    t.clock.advance(120_000);
    const replacement = await uploadParsed(who, 'asha-verma.docx');
    expect(replacement.versionNo).toBe(2);

    const state = await profileOf(who);
    expect(state.approved).toEqual(approved);
    expect(state.draft).toBeNull();
    expect(state.activeCvId).toBeNull();
    expect(state.pendingProposals).toHaveLength(1);
    expect(state.pendingProposals[0]?.resumeId).toBe(replacement.id);
    const extractionId = state.pendingProposals[0]?.extractionId ?? '';

    // Applying it without choosing any field: everything the candidate typed or confirmed stays.
    const applied = await applyProposal(who, extractionId, { takeFields: [], addNewItems: true });
    expect(applied.statusCode).toBe(200);
    const merged = applied.json<ProfileRevision>();
    expect(merged).toMatchObject({ status: 'draft', revisionNo: 2, basedOnCvAssetId: replacement.id });
    expect(merged.data.headline).toEqual(approved.data.headline);
    expect(merged.data.headline).toMatchObject({ value: 'Hands-on IT Support Engineer', origin: 'user' });
    expect(merged.data.contact.phone).toMatchObject({ value: '+971 50 000 0000', origin: 'user' });
    expect(merged.data.contact.email).toEqual(approved.data.contact.email);
    // The same roles, skills and education are recognised: nothing is duplicated or removed.
    expect(merged.data.roles).toEqual(approved.data.roles);
    expect(merged.data.roles[0]?.description).toBe('Rewritten by the candidate.');
    expect(merged.data.skills.map((skill) => skill.skillId)).toEqual(
      approved.data.skills.map((skill) => skill.skillId),
    );
    expect(merged.data.education).toEqual(approved.data.education);
    // Evidence still points at the CV each fact came from.
    expect(merged.data.contact.email.evidence[0]?.cvAssetId).toBe(resume.id);

    // The approved revision is still exactly what was approved.
    expect((await profileOf(who)).approved).toEqual(approved);

    // Choosing the CV's value for one field replaces just that field.
    const third = await uploadParsed(who, 'asha-verma-two-column.pdf');
    const next = (await profileOf(who)).pendingProposals[0];
    expect(next?.resumeId).toBe(third.id);
    const offered = (await get(who, `/v1/resumes/${third.id}/extraction`)).json<ResumeExtraction>();
    const taken = (
      await applyProposal(who, next?.extractionId ?? '', {
        takeFields: ['contact.phone'],
        addNewItems: false,
      })
    ).json<ProfileRevision>();
    expect(taken.version).toBe(merged.version + 1);
    expect(taken.data.contact.phone).toMatchObject({
      value: offered.data.contact.phone.value,
      origin: 'extracted',
      confirmed: true,
    });
    expect(taken.data.contact.phone.value).not.toBe('+971 50 000 0000');
    expect(taken.data.contact.phone.evidence[0]?.cvAssetId).toBe(third.id);
    expect(taken.data.headline).toEqual(approved.data.headline);
  });

  it('adds the new entries of a different CV without touching what is there', async () => {
    const { who, draft } = await userWithDraft('asha-verma-single-column.pdf');
    const approved = (await approve(who, draft.version, null)).json<ProfileRevision>();
    const other = await uploadParsed(who, 'rohan-mehta.docx');
    const extractionId = (await profileOf(who)).pendingProposals[0]?.extractionId ?? '';

    const kept = (
      await applyProposal(who, extractionId, { takeFields: [], addNewItems: false })
    ).json<ProfileRevision>();
    expect(kept.data).toEqual(approved.data);
    expect(kept.basedOnCvAssetId).toBe(other.id);
    expect(await activeAnswers(who.userId)).toEqual([]);

    const reparse = await send(who, 'POST', `/v1/resumes/${other.id}/reparse`);
    expect(reparse.statusCode).toBe(202);
    await runJobsUntilIdle(t.ctx);
    const again = (await profileOf(who)).pendingProposals[0]?.extractionId ?? '';
    const added = (
      await applyProposal(who, again, { takeFields: [], addNewItems: true })
    ).json<ProfileRevision>();
    const rohan = EXPECTATIONS['rohan-mehta.docx'];
    expect(added.data.contact.fullName.value).toBe(ASHA.fullName);
    expect(added.data.roles).toHaveLength(ASHA.roles.length + rohan.roles.length);
    expect(added.data.roles.slice(0, ASHA.roles.length)).toEqual(approved.data.roles);
    expect(added.data.roles.slice(ASHA.roles.length).every((role) => !role.confirmed)).toBe(true);
    expect(added.data.skills.map((skill) => skill.skillId)).toEqual(expect.arrayContaining(rohan.skills));
    expect(new Set(added.data.roles.map((role) => role.id)).size).toBe(added.data.roles.length);
  });
});

describe('the profile kit and suggested titles', () => {
  it('show approved data only', async () => {
    const { who, resume, draft } = await userWithDraft();
    // A draft alone is not enough.
    expect((await get(who, '/v1/profile/kit')).statusCode).toBe(409);
    const approved = (await approve(who, draft.version, 100)).json<ProfileRevision>();

    const pending = structuredClone(approved.data);
    pending.headline = { ...pending.headline, value: 'UNAPPROVED HEADLINE' };
    pending.summary = { ...pending.summary, value: 'UNAPPROVED SUMMARY' };
    expect((await saveDraft(who, pending, null)).statusCode).toBe(200);

    const response = await get(who, '/v1/profile/kit');
    expect(response.statusCode).toBe(200);
    const kit = response.json<ProfileKit>();
    expect(response.body).not.toContain('UNAPPROVED');
    expect(kit.headline).toBe(approved.data.headline.value);
    expect(kit.contact).toMatchObject({ fullName: ASHA.fullName, email: ASHA.email });
    expect(kit.experience.map((role) => role.title)).toEqual(approved.data.roles.map((role) => role.title));
    expect(kit.skills.map((skill) => skill.skillId)).toEqual(expect.arrayContaining(ASHA.skills));
    expect(kit.education).toHaveLength(approved.data.education.length);
    expect(kit.answers).toHaveLength(1);
    expect(kit.answers[0]?.label).toMatch(/experience/i);
    expect(kit.answers[0]?.display).toBe('8 years 4 months');
    // No evidence, confidence or provenance leaves through the kit.
    expect(response.body).not.toContain('evidence');
    // The CV appears only once the candidate has chosen one.
    expect(kit.cv).toBeNull();
    await send(who, 'POST', `/v1/resumes/${resume.id}/select`);
    expect((await get(who, '/v1/profile/kit')).json<ProfileKit>().cv).toEqual({
      resumeId: resume.id,
      filename: resume.filename,
    });

    const titles = (await get(who, '/v1/profile/suggested-titles')).json<SuggestedTitles>().titles;
    expect(titles.length).toBeGreaterThan(0);
    expect(titles.map((entry) => entry.title)).toContain(ASHA.roles[0]?.title);
    expect(titles.every((entry) => entry.reason.length > 0)).toBe(true);
    expect(titles.map((entry) => entry.title)).not.toContain('UNAPPROVED HEADLINE');
  });
});

describe('two users never see each other', () => {
  it("keeps one user's profile, proposals and kit away from another", async () => {
    const owner = await userWithDraft('asha-verma-single-column.pdf');
    await approve(owner.who, owner.draft.version, 100);
    const pendingCv = await uploadParsed(owner.who, 'asha-verma.docx');
    const ownerState = await profileOf(owner.who);
    const extractionId = ownerState.pendingProposals[0]?.extractionId ?? '';
    const intruder = await newUser();

    expect(await profileOf(intruder)).toEqual({
      draft: null,
      approved: null,
      activeCvId: null,
      pendingProposals: [],
    });
    const apply = await applyProposal(intruder, extractionId, {
      takeFields: ['headline'],
      addNewItems: true,
    });
    expect(apply.statusCode).toBe(404);
    expect(errorOf(apply).code).toBe('not_found');
    const dismiss = await send(intruder, 'POST', `/v1/profile/proposals/${extractionId}/dismiss`);
    expect(dismiss.statusCode).toBe(404);
    expect((await get(intruder, '/v1/profile/kit')).statusCode).toBe(409);
    expect((await get(intruder, '/v1/profile/suggested-titles')).json<SuggestedTitles>().titles).toEqual([]);
    // The intruder's own version numbers have nothing to do with the owner's draft or approval.
    expect((await approve(intruder, ownerState.approved?.version ?? 1, 12)).statusCode).toBe(409);
    expect(await activeAnswers(intruder.userId)).toEqual([]);

    // The intruder's own draft is a separate profile.
    const own = emptyProfile();
    own.headline = {
      value: 'Someone else',
      origin: 'manual',
      confidence: null,
      confirmed: false,
      evidence: [],
    };
    const saved = (await saveDraft(intruder, own, null)).json<ProfileRevision>();
    expect(saved.revisionNo).toBe(1);
    expect(JSON.stringify(saved.data)).not.toContain('Asha');

    const after = await profileOf(owner.who);
    expect(after).toEqual(ownerState);
    expect(after.pendingProposals[0]?.resumeId).toBe(pendingCv.id);
    expect((await get(owner.who, '/v1/profile/kit')).json<ProfileKit>().contact.fullName).toBe(ASHA.fullName);
  });
});
