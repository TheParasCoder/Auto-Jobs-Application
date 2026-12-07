import { randomUUID } from 'node:crypto';

import { APPLICATION_EVENT_TYPES, RUN_EVENT_TYPES } from '@jaa/contracts/enums';
import { eq, getTableColumns, sql } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  applicationAttempts,
  applicationDrafts,
  applicationEvents,
  applications,
  auditEvents,
  authRefreshTokens,
  authSessions,
  authTransactions,
  autoApplySettings,
  autoRunItems,
  autoRuns,
  candidateProfiles,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  cvExtractions,
  type Db,
  dbErrorInfo,
  idempotencyKeys,
  isCheckViolation,
  isForeignKeyViolation,
  isNotNullViolation,
  isUniqueViolation,
  jobs,
  jobSourceAliases,
  killSwitches,
  profileRevisions,
  providerGrants,
  providerReceipts,
  schema,
  searchPreferences,
  searchResults,
  sourceBoards,
  userDailyCounters,
  userJobLinks,
  users,
  verifiedAnswers,
} from '../src/index';
import { createTestDb, type TestDb, truncateAll } from '../src/testing';
import {
  at,
  EMPTY,
  insertApplication,
  insertAttempt,
  insertAutoRun,
  insertConsentReceipt,
  insertCvAsset,
  insertJob,
  insertProfileRevision,
  insertSearchRun,
  insertUser,
  MINUTE,
  rejection,
  T0,
} from './factories';

let testDb: TestDb;
let db: Db;

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
});
afterAll(async () => {
  await testDb.close();
});
beforeEach(async () => {
  await truncateAll(db);
});

/** Bypasses the TypeScript enum of a column, the way a bug or a hand-written statement would. */
function unchecked<T>(value: string): T {
  return value as T;
}

