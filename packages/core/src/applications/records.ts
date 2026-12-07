// Rows, reads and DTO mappers shared by the application services. Every read carries the user id:
// another user's application, draft, event or receipt is indistinguishable from one that does not exist.
import { STATUS_BUCKET } from '@jaa/contracts';
import type {
  Application,
  ApplicationDraft,
  ApplicationEvent,
  Receipt,
  RouteLabel,
  SelectedCv,
} from '@jaa/contracts';
import { applicationDrafts, applications, cvAssets, providerReceipts } from '@jaa/db';
import type { applicationEvents, Db } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { and, eq, isNull, ne } from 'drizzle-orm';

import { toJobSummary } from '../discovery';
import type { CanonicalJobRow } from '../discovery';

export type ApplicationRow = typeof applications.$inferSelect;
export type ApplicationDraftRow = typeof applicationDrafts.$inferSelect;
export type ApplicationEventRow = typeof applicationEvents.$inferSelect;
export type ProviderReceiptRow = typeof providerReceipts.$inferSelect;
export type ApplicationCvRow = typeof cvAssets.$inferSelect;

export function applicationNotFound(): AppError {
  return new AppError('not_found', 'This application was not found.');
}

export async function findApplication(
  db: Db,
  userId: string,
  applicationId: string,
): Promise<ApplicationRow | null> {
  const [row] = await db
    .select()
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** The user's application, or `not_found` (also for an id that belongs to somebody else). */
export async function requireApplication(
  db: Db,
  userId: string,
  applicationId: string,
): Promise<ApplicationRow> {
  const row = await findApplication(db, userId, applicationId);
  if (row === null) throw applicationNotFound();
  return row;
}

async function loadDraftOf(db: Db, application: ApplicationRow): Promise<ApplicationDraftRow | null> {
  if (application.currentDraftId === null) return null;
  const [row] = await db
    .select()
    .from(applicationDrafts)
    .where(
      and(
        eq(applicationDrafts.id, application.currentDraftId),
        eq(applicationDrafts.applicationId, application.id),
        eq(applicationDrafts.userId, application.userId),
        ne(applicationDrafts.status, 'superseded'),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The draft an application currently points at (never a superseded one), or null when none was
 * prepared or the application is not this user's. `db` may be a transaction handle.
 */
export async function currentDraft(
  db: Db,
  input: { applicationId: string; userId: string } | ApplicationRow,
): Promise<ApplicationDraftRow | null> {
  if ('canonicalJobId' in input) return loadDraftOf(db, input);
  const application = await findApplication(db, input.userId, input.applicationId);
  return application === null ? null : loadDraftOf(db, application);
}

/** A CV of this user that still exists (a deleted CV keeps its row as a tombstone). */
export async function findCv(db: Db, userId: string, cvAssetId: string): Promise<ApplicationCvRow | null> {
  const [row] = await db
    .select()
    .from(cvAssets)
    .where(and(eq(cvAssets.id, cvAssetId), eq(cvAssets.userId, userId), isNull(cvAssets.deletedAt)))
    .limit(1);
  return row ?? null;
}

export async function findReceipt(
  db: Db,
  userId: string,
  applicationId: string,
): Promise<ProviderReceiptRow | null> {
  const [row] = await db
    .select()
    .from(providerReceipts)
    .where(and(eq(providerReceipts.applicationId, applicationId), eq(providerReceipts.userId, userId)))
    .limit(1);
  return row ?? null;
}

export function toApplication(
  row: ApplicationRow,
  job: CanonicalJobRow,
  label: RouteLabel | null,
  now: Date,
): Application {
  return {
    id: row.id,
    jobId: row.canonicalJobId,
    job: toJobSummary(job, label, now),
    status: row.status,
    statusReason: row.statusReason,
    bucket: STATUS_BUCKET[row.status],
    mode: row.mode,
    currentDraftId: row.currentDraftId,
    runId: row.runId,
    submittedAt: row.submittedAt?.toISOString() ?? null,
    manualReportedAt: row.manualReportedAt?.toISOString() ?? null,
    outcome: row.outcome,
    outcomeAt: row.outcomeAt?.toISOString() ?? null,
    outcomeNote: row.outcomeNote,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toSelectedCv(cv: ApplicationCvRow | null): SelectedCv | null {
  return cv === null ? null : { resumeId: cv.id, filename: cv.originalFilename, versionNo: cv.versionNo };
}

export function toDraft(row: ApplicationDraftRow, cv: ApplicationCvRow | null): ApplicationDraft {
  return {
    id: row.id,
    version: row.version,
    status: row.status,
    fieldsSource: row.formSchema === null ? 'generic' : 'provider_form',
    expectedFields: row.expectedFields,
    cv: toSelectedCv(cv),
    profileRevisionId: row.profileRevisionId,
    answers: row.answers.resolved,
    confirmations: row.answers.confirmations,
    consentChecklist: row.consentChecklist,
    postingRevision: row.postingRevision,
    formRevision: row.formRevision,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toReceipt(row: ProviderReceiptRow): Receipt {
  return {
    id: row.id,
    applicationId: row.applicationId,
    provider: row.provider,
    tenant: row.tenant,
    providerReceiptId: row.providerReceiptId,
    acceptedAt: row.acceptedAt.toISOString(),
    reconciled: row.reconciled,
    summary: row.summary,
  };
}

/** An event of one application. Run-level rows (no application) never reach this mapper. */
export function toApplicationEvent(row: ApplicationEventRow, applicationId: string): ApplicationEvent {
  return {
    seq: row.seq,
    applicationId,
    runId: row.runId,
    type: row.type,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    detail: row.detail,
    at: row.at.toISOString(),
  };
}
