// Account export and deletion, and the policy view. Two users own a row in every user-owned table;
// the export of one must hold only theirs, and deleting one must leave the other (and the shared feed
// jobs) untouched.
import { AccountExportSchema, DEFAULT_PREFERENCES, PolicySchema, ZERO_SEARCH_COUNTS } from '@jaa/contracts';
import type { AccountExport, Preferences } from '@jaa/contracts';
import { accountUserRefHash, putAnswer, putPreferences } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { createTestContext, createUser, signInAs } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import {
  accountDeletions,
  applicationAttempts,
  applicationDrafts,
  applicationEvents,
  applications,
  auditEvents,
  authRefreshTokens,
  authSessions,
  autoApplySettings,
  autoRunItems,
  autoRuns,
  candidateProfiles,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  cvExtractions,
  idempotencyKeys,
  jobs,
  jobSourceAliases,
  profileRevisions,
  providerReceipts,
  schema,
  searchResults,
  searchRuns,
  userDailyCounters,
  userJobLinks,
  users,
} from '@jaa/db';
import { emptyProfile } from '@jaa/domain';
import { cvObjectKey, sha256Hex } from '@jaa/platform';
import { count, eq, getTableColumns, getTableName, inArray } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../src/index';
import { bearer, errorOf, EXTENSION_ORIGIN, withConfig } from './support';

let t: TestContext;
let app: FastifyInstance;
let ctx: AppContext;
let sharedJobId: string;

interface Owned {
  userId: string;
  email: string;
  accessToken: string;
  refreshToken: string;
  sessionId: string;
  cvAssetId: string;
  storageKey: string;
  revisionId: string;
  searchRunId: string;
  manualJobId: string;
  sharedApplicationId: string;
  manualApplicationId: string;
  draftId: string;
  consentId: string;
  autoRunId: string;
  attemptId: string;
  receiptId: string;
  answerIds: string[];
  queuedJobIds: string[];
}

const RULES = {
  titles: ['Network Engineer'],
  locations: [{ city: 'Dubai', country: 'AE' }],
  routeFilter: 'all',
  weights: { ...DEFAULT_PREFERENCES.rankingWeights },
} as const;

function preferencesOf(title: string): Preferences {
  return { ...structuredClone(DEFAULT_PREFERENCES), targetTitles: [title] };
}

