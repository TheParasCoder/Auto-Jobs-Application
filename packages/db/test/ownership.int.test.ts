// The database is the last guard between two candidates: these tests write the rows a bug in a
// repository function could write (a child of user B under a parent of user A) and expect the
// database to refuse every one of them. Most of the guards live in the hand-written migration
// 0001_ownership_guards.sql, so this file is also what keeps that migration honest.
import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  applicationAttempts,
  applicationDrafts,
  applicationEvents,
  applications,
  autoRunItems,
  autoRuns,
  candidateProfiles,
  canonicalJobs,
  cvAssets,
  cvExtractions,
  type Db,
  dbErrorInfo,
  isCheckViolation,
  isForeignKeyViolation,
  isUniqueViolation,
  jobSourceAliases,
  profileRevisions,
  providerReceipts,
  searchResults,
  userJobLinks,
  users,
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

/** Two candidates, each with one of everything a child row can point at. */
async function twoCandidates() {
  const make = async (subject: string) => {
    const user = await insertUser(db, subject);
    const cv = await insertCvAsset(db, user);
    const revision = await insertProfileRevision(db, user, 1, 'approved');
    const consent = await insertConsentReceipt(db, user);
    const run = await insertAutoRun(db, user, consent);
    const searchRun = await insertSearchRun(db, user);
    const privateJob = await insertJob(db, user);
    return { user, cv, revision, consent, run, searchRun, privateJob };
  };
  const sharedJob = await insertJob(db);
  const a = await make('candidate-a');
  const b = await make('candidate-b');
  const applicationOfA = await insertApplication(db, a.user, sharedJob);
  const applicationOfB = await insertApplication(db, b.user, sharedJob);
  return { a, b, sharedJob, applicationOfA, applicationOfB };
}

function draftValues(applicationId: string, userId: string, version = 1) {
  return {
    applicationId,
    userId,
    version,
    postingRevision: 'rev-1',
    answers: EMPTY.draftAnswers,
    expectedFields: EMPTY.expectedFields,
    consentChecklist: EMPTY.consentChecklist,
    status: 'ready' as const,
  };
}

function receiptValues(attemptId: string, applicationId: string, userId: string) {
  return {
    attemptId,
    applicationId,
    userId,
    provider: 'sample_employer' as const,
    tenant: 'acme',
    providerReceiptId: randomUUID(),
    acceptedAt: T0,
    summary: EMPTY.receiptSummary,
  };
}

function searchResultValues(runId: string, userId: string, canonicalJobId: string) {
  return {
    runId,
    userId,
    canonicalJobId,
    rank: 1,
    score: 50,
    coverage: 0.5,
    classification: 'ready' as const,
    match: EMPTY.match,
  };
}

function aliasValues(canonicalJobId: string, provider: 'greenhouse' | 'manual', tenant: string) {
  return {
    canonicalJobId,
    provider,
    tenant,
    sourceJobId: 'posting-1',
    canonicalUrl: 'https://jobs.example.test/1',
    urlHash: 'c'.repeat(64),
    lastSeenAt: T0,
  };
}

async function expectForeignKey(action: () => Promise<unknown>, constraint: string): Promise<void> {
  const error = await rejection(action);
  expect(dbErrorInfo(error), constraint).toEqual({ code: '23503', constraint });
  expect(isForeignKeyViolation(error, constraint)).toBe(true);
}