describe('unique constraints', () => {
  it('users: one account per (issuer, subject); the same subject under another issuer is another account', async () => {
    await insertUser(db, 'subject-1');
    const error = await rejection(() => insertUser(db, 'subject-1'));
    expect(isUniqueViolation(error)).toBe(true);
    expect(isUniqueViolation(error, 'users_issuer_subject_uq')).toBe(true);
    expect(isUniqueViolation(error, 'some_other_constraint')).toBe(false);
    expect(isForeignKeyViolation(error)).toBe(false);
    expect(dbErrorInfo(error)).toEqual({ code: '23505', constraint: 'users_issuer_subject_uq' });

    await db
      .insert(users)
      .values({ issuer: 'https://other.example.test', subject: 'subject-1', email: 'x@example.test' });
    // Email is not an identity: two accounts may share one.
    await db
      .insert(users)
      .values({ issuer: 'https://other.example.test', subject: 'subject-2', email: 'x@example.test' });
    expect(await db.$count(users)).toBe(3);
  });

  it('profile_revisions: one draft and one approved revision per user', async () => {
    const user = await insertUser(db);
    const other = await insertUser(db);
    await insertProfileRevision(db, user, 1, 'approved');
    await insertProfileRevision(db, user, 2, 'draft');

    const secondDraft = await rejection(() => insertProfileRevision(db, user, 3, 'draft'));
    expect(isUniqueViolation(secondDraft, 'profile_revisions_one_draft_uq')).toBe(true);
    const secondApproved = await rejection(() => insertProfileRevision(db, user, 3, 'approved'));
    expect(isUniqueViolation(secondApproved, 'profile_revisions_one_approved_uq')).toBe(true);
    const sameNumber = await rejection(() => insertProfileRevision(db, user, 2, 'superseded'));
    expect(isUniqueViolation(sameNumber, 'profile_revisions_user_id_revision_no_uq')).toBe(true);

    // Any number of superseded revisions, and other users are unaffected.
    await insertProfileRevision(db, user, 3, 'superseded');
    await insertProfileRevision(db, user, 4, 'superseded');
    await insertProfileRevision(db, other, 1, 'draft');
    await insertProfileRevision(db, other, 2, 'approved');

    // Approving the draft is only possible after the approved one is superseded.
    const promote = await rejection(() =>
      db.update(profileRevisions).set({ status: 'approved' }).where(eq(profileRevisions.revisionNo, 2)),
    );
    expect(isUniqueViolation(promote)).toBe(true);
  });

  it('applications: one per (user, canonical job)', async () => {
    const user = await insertUser(db);
    const other = await insertUser(db);
    const job = await insertJob(db);
    await insertApplication(db, user, job);
    const error = await rejection(() => insertApplication(db, user, job));
    expect(isUniqueViolation(error, 'applications_user_id_canonical_job_id_uq')).toBe(true);
    await insertApplication(db, other, job);
    await insertApplication(db, user, await insertJob(db));
  });

  it('application_attempts: at most one open attempt per application', async () => {
    const user = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));
    const otherApplication = await insertApplication(db, user, await insertJob(db));

    await insertAttempt(db, user, application, 1, 'failed_transport');
    await insertAttempt(db, user, application, 2, 'rejected');
    const open = await insertAttempt(db, user, application, 3, 'prepared');

    for (const status of ['prepared', 'sending', 'unknown', 'accepted'] as const) {
      const error = await rejection(() => insertAttempt(db, user, application, 4, status));
      expect(isUniqueViolation(error, 'application_attempts_one_open_uq')).toBe(true);
    }
    const sameNumber = await rejection(() => insertAttempt(db, user, application, 3, 'rejected'));
    expect(isUniqueViolation(sameNumber, 'application_attempts_application_id_attempt_no_uq')).toBe(true);

    // The open attempt keeps the slot through every open status ...
    for (const status of ['sending', 'unknown', 'accepted'] as const) {
      await db.update(applicationAttempts).set({ status }).where(eq(applicationAttempts.id, open));
      const error = await rejection(() => insertAttempt(db, user, application, 4, 'prepared'));
      expect(isUniqueViolation(error, 'application_attempts_one_open_uq')).toBe(true);
    }
    // ... and only a closed one frees it. Other applications are independent.
    await db
      .update(applicationAttempts)
      .set({ status: 'failed_transport' })
      .where(eq(applicationAttempts.id, open));
    await insertAttempt(db, user, application, 4, 'prepared');
    await insertAttempt(db, user, otherApplication, 1, 'prepared');

    // A closed attempt cannot be reopened next to the open one.
    const reopen = await rejection(() =>
      db.update(applicationAttempts).set({ status: 'sending' }).where(eq(applicationAttempts.id, open)),
    );
    expect(isUniqueViolation(reopen, 'application_attempts_one_open_uq')).toBe(true);
  });

  it('provider_receipts: one per application, one per attempt, one per provider receipt id', async () => {
    const user = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));
    const firstAttempt = await insertAttempt(db, user, application, 1, 'rejected');
    const secondAttempt = await insertAttempt(db, user, application, 2, 'accepted');
    const receipt = (attemptId: string, applicationId: string, providerReceiptId: string) =>
      db.insert(providerReceipts).values({
        attemptId,
        applicationId,
        userId: user,
        provider: 'sample_employer',
        tenant: 'acme',
        providerReceiptId,
        acceptedAt: T0,
        summary: EMPTY.receiptSummary,
      });

    await receipt(secondAttempt, application, 'r-1');
    const perApplication = await rejection(() => receipt(firstAttempt, application, 'r-2'));
    expect(isUniqueViolation(perApplication, 'provider_receipts_application_id_uq')).toBe(true);

    const otherApplication = await insertApplication(db, user, await insertJob(db));
    const perAttempt = await rejection(() => receipt(secondAttempt, otherApplication, 'r-3'));
    expect(isUniqueViolation(perAttempt, 'provider_receipts_attempt_id_uq')).toBe(true);

    const otherAttempt = await insertAttempt(db, user, otherApplication, 1, 'accepted');
    const perProviderId = await rejection(() => receipt(otherAttempt, otherApplication, 'r-1'));
    expect(isUniqueViolation(perProviderId, 'provider_receipts_provider_tenant_receipt_id_uq')).toBe(true);
    await receipt(otherAttempt, otherApplication, 'r-4');
  });

  it('auto_runs: one open run per user', async () => {
    const user = await insertUser(db);
    const other = await insertUser(db);
    const consent = await insertConsentReceipt(db, user);
    await insertAutoRun(db, user, consent, 'completed');
    await insertAutoRun(db, user, consent, 'stopped');
    await insertAutoRun(db, user, consent, 'expired');
    const open = await insertAutoRun(db, user, consent, 'active');

    for (const status of ['active', 'paused', 'stopping'] as const) {
      const error = await rejection(() => insertAutoRun(db, user, consent, status));
      expect(isUniqueViolation(error, 'auto_runs_one_open_per_user_uq')).toBe(true);
    }
    for (const status of ['paused', 'stopping'] as const) {
      await db.update(autoRuns).set({ status }).where(eq(autoRuns.id, open));
      const error = await rejection(() => insertAutoRun(db, user, consent, 'active'));
      expect(isUniqueViolation(error, 'auto_runs_one_open_per_user_uq')).toBe(true);
    }
    await db.update(autoRuns).set({ status: 'stopped' }).where(eq(autoRuns.id, open));
    await insertAutoRun(db, user, consent, 'active');
    await insertAutoRun(db, other, await insertConsentReceipt(db, other), 'active');
  });

  it('job_source_aliases: one per (provider, tenant, source job id)', async () => {
    const job = await insertJob(db);
    const alias = (provider: 'greenhouse' | 'lever', tenant: string, sourceJobId: string) =>
      db.insert(jobSourceAliases).values({
        canonicalJobId: job,
        provider,
        tenant,
        sourceJobId,
        canonicalUrl: 'https://jobs.example.test/1',
        urlHash: 'c'.repeat(64),
        lastSeenAt: T0,
      });
    await alias('greenhouse', 'acme', '1');
    const error = await rejection(() => alias('greenhouse', 'acme', '1'));
    expect(isUniqueViolation(error, 'job_source_aliases_provider_tenant_source_job_id_uq')).toBe(true);
    await alias('greenhouse', 'acme', '2');
    await alias('greenhouse', 'globex', '1');
    await alias('lever', 'acme', '1');
    // The same identity on ANOTHER shared job is still the same identity.
    const otherJob = await insertJob(db);
    const onOtherJob = await rejection(() =>
      db.insert(jobSourceAliases).values({
        canonicalJobId: otherJob,
        provider: 'greenhouse',
        tenant: 'acme',
        sourceJobId: '1',
        canonicalUrl: 'https://jobs.example.test/1',
        urlHash: 'c'.repeat(64),
        lastSeenAt: T0,
      }),
    );
    expect(isUniqueViolation(onOtherJob, 'job_source_aliases_provider_tenant_source_job_id_uq')).toBe(true);
  });

  it('source_boards (provider, tenant), verified_answers per scope, live grants, idempotency keys', async () => {
    const board = () =>
      db.insert(sourceBoards).values({ provider: 'lever', tenant: 'acme', companyName: 'Acme' });
    await board();
    expect(isUniqueViolation(await rejection(board), 'source_boards_provider_tenant_uq')).toBe(true);

    const user = await insertUser(db);
    const answer = (supersededAt: Date | null) =>
      db.insert(verifiedAnswers).values({
        userId: user,
        key: 'notice_period',
        scope: {},
        scopeHash: 'hash-1',
        state: 'unknown',
        source: 'user',
        reusePermission: 'always',
        approvedAt: T0,
        supersededAt,
      });
    await answer(T0);
    await answer(at(MINUTE));
    await answer(null);
    expect(isUniqueViolation(await rejection(() => answer(null)), 'verified_answers_current_uq')).toBe(true);

    const grant = (revokedAt: Date | null) =>
      db.insert(providerGrants).values({
        provider: 'sample_employer',
        tenant: 'acme',
        capability: 'submit',
        scope: { maxPerRun: null, maxPerDay: null, note: null },
        environment: 'test',
        isFixture: true,
        grantedBy: 'operator',
        evidenceRef: 'fixture',
        grantedAt: T0,
        revokedAt,
      });
    await grant(T0);
    await grant(null);
    expect(isUniqueViolation(await rejection(() => grant(null)), 'provider_grants_live_uq')).toBe(true);

    const key = () =>
      db.insert(idempotencyKeys).values({
        userId: user,
        routeId: 'applicationCreate',
        key: 'k'.repeat(16),
        requestHash: 'd'.repeat(64),
        expiresAt: at(MINUTE),
      });
    await key();
    expect(isUniqueViolation(await rejection(key), 'idempotency_keys_user_id_route_id_key_uq')).toBe(true);
  });
});