function jobValues(now: Date, title: string, ownerUserId: string | null) {
  return {
    ownerUserId,
    sourceKind: ownerUserId === null ? ('feed' as const) : ('manual' as const),
    company: 'Acme Networks',
    companyNorm: 'acme networks',
    title,
    titleNorm: title.toLowerCase(),
    locationText: 'Dubai, UAE',
    city: 'Dubai',
    country: 'AE',
    descriptionText: 'Synthetic posting.',
    routeType: 'external' as const,
    routeEvidence: { source: 'source_metadata' as const, detail: 'apply link leaves the board host' },
    originalUrl: `https://careers.acmenetworks.example/jobs/${encodeURIComponent(title)}`,
    postingRevision: 'rev-1',
    firstSeenAt: now,
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

/** One row (at least) in every user-owned table, written the way the services would write them. */
async function seedOwned(label: string): Promise<Owned> {
  const now = t.clock.now();
  const created = await createUser(ctx, { displayName: `Owner ${label}` });
  const signedIn = await signInAs(ctx, created.subject);
  const userId = signedIn.userId;
  const db = ctx.db;

  const [asset] = await db
    .insert(cvAssets)
    .values({
      userId,
      versionNo: 1,
      originalFilename: `cv-${label}.pdf`,
      declaredMime: 'application/pdf',
      detectedType: 'pdf',
      sizeBytes: 1234,
      sha256: sha256Hex(`cv-${label}`),
      storageKey: 'pending',
      status: 'parsed',
      pageCount: 2,
      parsedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: cvAssets.id });
  const cvAssetId = asset!.id;
  const storageKey = cvObjectKey('clean', userId, cvAssetId, 'pdf');
  await db.update(cvAssets).set({ storageKey }).where(eq(cvAssets.id, cvAssetId));
  await t.storage.put(storageKey, Buffer.from(`%PDF-${label}`), { contentType: 'application/pdf' });
  await db.insert(cvExtractions).values({
    cvAssetId,
    userId,
    parserVersion: 'test-1',
    data: emptyProfile(),
    createdAt: now,
    updatedAt: now,
  });
  const [revision] = await db
    .insert(profileRevisions)
    .values({
      userId,
      revisionNo: 1,
      status: 'approved',
      data: emptyProfile(),
      basedOnCvAssetId: cvAssetId,
      approvedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: profileRevisions.id });
  await db
    .insert(candidateProfiles)
    .values({ userId, activeCvAssetId: cvAssetId, createdAt: now, updatedAt: now });

  await putPreferences(ctx, userId, { data: preferencesOf(`Title of ${label}`), expectedVersion: null });
  const base = { scope: {}, state: 'answered', reusePermission: 'always', expiresAt: null } as const;
  const first = await putAnswer(ctx, userId, { ...base, key: 'notice_period', value: { days: 30 } });
  const second = await putAnswer(ctx, userId, { ...base, key: 'notice_period', value: { days: 60 } });
  const total = await putAnswer(ctx, userId, { ...base, key: 'experience.total', value: { months: 74 } });

  const [manualJob] = await db
    .insert(canonicalJobs)
    .values(jobValues(now, `Manual import of ${label}`, userId))
    .returning({ id: canonicalJobs.id });
  const manualJobId = manualJob!.id;
  await db.insert(jobSourceAliases).values({
    canonicalJobId: manualJobId,
    provider: 'manual',
    tenant: userId,
    sourceJobId: `manual-${label}`,
    canonicalUrl: 'https://careers.acmenetworks.example/jobs/manual',
    urlHash: sha256Hex(`manual-${label}`),
    lastSeenAt: now,
    createdAt: now,
    updatedAt: now,
  });
  // Only A labels the shared job: B must keep seeing the route the source gave.
  if (label === 'A') {
    await db.insert(userJobLinks).values({
      userId,
      canonicalJobId: sharedJobId,
      routeLabel: 'native',
      routeLabelledAt: now,
      createdAt: now,
      updatedAt: now,
    });
  } else {
    await db
      .insert(userJobLinks)
      .values({ userId, canonicalJobId: manualJobId, createdAt: now, updatedAt: now });
  }

  const [run] = await db
    .insert(searchRuns)
    .values({
      userId,
      status: 'completed',
      params: {
        routeFilter: 'all',
        boardIds: 'all',
        titles: [`Title of ${label}`],
        titlesSource: 'explicit',
        locations: [],
        preferences: preferencesOf(`Title of ${label}`),
      },
      counts: { ...ZERO_SEARCH_COUNTS, postingsFound: 1, uniqueMatches: 1, ready: 1 },
      startedAt: now,
      finishedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: searchRuns.id });
  const searchRunId = run!.id;
  await db.insert(searchResults).values({
    runId: searchRunId,
    userId,
    canonicalJobId: sharedJobId,
    rank: 1,
    score: 80,
    coverage: 0.8,
    classification: 'ready',
    match: {} as never,
    createdAt: now,
  });

  const [sharedApplication, manualApplication] = await db
    .insert(applications)
    .values([
      {
        userId,
        canonicalJobId: sharedJobId,
        status: 'draft_ready',
        mode: 'auto',
        createdAt: now,
        updatedAt: now,
      },
      {
        userId,
        canonicalJobId: manualJobId,
        status: 'submitted_manual',
        mode: 'manual',
        manualReportedAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ])
    .returning({ id: applications.id });
  const sharedApplicationId = sharedApplication!.id;
  const manualApplicationId = manualApplication!.id;
  const [draft] = await db
    .insert(applicationDrafts)
    .values({
      applicationId: sharedApplicationId,
      userId,
      version: 1,
      cvAssetId,
      profileRevisionId: revision!.id,
      postingRevision: 'rev-1',
      answers: { resolved: [], confirmations: [] },
      expectedFields: [],
      consentChecklist: [{ id: 'cv_selected', label: 'A CV is selected', required: true, satisfied: true }],
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: applicationDrafts.id });
  await db
    .update(applications)
    .set({ currentDraftId: draft!.id })
    .where(eq(applications.id, sharedApplicationId));

  const expiresAt = new Date(now.getTime() + 3_600_000);
  const [consent] = await db
    .insert(consentReceipts)
    .values({
      userId,
      kind: 'auto_run',
      scope: {
        kind: 'auto_run',
        applicationIds: [sharedApplicationId],
        targets: [{ provider: 'sample_employer', tenant: 'acme-demo', employer: 'Acme Networks' }],
        cvAssetId,
        perRunCap: 5,
        perDayCap: 10,
        expiresAt: expiresAt.toISOString(),
        rules: structuredClone(RULES) as never,
        answerPolicy: ['Sensitive questions are never sent automatically.'],
        text: `Consent text shown to ${label}`,
      },
      textVersion: 'v1',
      grantedAt: now,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: consentReceipts.id });
  const [autoRun] = await db
    .insert(autoRuns)
    .values({
      userId,
      consentReceiptId: consent!.id,
      status: 'active',
      perRunCap: 5,
      perDayCap: 10,
      cvAssetId,
      rulesSnapshot: structuredClone(RULES) as never,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: autoRuns.id });
  const autoRunId = autoRun!.id;
  await db.insert(autoRunItems).values({
    runId: autoRunId,
    applicationId: sharedApplicationId,
    position: 0,
    state: 'pending',
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(applicationEvents).values([
    {
      userId,
      applicationId: sharedApplicationId,
      type: 'status_changed',
      fromStatus: 'shortlisted',
      toStatus: 'draft_ready',
      detail: { reason: `seed-${label}` },
      at: now,
    },
    { userId, runId: autoRunId, type: 'run_started', detail: {}, at: now },
  ]);
  await db.insert(userDailyCounters).values({ userId, day: '2026-12-06', sentCount: 1 });
  // The Auto apply switch, touched once and off again (no standing consent kept).
  await db.insert(autoApplySettings).values({ userId, enabled: false, createdAt: now, updatedAt: now });
  const [attempt] = await db
    .insert(applicationAttempts)
    .values({
      applicationId: manualApplicationId,
      userId,
      runId: autoRunId,
      attemptNo: 1,
      idempotencyKey: `jaa-${label}-key-0001`,
      provider: 'sample_employer',
      tenant: 'acme-demo',
      sourceJobId: `se-${label}`,
      draftVersion: 1,
      formRevision: 'form-1',
      status: 'accepted',
      requestHash: sha256Hex(`request-${label}`),
      preparedAt: now,
      sendingAt: now,
      finishedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: applicationAttempts.id });
  const [receipt] = await db
    .insert(providerReceipts)
    .values({
      attemptId: attempt!.id,
      applicationId: manualApplicationId,
      userId,
      provider: 'sample_employer',
      tenant: 'acme-demo',
      providerReceiptId: `rcpt-${label}`,
      acceptedAt: now,
      summary: {
        sourceJobId: `se-${label}`,
        formRevision: 'form-1',
        questionIds: ['q1'],
        cvAssetId,
        cvSha256: sha256Hex(`cv-${label}`),
        provider: { status: 'accepted' },
      },
      createdAt: now,
    })
    .returning({ id: providerReceipts.id });
  await db.insert(idempotencyKeys).values({
    userId,
    routeId: 'searchStart',
    key: `idem-${label}-0000000000`,
    requestHash: sha256Hex(`idem-${label}`),
    expiresAt,
    createdAt: now,
  });

  const queued = [
    await ctx.queue.enqueue(db, { kind: 'cv.process', payload: { cvAssetId } }),
    await ctx.queue.enqueue(db, { kind: 'search.execute', payload: { runId: searchRunId } }),
    await ctx.queue.enqueue(db, {
      kind: 'application.submit',
      payload: { applicationId: sharedApplicationId, runId: autoRunId },
    }),
    await ctx.queue.enqueue(db, { kind: 'application.reconcile', payload: { attemptId: attempt!.id } }),
  ];

  return {
    userId,
    email: created.email,
    accessToken: signedIn.accessToken,
    refreshToken: signedIn.refreshToken,
    sessionId: signedIn.sessionId,
    cvAssetId,
    storageKey,
    revisionId: revision!.id,
    searchRunId,
    manualJobId,
    sharedApplicationId,
    manualApplicationId,
    draftId: draft!.id,
    consentId: consent!.id,
    autoRunId,
    attemptId: attempt!.id,
    receiptId: receipt!.id,
    answerIds: [first.id, second.id, total.id],
    queuedJobIds: queued.map((job) => job.id),
  };
}

/** Every table with a direct owner column, and how many rows a user has in each. */
async function ownedRowCounts(userId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of Object.values(schema) as PgTable[]) {
    const columns = getTableColumns(table) as Record<string, PgColumn>;
    const owner = columns['userId'] ?? columns['ownerUserId'];
    if (owner === undefined) continue;
    const [row] = await ctx.db.select({ total: count() }).from(table).where(eq(owner, userId));
    out[getTableName(table)] = row?.total ?? 0;
  }
  const [self] = await ctx.db.select({ total: count() }).from(users).where(eq(users.id, userId));
  out['users'] = self?.total ?? 0;
  return out;
}

function get(accessToken: string, url: string): Promise<LightMyRequestResponse> {
  return app.inject({ method: 'GET', url, headers: bearer(accessToken) });
}

function deleteAccount(accessToken: string, body: unknown): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'DELETE',
    url: '/v1/account',
    headers: { ...bearer(accessToken), origin: EXTENSION_ORIGIN, 'content-type': 'application/json' },
    payload: JSON.stringify(body),
  });
}

async function exportOf(
  accessToken: string,
): Promise<{ response: LightMyRequestResponse; document: AccountExport }> {
  const response = await get(accessToken, '/v1/account/export');
  expect(response.statusCode, response.body).toBe(200);
  return { response, document: AccountExportSchema.parse(JSON.parse(response.body)) };
}

let a: Owned;
let b: Owned;

beforeAll(async () => {
  t = await createTestContext({ now: '2026-12-06T09:00:00.000Z' });
  ctx = t.ctx;
  app = buildApp(withConfig(ctx, { rateLimits: { general: { max: 100_000, windowSeconds: 60 } } }));
  await app.ready();
  const now = t.clock.now();
  const [shared] = await ctx.db
    .insert(canonicalJobs)
    .values(jobValues(now, 'Network Engineer', null))
    .returning({ id: canonicalJobs.id });
  sharedJobId = shared!.id;
  a = await seedOwned('A');
  b = await seedOwned('B');
});

afterAll(async () => {
  await app.close();
  await t.close();
});

describe('policy', () => {
  it('shows the effective policy to a signed-in user and nothing to anyone else', async () => {
    const response = await get(a.accessToken, '/v1/policy');
    expect(response.statusCode, response.body).toBe(200);
    const policy = PolicySchema.parse(response.json());
    expect(policy.env).toBe('test');
    expect(policy.killSwitch).toEqual({ global: false, providers: [] });
    expect(policy.providers.map((provider) => provider.id)).toEqual(
      expect.arrayContaining(['greenhouse', 'lever', 'ashby']),
    );
    const anonymous = await app.inject({ method: 'GET', url: '/v1/policy' });
    expect(anonymous.statusCode).toBe(401);
  });
});

describe('account export', () => {
  it('the test data covers every user-owned table', async () => {
    for (const owner of [a, b]) {
      const counts = await ownedRowCounts(owner.userId);
      const empty = Object.entries(counts).filter(([, total]) => total === 0);
      expect(empty, `tables without a row for ${owner.email}`).toEqual([]);
    }
  });

  it("is one JSON download holding the caller's rows of every exported kind, and only theirs", async () => {
    const { response, document } = await exportOf(a.accessToken);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toContain('attachment');
    expect(response.headers['content-disposition']).toContain(
      'job-application-assistant-export-2026-12-06.json',
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');

    expect(document.formatVersion).toBe(1);
    expect(document.exportedAt).toBe(t.clock.now().toISOString());
    expect(document.user).toMatchObject({ id: a.userId, email: a.email, displayName: 'Owner A' });
    expect(document.profileRevisions.map((row) => row.id)).toEqual([a.revisionId]);
    expect(document.profileRevisions[0]).toMatchObject({ status: 'approved', basedOnCvAssetId: a.cvAssetId });
    expect(document.preferences).toMatchObject({ version: 1, data: { targetTitles: ['Title of A'] } });
    // Superseded answers are part of the history the candidate owns.
    expect(document.answers.map((row) => row.id).sort()).toEqual([...a.answerIds].sort());
    expect(document.answers.filter((row) => row.key === 'notice_period').map((row) => row.value)).toEqual([
      { days: 30 },
      { days: 60 },
    ]);
    expect(document.resumes).toEqual([
      expect.objectContaining({
        id: a.cvAssetId,
        filename: 'cv-A.pdf',
        status: 'parsed',
        isActive: true,
        downloadPath: `/v1/resumes/${a.cvAssetId}/download`,
      }),
    ]);
    expect(document.searches.map((row) => row.id)).toEqual([a.searchRunId]);
    expect(document.searches[0]?.params.titles).toEqual(['Title of A']);
    expect(document.applications.map((row) => row.id).sort()).toEqual(
      [a.sharedApplicationId, a.manualApplicationId].sort(),
    );
    const sharedApplication = document.applications.find((row) => row.id === a.sharedApplicationId);
    expect(sharedApplication).toMatchObject({
      jobId: sharedJobId,
      status: 'draft_ready',
      bucket: 'ready',
      currentDraftId: a.draftId,
      job: { id: sharedJobId, title: 'Network Engineer', sourceKind: 'feed' },
    });
    // A's own route label applies to A's export.
    expect(sharedApplication?.job.route).toMatchObject({
      type: 'native',
      evidence: { source: 'user_label' },
    });
    expect(document.applications.find((row) => row.id === a.manualApplicationId)).toMatchObject({
      status: 'submitted_manual',
      bucket: 'manually_reported',
      job: { id: a.manualJobId, title: 'Manual import of A', sourceKind: 'manual' },
    });
    expect(document.drafts).toEqual([
      expect.objectContaining({
        id: a.draftId,
        applicationId: a.sharedApplicationId,
        fieldsSource: 'generic',
        cv: { resumeId: a.cvAssetId, filename: 'cv-A.pdf', versionNo: 1 },
        profileRevisionId: a.revisionId,
      }),
    ]);
    expect(document.events).toEqual([
      expect.objectContaining({
        applicationId: a.sharedApplicationId,
        type: 'status_changed',
        toStatus: 'draft_ready',
        detail: { reason: 'seed-A' },
      }),
    ]);
    expect(document.autoRuns).toEqual([
      expect.objectContaining({
        id: a.autoRunId,
        status: 'active',
        caps: { perRun: 5, perDay: 10 },
        counts: { total: 1, pending: 1, inFlight: 0, done: 0, review: 0, cancelled: 0, failed: 0 },
        items: [
          expect.objectContaining({
            applicationId: a.sharedApplicationId,
            state: 'pending',
            inFlight: false,
          }),
        ],
      }),
    ]);
    expect(document.consents).toEqual([
      expect.objectContaining({ id: a.consentId, kind: 'auto_run', textVersion: 'v1' }),
    ]);
    expect(document.consents[0]?.scope).toMatchObject({ text: 'Consent text shown to A' });
    expect(document.autoApply).toEqual({
      enabled: false,
      enabledAt: null,
      consentReceiptId: null,
      updatedAt: t.clock.now().toISOString(),
    });
    expect(document.receipts).toEqual([
      expect.objectContaining({
        id: a.receiptId,
        applicationId: a.manualApplicationId,
        providerReceiptId: 'rcpt-A',
      }),
    ]);
    expect(document.sessions.map((row) => row.id)).toEqual([a.sessionId]);

    // Nothing of B, and no credential material of anyone.
    const text = response.body;
    for (const foreign of [
      b.userId,
      b.email,
      b.cvAssetId,
      b.revisionId,
      b.searchRunId,
      b.manualJobId,
      b.sharedApplicationId,
      b.manualApplicationId,
      b.draftId,
      b.consentId,
      b.autoRunId,
      b.receiptId,
      b.sessionId,
      ...b.answerIds,
      'Title of B',
      'cv-B.pdf',
      'rcpt-B',
      'Manual import of B',
      'Consent text shown to B',
      'seed-B',
    ]) {
      expect(text, `export of A must not contain ${foreign}`).not.toContain(foreign);
    }
    const [session] = await ctx.db.select().from(authSessions).where(eq(authSessions.id, a.sessionId));
    for (const secret of [
      a.accessToken,
      a.refreshToken,
      session!.accessTokenHash,
      'jaa_at_',
      'jaa_rt_',
      'TokenHash',
    ]) {
      expect(text).not.toContain(secret);
    }
    // The storage key is an internal address, not the candidate's data: the download path is given instead.
    expect(text).not.toContain(a.storageKey);
  });

  it("gives B the mirror image: B's rows, the source's route for the shared job, nothing of A", async () => {
    const { response, document } = await exportOf(b.accessToken);
    expect(document.user.id).toBe(b.userId);
    expect(document.applications.find((row) => row.id === b.sharedApplicationId)?.job.route).toMatchObject({
      type: 'external',
      evidence: { source: 'source_metadata' },
    });
    expect(document.answers.map((row) => row.id).sort()).toEqual([...b.answerIds].sort());
    for (const foreign of [
      a.userId,
      a.email,
      a.cvAssetId,
      a.autoRunId,
      a.receiptId,
      'Title of A',
      'seed-A',
    ]) {
      expect(response.body).not.toContain(foreign);
    }
  });

  it('exports an account that has nothing yet, and records the export without content', async () => {
    const { subject } = await createUser(ctx);
    const fresh = await signInAs(ctx, subject);
    const { document } = await exportOf(fresh.accessToken);
    expect(document).toMatchObject({
      preferences: null,
      profileRevisions: [],
      answers: [],
      resumes: [],
      searches: [],
      applications: [],
      drafts: [],
      events: [],
      autoRuns: [],
      consents: [],
      autoApply: null,
      receipts: [],
    });
    expect(document.sessions).toHaveLength(1);
    const audit = await ctx.db.select().from(auditEvents).where(eq(auditEvents.userId, fresh.userId));
    expect(audit.filter((row) => row.type === 'account.exported').map((row) => row.meta)).toEqual([{}]);
  });

  it('needs a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/v1/account/export' });
    expect(response.statusCode).toBe(401);
    expect(errorOf(response).code).toBe('unauthenticated');
  });
});