describe('a child row cannot belong to another user than its parent', () => {
  it('drafts, attempts, receipts and events of an application', async () => {
    const { a, b, applicationOfA, applicationOfB } = await twoCandidates();

    await expectForeignKey(
      () => db.insert(applicationDrafts).values(draftValues(applicationOfA, b.user)),
      'application_drafts_application_id_user_id_fk',
    );
    await expectForeignKey(
      () => insertAttempt(db, b.user, applicationOfA, 1),
      'application_attempts_application_id_user_id_fk',
    );
    await expectForeignKey(
      () =>
        db
          .insert(applicationEvents)
          .values({ userId: a.user, applicationId: applicationOfB, type: 'status_changed', at: T0 }),
      'application_events_application_id_user_id_fk',
    );

    // A receipt names the application of ITS attempt, and the owner of that application.
    const attemptOfA = await insertAttempt(db, a.user, applicationOfA, 1, 'accepted');
    await expectForeignKey(
      () => db.insert(providerReceipts).values(receiptValues(attemptOfA, applicationOfB, b.user)),
      'provider_receipts_attempt_id_application_id_fk',
    );
    await expectForeignKey(
      () => db.insert(providerReceipts).values(receiptValues(attemptOfA, applicationOfA, b.user)),
      'provider_receipts_application_id_user_id_fk',
    );

    // The owner's own rows are accepted.
    await db.insert(applicationDrafts).values(draftValues(applicationOfA, a.user));
    await db.insert(providerReceipts).values(receiptValues(attemptOfA, applicationOfA, a.user));
    await db
      .insert(applicationEvents)
      .values({ userId: a.user, applicationId: applicationOfA, type: 'status_changed', at: T0 });
  });

  it('CVs and profile revisions: extraction, active CV, revision source, draft, run', async () => {
    const { a, b, applicationOfA } = await twoCandidates();

    await expectForeignKey(
      () =>
        db
          .insert(cvExtractions)
          .values({ cvAssetId: b.cv, userId: a.user, parserVersion: '1', data: EMPTY.profile }),
      'cv_extractions_cv_asset_id_user_id_fk',
    );
    await expectForeignKey(
      () => db.insert(candidateProfiles).values({ userId: a.user, activeCvAssetId: b.cv }),
      'candidate_profiles_active_cv_asset_id_user_id_fk',
    );
    await expectForeignKey(
      () =>
        db
          .update(profileRevisions)
          .set({ basedOnCvAssetId: b.cv })
          .where(eq(profileRevisions.id, a.revision)),
      'profile_revisions_based_on_cv_asset_id_user_id_fk',
    );
    await expectForeignKey(
      () => db.insert(applicationDrafts).values({ ...draftValues(applicationOfA, a.user), cvAssetId: b.cv }),
      'application_drafts_cv_asset_id_user_id_fk',
    );
    await expectForeignKey(
      () =>
        db
          .insert(applicationDrafts)
          .values({ ...draftValues(applicationOfA, a.user), profileRevisionId: b.revision }),
      'application_drafts_profile_revision_id_user_id_fk',
    );
    await expectForeignKey(
      () => db.update(autoRuns).set({ cvAssetId: b.cv }).where(eq(autoRuns.id, a.run)),
      'auto_runs_cv_asset_id_user_id_fk',
    );

    // The owner's own references are accepted.
    await db.insert(candidateProfiles).values({ userId: a.user, activeCvAssetId: a.cv });
    await db
      .update(profileRevisions)
      .set({ basedOnCvAssetId: a.cv })
      .where(eq(profileRevisions.id, a.revision));
    await db
      .insert(applicationDrafts)
      .values({ ...draftValues(applicationOfA, a.user), cvAssetId: a.cv, profileRevisionId: a.revision });
    await db.update(autoRuns).set({ cvAssetId: a.cv }).where(eq(autoRuns.id, a.run));
  });

  it('runs: consent receipt, items, and every run_id', async () => {
    const { a, b, applicationOfA, applicationOfB } = await twoCandidates();
    await db.update(autoRuns).set({ status: 'completed' }).where(eq(autoRuns.id, a.run));

    // A run needs the candidate's OWN consent receipt.
    await expectForeignKey(
      () => insertAutoRun(db, a.user, b.consent),
      'auto_runs_consent_receipt_id_user_id_fk',
    );

    // An item joins a run and an application of one user.
    await expectForeignKey(
      () => db.insert(autoRunItems).values({ runId: a.run, applicationId: applicationOfB, position: 0 }),
      'auto_run_items_same_owner_fk',
    );
    const [item] = await db
      .insert(autoRunItems)
      .values({ runId: a.run, applicationId: applicationOfA, position: 0 })
      .returning({ id: autoRunItems.id });
    await expectForeignKey(
      () => db.update(autoRunItems).set({ runId: b.run }).where(eq(autoRunItems.id, item!.id)),
      'auto_run_items_same_owner_fk',
    );
    // A parent that does not exist is still reported by the ordinary foreign key.
    const missingRun = await rejection(() =>
      db.insert(autoRunItems).values({ runId: randomUUID(), applicationId: applicationOfA, position: 1 }),
    );
    expect(isForeignKeyViolation(missingRun, 'auto_run_items_run_id_auto_runs_id_fk')).toBe(true);

    // run_id on events, applications and attempts: an existing run of the same user.
    await expectForeignKey(
      () =>
        db.insert(applicationEvents).values({ userId: a.user, runId: b.run, type: 'run_started', at: T0 }),
      'application_events_run_id_user_id_fk',
    );
    await expectForeignKey(
      () =>
        db
          .insert(applicationEvents)
          .values({ userId: a.user, runId: randomUUID(), type: 'run_started', at: T0 }),
      'application_events_run_id_user_id_fk',
    );
    await expectForeignKey(
      () => db.update(applications).set({ runId: b.run }).where(eq(applications.id, applicationOfA)),
      'applications_run_id_user_id_fk',
    );
    await expectForeignKey(
      () => db.update(applications).set({ runId: randomUUID() }).where(eq(applications.id, applicationOfA)),
      'applications_run_id_user_id_fk',
    );
    const attempt = await insertAttempt(db, a.user, applicationOfA, 1);
    await expectForeignKey(
      () => db.update(applicationAttempts).set({ runId: b.run }).where(eq(applicationAttempts.id, attempt)),
      'application_attempts_run_id_user_id_fk',
    );

    // The owner's own run is accepted everywhere.
    await db.insert(applicationEvents).values([
      { userId: a.user, runId: a.run, type: 'run_started', at: T0 },
      { userId: a.user, runId: a.run, applicationId: applicationOfA, type: 'status_changed', at: T0 },
    ]);
    await db.update(applications).set({ runId: a.run }).where(eq(applications.id, applicationOfA));
    await db.update(applicationAttempts).set({ runId: a.run }).where(eq(applicationAttempts.id, attempt));
  });

  it('a search result belongs to the owner of its search run', async () => {
    const { a, b, sharedJob } = await twoCandidates();
    await expectForeignKey(
      () => db.insert(searchResults).values(searchResultValues(b.searchRun, a.user, sharedJob)),
      'search_results_run_id_user_id_fk',
    );
    await db.insert(searchResults).values(searchResultValues(a.searchRun, a.user, sharedJob));
  });
});