describe('check constraints', () => {
  it('reject unknown statuses and kinds', async () => {
    const user = await insertUser(db);
    const job = await insertJob(db);
    const application = await insertApplication(db, user, job);
    const consent = await insertConsentReceipt(db, user);

    const cases: [string, () => Promise<unknown>][] = [
      [
        'users_status_ck',
        () =>
          db
            .insert(users)
            .values({ issuer: 'i', subject: 's', email: 'e@example.test', status: unchecked('banned') }),
      ],
      [
        'applications_status_ck',
        () =>
          db
            .update(applications)
            .set({ status: unchecked('sent') })
            .where(eq(applications.id, application)),
      ],
      [
        'applications_mode_ck',
        () =>
          db
            .update(applications)
            .set({ mode: unchecked('robot') })
            .where(eq(applications.id, application)),
      ],
      ['application_attempts_status_ck', () => insertAttempt(db, user, application, 1, unchecked('done'))],
      ['auto_runs_status_ck', () => insertAutoRun(db, user, consent, unchecked('running'))],
      ['profile_revisions_status_ck', () => insertProfileRevision(db, user, 1, unchecked('published'))],
      [
        'canonical_jobs_status_ck',
        () =>
          db
            .update(canonicalJobs)
            .set({ status: unchecked('closed') })
            .where(eq(canonicalJobs.id, job)),
      ],
      [
        'canonical_jobs_route_type_ck',
        () =>
          db
            .update(canonicalJobs)
            .set({ routeType: unchecked('easy') })
            .where(eq(canonicalJobs.id, job)),
      ],
      [
        'cv_assets_status_ck',
        async () => {
          const asset = await insertCvAsset(db, user);
          await db
            .update(cvAssets)
            .set({ status: unchecked('ok') })
            .where(eq(cvAssets.id, asset));
        },
      ],
      [
        'jobs_status_ck',
        () =>
          db.insert(jobs).values({
            kind: 'maintenance.sweep',
            payload: {},
            runAt: T0,
            status: unchecked('paused'),
          }),
      ],
      [
        'jobs_kind_ck',
        () => db.insert(jobs).values({ kind: unchecked('shell.exec'), payload: {}, runAt: T0 }),
      ],
      [
        'source_boards_provider_ck',
        () =>
          db.insert(sourceBoards).values({ provider: unchecked('linkedin'), tenant: 't', companyName: 'c' }),
      ],
      [
        'application_events_type_ck',
        () =>
          db
            .insert(applicationEvents)
            .values({ userId: user, applicationId: application, type: unchecked('hacked'), at: T0 }),
      ],
      [
        'consent_receipts_kind_ck',
        () =>
          db.insert(consentReceipts).values({
            userId: user,
            kind: unchecked('everything'),
            scope: EMPTY.consentScope,
            textVersion: 'v1',
            grantedAt: T0,
          }),
      ],
      [
        'kill_switches_scope_ck',
        () => db.insert(killSwitches).values({ scope: 'provider:linkedin', updatedBy: 'operator' }),
      ],
    ];

    for (const [constraint, attempt] of cases) {
      const error = await rejection(attempt);
      expect(dbErrorInfo(error), constraint).toEqual({ code: '23514', constraint });
      expect(isCheckViolation(error, constraint), constraint).toBe(true);
      expect(isUniqueViolation(error), constraint).toBe(false);
    }

    await db.insert(killSwitches).values({ scope: 'global', updatedBy: 'operator' });
    await db.insert(killSwitches).values({ scope: 'provider:sample_employer', updatedBy: 'operator' });
  });

  it('a manual job always has an owner and a feed job never has one', async () => {
    const user = await insertUser(db);
    const feed = await insertJob(db);
    const manual = await insertJob(db, user);

    // Changing the kind alone leaves the pair inconsistent ...
    const manualWithoutOwner = await rejection(() =>
      db.update(canonicalJobs).set({ sourceKind: 'manual' }).where(eq(canonicalJobs.id, feed)),
    );
    expect(isCheckViolation(manualWithoutOwner, 'canonical_jobs_owner_ck')).toBe(true);
    const feedWithOwner = await rejection(() =>
      db.update(canonicalJobs).set({ sourceKind: 'feed' }).where(eq(canonicalJobs.id, manual)),
    );
    expect(isCheckViolation(feedWithOwner, 'canonical_jobs_owner_ck')).toBe(true);
    // ... and the owner itself can never be changed (test/ownership.int.test.ts has the full set).
    const makeShared = await rejection(() =>
      db.update(canonicalJobs).set({ ownerUserId: null }).where(eq(canonicalJobs.id, manual)),
    );
    expect(isCheckViolation(makeShared, 'canonical_jobs_owner_immutable_ck')).toBe(true);
  });

  it('the run counter cannot pass its cap or go below zero; events need a subject', async () => {
    const user = await insertUser(db);
    const run = await insertAutoRun(db, user, await insertConsentReceipt(db, user));
    await db.update(autoRuns).set({ sentCount: 5 }).where(eq(autoRuns.id, run));
    for (const sentCount of [6, -1]) {
      const error = await rejection(() => db.update(autoRuns).set({ sentCount }).where(eq(autoRuns.id, run)));
      expect(isCheckViolation(error, 'auto_runs_sent_count_ck')).toBe(true);
    }

    await db.insert(userDailyCounters).values({ userId: user, day: '2026-06-01', sentCount: 1 });
    const negative = await rejection(() => db.update(userDailyCounters).set({ sentCount: -1 }));
    expect(isCheckViolation(negative, 'user_daily_counters_sent_count_ck')).toBe(true);
    const sameDay = await rejection(() =>
      db.insert(userDailyCounters).values({ userId: user, day: '2026-06-01' }),
    );
    expect(isUniqueViolation(sameDay, 'user_daily_counters_pk')).toBe(true);

    const orphanEvent = await rejection(() =>
      db.insert(applicationEvents).values({ userId: user, type: 'run_started', at: T0 }),
    );
    expect(isCheckViolation(orphanEvent, 'application_events_subject_ck')).toBe(true);
    // A run-level event has a run and no application.
    await db.insert(applicationEvents).values({ userId: user, runId: run, type: 'run_started', at: T0 });
  });

  it('the subject of an event follows from its type', async () => {
    const user = await insertUser(db);
    const run = await insertAutoRun(db, user, await insertConsentReceipt(db, user));
    const application = await insertApplication(db, user, await insertJob(db));
    const event = (values: Partial<typeof applicationEvents.$inferInsert>) =>
      db.insert(applicationEvents).values({ userId: user, type: 'status_changed', at: T0, ...values });

    // Every run-level type: a run, and no application.
    for (const type of RUN_EVENT_TYPES) {
      await event({ type, runId: run });
      const withApplication = await rejection(() => event({ type, runId: run, applicationId: application }));
      expect(isCheckViolation(withApplication, 'application_events_subject_ck'), type).toBe(true);
      const withoutRun = await rejection(() => event({ type, applicationId: application }));
      expect(isCheckViolation(withoutRun, 'application_events_subject_ck'), type).toBe(true);
    }
    // Every other type: an application, with or without the run it happened in.
    for (const type of APPLICATION_EVENT_TYPES) {
      await event({ type, applicationId: application });
      await event({ type, applicationId: application, runId: run });
      const runOnly = await rejection(() => event({ type, runId: run }));
      expect(isCheckViolation(runOnly, 'application_events_subject_ck'), type).toBe(true);
    }
  });
});