describe('account deletion', () => {
  it('refuses without the exact typed confirmation and changes nothing', async () => {
    const before = await ownedRowCounts(a.userId);
    for (const body of [
      {},
      { confirm: 'delete my account' },
      { confirm: 'DELETE MY ACCOUNT ' },
      { confirm: true },
      { confirm: 'DELETE MY ACCOUNT', userId: b.userId },
    ]) {
      const response = await deleteAccount(a.accessToken, body);
      expect(response.statusCode, JSON.stringify(body)).toBe(400);
      expect(errorOf(response).code).toBe('validation_failed');
    }
    expect((await app.inject({ method: 'DELETE', url: '/v1/account' })).statusCode).toBe(401);
    expect(await ownedRowCounts(a.userId)).toEqual(before);
    expect((await get(a.accessToken, '/v1/me')).statusCode).toBe(200);
  });

  it('removes every row of the user, queues the purge of their files and leaves everyone else alone', async () => {
    const strayKey = `quarantine/${a.userId}/3f2b0c1e-8a4d-4c6b-9e2f-1a2b3c4d5e6f/original.pdf`;
    await t.storage.put(strayKey, Buffer.from('interrupted upload'), { contentType: 'application/pdf' });
    const beforeB = await ownedRowCounts(b.userId);
    const refreshTokensOfA = await ctx.db
      .select({ id: authRefreshTokens.id })
      .from(authRefreshTokens)
      .where(eq(authRefreshTokens.sessionId, a.sessionId));
    expect(refreshTokensOfA.length).toBeGreaterThan(0);
    t.clock.advance(30_000);
    const deletedAt = t.clock.now();

    const response = await deleteAccount(a.accessToken, { confirm: 'DELETE MY ACCOUNT' });
    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe('');

    // Every table with an owner column, without exception.
    const after = await ownedRowCounts(a.userId);
    expect(Object.entries(after).filter(([, total]) => total !== 0)).toEqual([]);
    // Rows owned through another row.
    expect(
      await ctx.db.select().from(authRefreshTokens).where(eq(authRefreshTokens.sessionId, a.sessionId)),
    ).toEqual([]);
    expect(await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.runId, a.autoRunId))).toEqual([]);
    expect(
      await ctx.db.select().from(jobSourceAliases).where(eq(jobSourceAliases.canonicalJobId, a.manualJobId)),
    ).toEqual([]);
    expect(await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.id, a.manualJobId))).toEqual([]);

    // The shared feed job is nobody's: it stays, and so does everything of B.
    expect(await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.id, sharedJobId))).toHaveLength(
      1,
    );
    expect(await ownedRowCounts(b.userId)).toEqual(beforeB);
    expect(await ctx.db.select().from(autoRunItems).where(eq(autoRunItems.runId, b.autoRunId))).toHaveLength(
      1,
    );
    const [runOfB] = await ctx.db.select().from(autoRuns).where(eq(autoRuns.id, b.autoRunId));
    expect(runOfB?.status).toBe('active');

    // Queued work that named A's rows is gone; B's is still queued.
    const remaining = await ctx.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(inArray(jobs.id, [...a.queuedJobIds, ...b.queuedJobIds]));
    expect(remaining.map((row) => row.id).sort()).toEqual([...b.queuedJobIds].sort());

    // The files: one purge job for the keys the rows named, one for what was found under the prefixes.
    const purges = await ctx.db.select().from(jobs).where(eq(jobs.kind, 'storage.purge'));
    const purgeKeys = purges.map((job) => (job.payload as { keys: string[] }).keys);
    expect(purgeKeys).toHaveLength(2);
    expect(purgeKeys).toEqual(expect.arrayContaining([[a.storageKey], [strayKey]]));
    expect(purges.every((job) => job.status === 'queued')).toBe(true);
    expect(JSON.stringify(purgeKeys)).not.toContain(b.userId);

    // The tombstone holds a hash and counts, nothing personal.
    const tombstones = await ctx.db.select().from(accountDeletions);
    expect(tombstones).toHaveLength(1);
    expect(tombstones[0]).toMatchObject({
      userRefHash: accountUserRefHash(a.userId),
      objectsPurged: 1,
    });
    expect(tombstones[0]?.requestedAt.toISOString()).toBe(deletedAt.toISOString());
    expect(tombstones[0]?.completedAt?.toISOString()).toBe(deletedAt.toISOString());
    expect(JSON.stringify(tombstones)).not.toContain(a.userId);
    expect(JSON.stringify(tombstones)).not.toContain(a.email);

    const deletions = await ctx.db.select().from(auditEvents).where(eq(auditEvents.type, 'account.deleted'));
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.userId).toBeNull();
    expect(deletions[0]?.meta).toMatchObject({ objects: 1, runsStopped: 1, attemptsInFlight: 0 });
    expect(JSON.stringify(deletions)).not.toContain(a.email);
    expect(t.logger.rawText()).not.toContain(a.email);
  });

  it('makes the old tokens useless', async () => {
    for (const url of ['/v1/me', '/v1/account/export', '/v1/preferences', '/v1/answers']) {
      const response = await get(a.accessToken, url);
      expect(response.statusCode, url).toBe(401);
      expect(errorOf(response).code).toBe('unauthenticated');
    }
    const refreshed = await app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      headers: { origin: EXTENSION_ORIGIN, 'content-type': 'application/json' },
      payload: JSON.stringify({ refreshToken: a.refreshToken }),
    });
    expect(refreshed.statusCode).toBe(401);
    const again = await deleteAccount(a.accessToken, { confirm: 'DELETE MY ACCOUNT' });
    expect(again.statusCode).toBe(401);

    // B is still signed in and still has everything.
    const me = await get(b.accessToken, '/v1/me');
    expect(me.statusCode).toBe(200);
    expect(me.json().user.id).toBe(b.userId);
    const { document } = await exportOf(b.accessToken);
    expect(document.applications).toHaveLength(2);
    expect(document.resumes).toHaveLength(1);
  });

  it('deletes an account that owns nothing but its sign-in', async () => {
    const { subject } = await createUser(ctx);
    const fresh = await signInAs(ctx, subject);
    const purgesBefore = await ctx.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(eq(jobs.kind, 'storage.purge'));
    expect((await deleteAccount(fresh.accessToken, { confirm: 'DELETE MY ACCOUNT' })).statusCode).toBe(204);
    expect(await ctx.db.select().from(users).where(eq(users.id, fresh.userId))).toEqual([]);
    const purgesAfter = await ctx.db.select({ id: jobs.id }).from(jobs).where(eq(jobs.kind, 'storage.purge'));
    // Nothing to purge, so nothing is queued.
    expect(purgesAfter).toHaveLength(purgesBefore.length);
    expect((await get(fresh.accessToken, '/v1/me')).statusCode).toBe(401);
  });
});