describe('a private manual job is referenced by its owner only', () => {
  it('applications, user-job links and search results of another user are refused', async () => {
    const { a, b, sharedJob } = await twoCandidates();

    await expectForeignKey(() => insertApplication(db, a.user, b.privateJob), 'applications_job_visible_fk');
    await expectForeignKey(
      () => db.insert(userJobLinks).values({ userId: a.user, canonicalJobId: b.privateJob }),
      'user_job_links_job_visible_fk',
    );
    await expectForeignKey(
      () =>
        db
          .insert(userJobLinks)
          .values({ userId: a.user, canonicalJobId: sharedJob, mergedIntoJobId: b.privateJob }),
      'user_job_links_job_visible_fk',
    );
    await expectForeignKey(
      () =>
        db
          .insert(userJobLinks)
          .values({ userId: a.user, canonicalJobId: sharedJob, dismissedDuplicateOf: b.privateJob }),
      'user_job_links_job_visible_fk',
    );
    await expectForeignKey(
      () => db.insert(searchResults).values(searchResultValues(a.searchRun, a.user, b.privateJob)),
      'search_results_job_visible_fk',
    );
    await expectForeignKey(
      () =>
        db.insert(searchResults).values({
          ...searchResultValues(a.searchRun, a.user, sharedJob),
          probableDuplicateOf: b.privateJob,
        }),
      'search_results_job_visible_fk',
    );

    // An update cannot move a row there either.
    const ownApplication = await insertApplication(db, a.user, a.privateJob);
    await expectForeignKey(
      () =>
        db
          .update(applications)
          .set({ canonicalJobId: b.privateJob })
          .where(eq(applications.id, ownApplication)),
      'applications_job_visible_fk',
    );
    const [link] = await db
      .insert(userJobLinks)
      .values({ userId: a.user, canonicalJobId: sharedJob, mergedIntoJobId: a.privateJob })
      .returning({ id: userJobLinks.id });
    await expectForeignKey(
      () =>
        db.update(userJobLinks).set({ mergedIntoJobId: b.privateJob }).where(eq(userJobLinks.id, link!.id)),
      'user_job_links_job_visible_fk',
    );

    // The owner's own private job and every shared job stay usable.
    await db.insert(userJobLinks).values({ userId: b.user, canonicalJobId: b.privateJob });
    await db
      .insert(searchResults)
      .values([
        searchResultValues(a.searchRun, a.user, a.privateJob),
        { ...searchResultValues(a.searchRun, a.user, sharedJob), probableDuplicateOf: a.privateJob },
      ]);
  });

  it('the owner of a job, an application or a run never changes', async () => {
    const { a, b, sharedJob, applicationOfA } = await twoCandidates();
    const immutable = async (action: () => Promise<unknown>, constraint: string) => {
      expect(isCheckViolation(await rejection(action), constraint), constraint).toBe(true);
    };

    // Not to another user, not to "shared" (even with the source kind changed in the same statement).
    await immutable(
      () => db.update(canonicalJobs).set({ ownerUserId: b.user }).where(eq(canonicalJobs.id, a.privateJob)),
      'canonical_jobs_owner_immutable_ck',
    );
    await immutable(
      () =>
        db
          .update(canonicalJobs)
          .set({ ownerUserId: null, sourceKind: 'feed' })
          .where(eq(canonicalJobs.id, a.privateJob)),
      'canonical_jobs_owner_immutable_ck',
    );
    await immutable(
      () =>
        db
          .update(canonicalJobs)
          .set({ ownerUserId: a.user, sourceKind: 'manual' })
          .where(eq(canonicalJobs.id, sharedJob)),
      'canonical_jobs_owner_immutable_ck',
    );
    await immutable(
      () => db.update(applications).set({ userId: b.user }).where(eq(applications.id, applicationOfA)),
      'applications_owner_immutable_ck',
    );
    await immutable(
      () => db.update(autoRuns).set({ userId: b.user }).where(eq(autoRuns.id, a.run)),
      'auto_runs_owner_immutable_ck',
    );

    // Writing the same owner again is not a change.
    await db.update(canonicalJobs).set({ ownerUserId: a.user }).where(eq(canonicalJobs.id, a.privateJob));
    await db.update(applications).set({ userId: a.user }).where(eq(applications.id, applicationOfA));
  });
});