describe('foreign keys and error classification', () => {
  it('reports foreign-key and not-null violations without exposing the statement', async () => {
    const missingUser = await rejection(() => insertApplication(db, randomUUID(), randomUUID()));
    expect(isForeignKeyViolation(missingUser)).toBe(true);
    expect(isUniqueViolation(missingUser)).toBe(false);

    const user = await insertUser(db);
    const missingJob = await rejection(() => insertApplication(db, user, randomUUID()));
    expect(isForeignKeyViolation(missingJob, 'applications_canonical_job_id_canonical_jobs_id_fk')).toBe(
      true,
    );

    const notNull = await rejection(() =>
      db.execute(sql`insert into users (issuer, subject) values ('i', 's')`),
    );
    expect(isNotNullViolation(notNull)).toBe(true);

    // The helper returns the code and the constraint only: nothing that could carry a parameter.
    expect(Object.keys(dbErrorInfo(missingJob) ?? {}).sort()).toEqual(['code', 'constraint']);
    expect(dbErrorInfo(new Error('not a database error'))).toBeNull();
  });

  it('a job with applications cannot be deleted on its own; a consent receipt with a run cannot either', async () => {
    const user = await insertUser(db);
    const job = await insertJob(db);
    await insertApplication(db, user, job);
    const deleteJob = await rejection(() => db.delete(canonicalJobs).where(eq(canonicalJobs.id, job)));
    expect(isForeignKeyViolation(deleteJob, 'applications_canonical_job_id_canonical_jobs_id_fk')).toBe(true);

    const consent = await insertConsentReceipt(db, user);
    await insertAutoRun(db, user, consent);
    const deleteConsent = await rejection(() =>
      db.delete(consentReceipts).where(eq(consentReceipts.id, consent)),
    );
    expect(isForeignKeyViolation(deleteConsent, 'auto_runs_consent_receipt_id_user_id_fk')).toBe(true);
  });

  it('application_events.seq is a strictly increasing cursor the caller cannot set', async () => {
    const user = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));
    const inserted = await db
      .insert(applicationEvents)
      .values([
        { userId: user, applicationId: application, type: 'status_changed', at: T0 },
        { userId: user, applicationId: application, type: 'draft_prepared', at: T0 },
        { userId: user, applicationId: application, type: 'handoff_opened', at: T0 },
      ])
      .returning({ seq: applicationEvents.seq });
    const seqs = inserted.map((row) => row.seq);
    expect(seqs.every((seq) => typeof seq === 'number')).toBe(true);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    expect(new Set(seqs).size).toBe(3);

    // Later statements and other users continue the same sequence (gaps are allowed, order is not).
    const other = await insertUser(db);
    const otherApplication = await insertApplication(db, other, await insertJob(db));
    let last = Math.max(...seqs);
    for (const [userId, applicationId] of [
      [other, otherApplication],
      [user, application],
      [other, otherApplication],
    ] as const) {
      const [row] = await db
        .insert(applicationEvents)
        .values({ userId, applicationId, type: 'status_changed', at: T0 })
        .returning({ seq: applicationEvents.seq });
      expect(row?.seq).toBeGreaterThan(last);
      last = row?.seq ?? last;
    }

    const forced = await rejection(() =>
      db.execute(
        sql`insert into application_events (seq, user_id, application_id, type, at) values (1, ${user}, ${application}, 'status_changed', ${T0.toISOString()})`,
      ),
    );
    expect(dbErrorInfo(forced)?.code).toBe('428C9');
  });
});

