// Minimal valid rows for the database tests. The JSON documents are empty on purpose: these tests
// are about constraints and queue behaviour, never about document contents.
import { randomUUID } from 'node:crypto';

import type {
  ConsentChecklist,
  ConsentScope,
  DraftAnswers,
  ExpectedFields,
  MatchResult,
  Preferences,
  ProfileData,
  ReceiptSummary,
  RouteEvidence,
  RulesSnapshot,
  SearchCounts,
  SearchParams,
} from '@jaa/contracts';

import {
  applicationAttempts,
  applications,
  autoRuns,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  type Db,
  profileRevisions,
  searchRuns,
  users,
} from '../src/index';

export const T0 = new Date('2026-06-01T10:00:00.000Z');

export function at(offsetMs: number): Date {
  return new Date(T0.getTime() + offsetMs);
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;

// Typed empties: one place for the casts.
export const EMPTY = {
  profile: {} as ProfileData,
  preferences: {} as Preferences,
  routeEvidence: {} as RouteEvidence,
  searchParams: {} as SearchParams,
  searchCounts: {} as SearchCounts,
  match: {} as MatchResult,
  draftAnswers: {} as DraftAnswers,
  expectedFields: [] as ExpectedFields,
  consentChecklist: [] as unknown as ConsentChecklist,
  consentScope: {} as ConsentScope,
  rules: {} as RulesSnapshot,
  receiptSummary: {} as ReceiptSummary,
};

function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('insert returned no row');
  return row;
}

export async function insertUser(db: Db, subject: string = randomUUID()): Promise<string> {
  const rows = await db
    .insert(users)
    .values({ issuer: 'https://issuer.example.test', subject, email: `${subject}@example.test` })
    .returning({ id: users.id });
  return first(rows).id;
}

export async function insertJob(db: Db, ownerUserId: string | null = null): Promise<string> {
  const rows = await db
    .insert(canonicalJobs)
    .values({
      ownerUserId,
      sourceKind: ownerUserId === null ? 'feed' : 'manual',
      company: 'Acme Networks',
      companyNorm: 'acme networks',
      title: 'Network Engineer',
      titleNorm: 'network engineer',
      descriptionText: 'Synthetic posting.',
      routeType: 'unknown',
      routeEvidence: EMPTY.routeEvidence,
      originalUrl: 'https://jobs.example.test/1',
      postingRevision: 'rev-1',
      firstSeenAt: T0,
      lastSeenAt: T0,
    })
    .returning({ id: canonicalJobs.id });
  return first(rows).id;
}

export async function insertApplication(db: Db, userId: string, canonicalJobId: string): Promise<string> {
  const rows = await db
    .insert(applications)
    .values({ userId, canonicalJobId })
    .returning({ id: applications.id });
  return first(rows).id;
}

export async function insertCvAsset(db: Db, userId: string, versionNo = 1): Promise<string> {
  const rows = await db
    .insert(cvAssets)
    .values({
      userId,
      versionNo,
      originalFilename: 'cv.pdf',
      declaredMime: 'application/pdf',
      detectedType: 'pdf',
      sizeBytes: 1024,
      sha256: 'a'.repeat(64),
      storageKey: `cv/${userId}/${versionNo}/original`,
    })
    .returning({ id: cvAssets.id });
  return first(rows).id;
}

export async function insertProfileRevision(
  db: Db,
  userId: string,
  revisionNo: number,
  status: 'draft' | 'approved' | 'superseded',
): Promise<string> {
  const rows = await db
    .insert(profileRevisions)
    .values({ userId, revisionNo, status, data: EMPTY.profile })
    .returning({ id: profileRevisions.id });
  return first(rows).id;
}

export async function insertConsentReceipt(db: Db, userId: string): Promise<string> {
  const rows = await db
    .insert(consentReceipts)
    .values({ userId, kind: 'auto_run', scope: EMPTY.consentScope, textVersion: 'v1', grantedAt: T0 })
    .returning({ id: consentReceipts.id });
  return first(rows).id;
}

export async function insertAutoRun(
  db: Db,
  userId: string,
  consentReceiptId: string,
  status: (typeof autoRuns.$inferInsert)['status'] = 'active',
): Promise<string> {
  const rows = await db
    .insert(autoRuns)
    .values({
      userId,
      consentReceiptId,
      status,
      perRunCap: 5,
      perDayCap: 10,
      rulesSnapshot: EMPTY.rules,
      expiresAt: at(60 * MINUTE),
    })
    .returning({ id: autoRuns.id });
  return first(rows).id;
}

export async function insertAttempt(
  db: Db,
  userId: string,
  applicationId: string,
  attemptNo: number,
  status: (typeof applicationAttempts.$inferInsert)['status'] = 'prepared',
): Promise<string> {
  const rows = await db
    .insert(applicationAttempts)
    .values({
      applicationId,
      userId,
      attemptNo,
      idempotencyKey: `jaa-${'0'.repeat(40)}`,
      provider: 'sample_employer',
      tenant: 'acme',
      sourceJobId: 'job-1',
      draftVersion: 1,
      formRevision: 'form-1',
      status,
      requestHash: 'b'.repeat(64),
      preparedAt: T0,
    })
    .returning({ id: applicationAttempts.id });
  return first(rows).id;
}

export async function insertSearchRun(db: Db, userId: string): Promise<string> {
  const rows = await db
    .insert(searchRuns)
    .values({ userId, params: EMPTY.searchParams, counts: EMPTY.searchCounts })
    .returning({ id: searchRuns.id });
  return first(rows).id;
}

/** Runs `action` and returns what it threw; fails the test when it did not throw. */
export async function rejection(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected the statement to be rejected, but it succeeded');
}