describe('job_source_aliases: shared identities and private imports are separate namespaces', () => {
  it('the owner of an alias is always the owner of its job, whatever the caller writes', async () => {
    const { a, b, sharedJob } = await twoCandidates();
    const ownerOf = async (id: string) => {
      const [row] = await db
        .select({ owner: jobSourceAliases.ownerUserId })
        .from(jobSourceAliases)
        .where(eq(jobSourceAliases.id, id));
      return row?.owner;
    };

    // The way @jaa/core writes them today: no owner given.
    const [privateAlias] = await db
      .insert(jobSourceAliases)
      .values(aliasValues(a.privateJob, 'manual', a.user))
      .returning({ id: jobSourceAliases.id, owner: jobSourceAliases.ownerUserId });
    expect(privateAlias?.owner).toBe(a.user);
    const [sharedAlias] = await db
      .insert(jobSourceAliases)
      .values(aliasValues(sharedJob, 'greenhouse', 'acme'))
      .returning({ id: jobSourceAliases.id, owner: jobSourceAliases.ownerUserId });
    expect(sharedAlias?.owner).toBeNull();

    // A wrong owner in the statement is corrected, on insert and on update.
    const [forged] = await db
      .insert(jobSourceAliases)
      .values({ ...aliasValues(b.privateJob, 'manual', 'anything'), ownerUserId: a.user })
      .returning({ id: jobSourceAliases.id, owner: jobSourceAliases.ownerUserId });
    expect(forged?.owner).toBe(b.user);
    await db
      .update(jobSourceAliases)
      .set({ ownerUserId: b.user })
      .where(eq(jobSourceAliases.id, privateAlias!.id));
    expect(await ownerOf(privateAlias!.id)).toBe(a.user);
  });

  it('a private job cannot carry a provider identity, and a shared job cannot carry a manual one', async () => {
    const { a, sharedJob } = await twoCandidates();

    // The alias a feed refresh would find "by reliable identity" cannot sit on a private job ...
    const realIdentityOnPrivateJob = await rejection(() =>
      db.insert(jobSourceAliases).values(aliasValues(a.privateJob, 'greenhouse', 'acme')),
    );
    expect(isCheckViolation(realIdentityOnPrivateJob, 'job_source_aliases_owner_ck')).toBe(true);
    // ... a shared alias cannot be moved onto one ...
    const [shared] = await db
      .insert(jobSourceAliases)
      .values(aliasValues(sharedJob, 'greenhouse', 'acme'))
      .returning({ id: jobSourceAliases.id });
    const moved = await rejection(() =>
      db
        .update(jobSourceAliases)
        .set({ canonicalJobId: a.privateJob })
        .where(eq(jobSourceAliases.id, shared!.id)),
    );
    expect(isCheckViolation(moved, 'job_source_aliases_owner_ck')).toBe(true);
    // ... and `manual` is never the provider of a shared job.
    const manualOnSharedJob = await rejection(() =>
      db.insert(jobSourceAliases).values(aliasValues(sharedJob, 'manual', 'acme')),
    );
    expect(isCheckViolation(manualOnSharedJob, 'job_source_aliases_owner_ck')).toBe(true);
  });

  it('two candidates can import the same link; one candidate cannot import it twice', async () => {
    const { a, b } = await twoCandidates();
    // The same provider, tenant and source job id on purpose: only the owner differs.
    await db.insert(jobSourceAliases).values(aliasValues(a.privateJob, 'manual', 'shared-tenant'));
    await db.insert(jobSourceAliases).values(aliasValues(b.privateJob, 'manual', 'shared-tenant'));

    const secondJobOfA = await insertJob(db, a.user);
    const again = await rejection(() =>
      db.insert(jobSourceAliases).values(aliasValues(secondJobOfA, 'manual', 'shared-tenant')),
    );
    expect(isUniqueViolation(again, 'job_source_aliases_provider_tenant_source_job_id_uq')).toBe(true);
    expect(await db.$count(jobSourceAliases)).toBe(2);
  });
});