/** Everything one candidate can own, in every table. Returns the ids the assertions need. */
async function seedEverything(db: Db, subject: string, feedJob: string, board: string) {
  const user = await insertUser(db, subject);

  const [session] = await db
    .insert(authSessions)
    .values({
      userId: user,
      accessTokenHash: `at-${subject}`,
      accessExpiresAt: at(MINUTE),
      expiresAt: at(60 * MINUTE),
      lastUsedAt: T0,
    })
    .returning({ id: authSessions.id });
  await db
    .insert(authRefreshTokens)
    .values({ sessionId: session!.id, tokenHash: `rt-${subject}`, expiresAt: at(60 * MINUTE) });
  await db.insert(authTransactions).values({
    provider: 'dev',
    stateHash: `state-${subject}`,
    nonce: 'n',
    extRedirectUri: 'https://ext.example.test/cb',
    extState: 's',
    extCodeChallenge: 'c',
    userId: user,
    expiresAt: at(MINUTE),
  });
  await db.insert(auditEvents).values({ userId: user, type: 'sign_in', at: T0 });

  const cv = await insertCvAsset(db, user);
  await db
    .insert(cvExtractions)
    .values({ cvAssetId: cv, userId: user, parserVersion: '1', data: EMPTY.profile });
  const revision = await insertProfileRevision(db, user, 1, 'approved');
  await db.update(profileRevisions).set({ basedOnCvAssetId: cv }).where(eq(profileRevisions.id, revision));
  await db.insert(candidateProfiles).values({ userId: user, activeCvAssetId: cv });
  await db.insert(searchPreferences).values({ userId: user, data: EMPTY.preferences });
  await db.insert(verifiedAnswers).values({
    userId: user,
    key: 'notice_period',
    scope: {},
    scopeHash: 'h',
    state: 'unknown',
    source: 'user',
    reusePermission: 'always',
    approvedAt: T0,
  });

  const manualJob = await insertJob(db, user);
  await db.insert(jobSourceAliases).values({
    canonicalJobId: manualJob,
    provider: 'manual',
    tenant: user,
    sourceJobId: 'm-1',
    canonicalUrl: 'https://jobs.example.test/m',
    urlHash: 'e'.repeat(64),
    lastSeenAt: T0,
  });
  await db.insert(jobSourceAliases).values({
    canonicalJobId: feedJob,
    boardId: board,
    provider: 'greenhouse',
    tenant: 'acme',
    sourceJobId: `feed-${subject}`,
    canonicalUrl: 'https://jobs.example.test/f',
    urlHash: 'f'.repeat(64),
    lastSeenAt: T0,
  });
  await db.insert(userJobLinks).values([
    { userId: user, canonicalJobId: manualJob, mergedIntoJobId: feedJob, routeLabel: 'external' },
    { userId: user, canonicalJobId: feedJob, mergedIntoJobId: manualJob, dismissedDuplicateOf: manualJob },
  ]);

  const searchRun = await insertSearchRun(db, user);
  await db.insert(searchResults).values(
    [manualJob, feedJob].map((canonicalJobId, index) => ({
      runId: searchRun,
      userId: user,
      canonicalJobId,
      rank: index + 1,
      score: 87.5,
      coverage: 0.875,
      classification: 'ready' as const,
      match: EMPTY.match,
    })),
  );

  const consent = await insertConsentReceipt(db, user);
  const run = await insertAutoRun(db, user, consent);
  await db.update(autoRuns).set({ cvAssetId: cv }).where(eq(autoRuns.id, run));
  await db
    .insert(autoApplySettings)
    .values({ userId: user, enabled: true, consentReceiptId: consent, enabledAt: T0 });

  const applicationIds: string[] = [];
  for (const [index, job] of [manualJob, feedJob].entries()) {
    const application = await insertApplication(db, user, job);
    applicationIds.push(application);
    const [draft] = await db
      .insert(applicationDrafts)
      .values({
        applicationId: application,
        userId: user,
        version: 1,
        cvAssetId: cv,
        profileRevisionId: revision,
        postingRevision: 'rev-1',
        answers: EMPTY.draftAnswers,
        expectedFields: EMPTY.expectedFields,
        consentChecklist: EMPTY.consentChecklist,
        status: 'ready',
      })
      .returning({ id: applicationDrafts.id });
    await db
      .update(applications)
      .set({ currentDraftId: draft!.id, runId: run })
      .where(eq(applications.id, application));
    await db.insert(applicationEvents).values([
      { userId: user, applicationId: application, runId: run, type: 'status_changed', at: T0 },
      { userId: user, runId: run, type: 'run_started', at: T0 },
    ]);
    await db.insert(autoRunItems).values({ runId: run, applicationId: application, position: index });
    const attempt = await insertAttempt(db, user, application, 1, 'accepted');
    await db.insert(providerReceipts).values({
      attemptId: attempt,
      applicationId: application,
      userId: user,
      provider: 'sample_employer',
      tenant: 'acme',
      providerReceiptId: `receipt-${subject}-${index}`,
      acceptedAt: T0,
      summary: EMPTY.receiptSummary,
    });
  }

  await db.insert(userDailyCounters).values({ userId: user, day: '2026-06-01', sentCount: 2 });
  await db.insert(idempotencyKeys).values({
    userId: user,
    routeId: 'applicationCreate',
    key: `key-${subject}`.padEnd(16, 'x'),
    requestHash: 'd'.repeat(64),
    expiresAt: at(MINUTE),
  });

  return { user, manualJob, cv };
}