describe('deleting parents with the composite keys in place', () => {
  it('a CV or a profile revision deleted on its own clears the reference and keeps the row and its owner', async () => {
    const { a, applicationOfA } = await twoCandidates();
    await db.insert(candidateProfiles).values({ userId: a.user, activeCvAssetId: a.cv });
    await db.update(autoRuns).set({ cvAssetId: a.cv }).where(eq(autoRuns.id, a.run));
    const draftRevision = await insertProfileRevision(db, a.user, 2, 'draft');
    await db
      .update(profileRevisions)
      .set({ basedOnCvAssetId: a.cv })
      .where(eq(profileRevisions.id, draftRevision));
    await db
      .insert(applicationDrafts)
      .values({ ...draftValues(applicationOfA, a.user), cvAssetId: a.cv, profileRevisionId: draftRevision });

    await db.delete(cvAssets).where(eq(cvAssets.id, a.cv));
    await db.delete(profileRevisions).where(eq(profileRevisions.id, draftRevision));

    expect(await db.select().from(applicationDrafts)).toMatchObject([
      { userId: a.user, applicationId: applicationOfA, cvAssetId: null, profileRevisionId: null },
    ]);
    expect(await db.select().from(candidateProfiles)).toMatchObject([
      { userId: a.user, activeCvAssetId: null },
    ]);
    const [run] = await db.select().from(autoRuns).where(eq(autoRuns.id, a.run));
    expect(run).toMatchObject({ userId: a.user, cvAssetId: null });
  });

  it('a run deleted on its own takes its events and items with it and clears run_id elsewhere', async () => {
    const { a, b, applicationOfA } = await twoCandidates();
    const attempt = await insertAttempt(db, a.user, applicationOfA, 1);
    await db.update(applications).set({ runId: a.run }).where(eq(applications.id, applicationOfA));
    await db.update(applicationAttempts).set({ runId: a.run }).where(eq(applicationAttempts.id, attempt));
    await db.insert(autoRunItems).values({ runId: a.run, applicationId: applicationOfA, position: 0 });
    await db.insert(applicationEvents).values([
      { userId: a.user, runId: a.run, type: 'run_started', at: T0 },
      { userId: a.user, applicationId: applicationOfA, type: 'status_changed', at: T0 },
      { userId: b.user, runId: b.run, type: 'run_started', at: T0 },
    ]);

    await db.delete(autoRuns).where(eq(autoRuns.id, a.run));

    expect(await db.$count(autoRunItems)).toBe(0);
    const events = await db
      .select({ userId: applicationEvents.userId, type: applicationEvents.type })
      .from(applicationEvents)
      .orderBy(applicationEvents.seq);
    expect(events).toEqual([
      { userId: a.user, type: 'status_changed' },
      { userId: b.user, type: 'run_started' },
    ]);
    const [application] = await db.select().from(applications).where(eq(applications.id, applicationOfA));
    expect(application).toMatchObject({ userId: a.user, runId: null });
    const [attemptRow] = await db.select().from(applicationAttempts);
    expect(attemptRow).toMatchObject({ userId: a.user, runId: null });
  });

  it('one candidate can be deleted while the other holds rows on the same shared job', async () => {
    const { a, b, sharedJob, applicationOfA, applicationOfB } = await twoCandidates();
    for (const [who, application] of [
      [a, applicationOfA],
      [b, applicationOfB],
    ] as const) {
      await db.update(applications).set({ runId: who.run }).where(eq(applications.id, application));
      await db.insert(autoRunItems).values({ runId: who.run, applicationId: application, position: 0 });
      const attempt = await insertAttempt(db, who.user, application, 1, 'accepted');
      await db.update(applicationAttempts).set({ runId: who.run }).where(eq(applicationAttempts.id, attempt));
      await db.insert(providerReceipts).values(receiptValues(attempt, application, who.user));
      await db.insert(applicationEvents).values([
        { userId: who.user, runId: who.run, type: 'run_started', at: T0 },
        { userId: who.user, runId: who.run, applicationId: application, type: 'attempt_accepted', at: T0 },
      ]);
      await db.insert(jobSourceAliases).values(aliasValues(who.privateJob, 'manual', who.user));
      await db.insert(userJobLinks).values({
        userId: who.user,
        canonicalJobId: sharedJob,
        mergedIntoJobId: who.privateJob,
      });
    }

    await db.delete(users).where(eq(users.id, b.user));

    expect(await db.$count(users)).toBe(1);
    expect(await db.$count(applications)).toBe(1);
    expect(await db.$count(autoRuns)).toBe(1);
    expect(await db.$count(providerReceipts)).toBe(1);
    expect(await db.$count(applicationEvents)).toBe(2);
    expect(await db.$count(jobSourceAliases)).toBe(1);
    expect(await db.$count(canonicalJobs)).toBe(2); // the shared job and A's private one
    const [link] = await db.select().from(userJobLinks);
    expect(link).toMatchObject({ userId: a.user, mergedIntoJobId: a.privateJob });
  });
});