async function rowCounts(db: Db): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [name, table] of Object.entries(schema)) counts[name] = await db.$count(table);
  return counts;
}

describe('deleting a user', () => {
  it('removes every row they own in ONE statement, including private manual jobs; shared data survives', async () => {
    const [board] = await db
      .insert(sourceBoards)
      .values({ provider: 'greenhouse', tenant: 'acme', companyName: 'Acme Networks' })
      .returning({ id: sourceBoards.id });
    const feedJob = await insertJob(db);
    await db.insert(jobs).values({ kind: 'maintenance.sweep', payload: {}, runAt: T0 });

    // What the database holds with only the other candidate in it ...
    const other = await seedEverything(db, 'other', feedJob, board!.id);
    const withOtherOnly = await rowCounts(db);
    // ... is exactly what must be left after the first candidate comes and goes.
    const leaving = await seedEverything(db, 'leaving', feedJob, board!.id);
    const withBoth = await rowCounts(db);

    // Guard against a vacuous test: the leaving candidate really had rows in every user-owned table.
    const ownedTables = Object.entries(schema).filter(([, table]) => {
      const columns: Record<string, PgColumn> = getTableColumns(table as PgTable);
      return 'userId' in columns || 'ownerUserId' in columns;
    });
    expect(ownedTables.length).toBeGreaterThanOrEqual(22);
    for (const [name] of ownedTables) {
      expect(withBoth[name], name).toBeGreaterThan(withOtherOnly[name] ?? 0);
    }
    for (const name of ['authRefreshTokens', 'autoRunItems', 'jobSourceAliases']) {
      expect(withBoth[name], name).toBeGreaterThan(withOtherOnly[name] ?? 0);
    }

    const deleted = await db.delete(users).where(eq(users.id, leaving.user)).returning({ id: users.id });
    expect(deleted).toEqual([{ id: leaving.user }]);

    const after = await rowCounts(db);
    // The audit trail outlives the account, detached from it; and the leaving candidate's alias of the
    // SHARED feed job is shared data, so it stays as well.
    expect(after).toEqual({
      ...withOtherOnly,
      auditEvents: (withOtherOnly['auditEvents'] ?? 0) + 1,
      jobSourceAliases: (withOtherOnly['jobSourceAliases'] ?? 0) + 1,
    });
    const audit = await db.select({ userId: auditEvents.userId }).from(auditEvents);
    expect(audit.map((row) => row.userId).sort()).toEqual([other.user, null].sort());

    // No row anywhere still points at the deleted user.
    for (const [name, table] of ownedTables) {
      const columns: Record<string, PgColumn> = getTableColumns(table as PgTable);
      const column = columns['userId'] ?? columns['ownerUserId'];
      if (column === undefined) throw new Error(`no owner column on ${name}`);
      expect(await db.$count(table, eq(column, leaving.user)), name).toBe(0);
    }

    // The private manual job is gone; the shared feed job, the board and the other candidate are intact.
    expect(await db.$count(canonicalJobs, eq(canonicalJobs.id, leaving.manualJob))).toBe(0);
    expect(await db.$count(canonicalJobs, eq(canonicalJobs.id, feedJob))).toBe(1);
    expect(await db.$count(canonicalJobs, eq(canonicalJobs.id, other.manualJob))).toBe(1);
    expect(await db.$count(sourceBoards)).toBe(1);
    expect(await db.$count(applications, eq(applications.userId, other.user))).toBe(2);
    expect(await db.$count(jobs)).toBe(1);

    // The other candidate's link that pointed at nothing of the leaving user is untouched.
    const links = await db.select().from(userJobLinks).where(eq(userJobLinks.userId, other.user));
    expect(links).toHaveLength(2);
    expect(links.every((link) => link.mergedIntoJobId !== null)).toBe(true);
  });

  it('SET NULL references are cleared when a CV is deleted on its own', async () => {
    const [board] = await db
      .insert(sourceBoards)
      .values({ provider: 'greenhouse', tenant: 'acme', companyName: 'Acme Networks' })
      .returning({ id: sourceBoards.id });
    const seeded = await seedEverything(db, 'cv-owner', await insertJob(db), board!.id);

    await db.delete(cvAssets).where(eq(cvAssets.id, seeded.cv));
    expect(await db.$count(cvExtractions)).toBe(0);
    const [profile] = await db.select().from(candidateProfiles);
    expect(profile?.activeCvAssetId).toBeNull();
    const drafts = await db.select({ cvAssetId: applicationDrafts.cvAssetId }).from(applicationDrafts);
    expect(drafts).toEqual([{ cvAssetId: null }, { cvAssetId: null }]);
    const [run] = await db.select({ cvAssetId: autoRuns.cvAssetId }).from(autoRuns);
    expect(run?.cvAssetId).toBeNull();
    const [revision] = await db.select({ cv: profileRevisions.basedOnCvAssetId }).from(profileRevisions);
    expect(revision?.cv).toBeNull();

    // A board can be removed without losing the jobs it listed.
    await db.delete(sourceBoards).where(eq(sourceBoards.id, board!.id));
    const aliases = await db.select({ boardId: jobSourceAliases.boardId }).from(jobSourceAliases);
    expect(aliases).toHaveLength(2);
    expect(aliases.every((alias) => alias.boardId === null)).toBe(true);
  });

  it('typed columns round-trip: numeric as number, date as string, timestamps as Date', async () => {
    const [board] = await db
      .insert(sourceBoards)
      .values({ provider: 'greenhouse', tenant: 'acme', companyName: 'Acme Networks' })
      .returning({ id: sourceBoards.id });
    const seeded = await seedEverything(db, 'types', await insertJob(db), board!.id);

    const [result] = await db.select().from(searchResults).limit(1);
    expect(result?.score).toBe(87.5);
    expect(result?.coverage).toBe(0.875);
    const [counter] = await db.select().from(userDailyCounters);
    expect(counter).toEqual({ userId: seeded.user, day: '2026-06-01', sentCount: 2 });
    const [session] = await db.select().from(authSessions);
    expect(session?.lastUsedAt).toEqual(T0);
    expect(session?.createdAt).toBeInstanceOf(Date);
  });
});