describe('the hand-written migration', () => {
  it('created every guard the schema notes promise', async () => {
    const triggers = await db.execute<{ name: string }>(
      sql`select tgname as name from pg_trigger where not tgisinternal order by tgname`,
    );
    expect(triggers.rows.map((row) => row.name)).toEqual([
      'application_events_seq_order',
      'applications_job_visible',
      'applications_owner_immutable',
      'auto_run_items_same_owner',
      'auto_runs_owner_immutable',
      'canonical_jobs_owner_immutable',
      'job_source_aliases_owner',
      'search_results_job_visible',
      'user_job_links_job_visible',
    ]);

    // Composite keys of nullable references: SET NULL must name the reference column only.
    const keys = await db.execute<{ name: string; definition: string }>(
      sql`select conname as name, pg_get_constraintdef(oid) as definition from pg_constraint
          where contype = 'f' and confdeltype = 'n' and array_length(conkey, 1) = 2 order by conname`,
    );
    expect(keys.rows.map((row) => row.name)).toEqual([
      'application_attempts_run_id_user_id_fk',
      'application_drafts_cv_asset_id_user_id_fk',
      'application_drafts_profile_revision_id_user_id_fk',
      'applications_run_id_user_id_fk',
      'auto_runs_cv_asset_id_user_id_fk',
      'candidate_profiles_active_cv_asset_id_user_id_fk',
      'profile_revisions_based_on_cv_asset_id_user_id_fk',
    ]);
    for (const key of keys.rows) {
      expect(key.definition, key.name).toMatch(/ON DELETE SET NULL \((?!user_id)\w+\)/);
    }
  });

  it('no user-owned child is left with a single-column key to an owned parent', async () => {
    // Every foreign key to a parent that has a (id, user_id) unique constraint must either be the
    // composite ownership key, or be accompanied by one on the same column.
    const result = await db.execute<{ child: string; col: string }>(sql`
      with owned_parents as (
        select conrelid as rel from pg_constraint
        where contype = 'u' and conname like '%\\_id\\_user\\_id\\_uq' escape '\\'
      ),
      fks as (
        select c.conrelid, c.confrelid, c.conkey, c.conname
        from pg_constraint c where c.contype = 'f' and c.confrelid in (select rel from owned_parents)
      )
      select single.conrelid::regclass::text as child, a.attname::text as col
      from fks single
      join pg_attribute a on a.attrelid = single.conrelid and a.attnum = single.conkey[1]
      where array_length(single.conkey, 1) = 1
        and not exists (
          select 1 from fks composite
          where composite.conrelid = single.conrelid and composite.confrelid = single.confrelid
            and array_length(composite.conkey, 1) = 2 and composite.conkey[1] = single.conkey[1]
        )
      order by 1, 2
    `);
    // auto_run_items has no user_id: its two parents are tied together by a trigger instead.
    expect(result.rows).toEqual([
      { child: 'auto_run_items', col: 'application_id' },
      { child: 'auto_run_items', col: 'run_id' },
    ]);
  });

  it('keeps the event lock inside the transaction that wrote the event', async () => {
    const user = await insertUser(db);
    const application = await insertApplication(db, user, await insertJob(db));
    const heldLocks = async (handle: Db) => {
      const result = await handle.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`,
      );
      return result.rows[0]?.n ?? -1;
    };
    await db.transaction(async (tx) => {
      expect(await heldLocks(tx)).toBe(0);
      await tx
        .insert(applicationEvents)
        .values({ userId: user, applicationId: application, type: 'status_changed', at: at(MINUTE) });
      expect(await heldLocks(tx)).toBe(1);
    });
    // Released at commit: nothing leaks into the pooled connection.
    await db.transaction(async (tx) => {
      expect(await heldLocks(tx)).toBe(0);
    });
  });
});
