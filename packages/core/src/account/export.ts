// Account export: one JSON document of everything the user owns. Every query is scoped by the
// caller's user id; CV originals are not embedded but named by their authorised download path.
import { buildPath, MAX_EXPORT_ROWS, ROUTE_META } from '@jaa/contracts';
import type {
  AccountExport,
  Application,
  ApplicationEvent,
  AutoRun,
  AutoRunCounts,
  ConsentReceipt,
  ExportedDraft,
  ExportedResume,
  ExportedSession,
  JobSummary,
  ProfileRevision,
  Receipt,
  RunItemState,
  SearchRun,
} from '@jaa/contracts';
import {
  applicationDrafts,
  applicationEvents,
  applications,
  authSessions,
  autoApplySettings,
  autoRunItems,
  autoRuns,
  candidateProfiles,
  canonicalJobs,
  consentReceipts,
  cvAssets,
  profileRevisions,
  providerReceipts,
  searchPreferences,
  searchRuns,
  userJobLinks,
  users,
  verifiedAnswers,
} from '@jaa/db';
import type { Db } from '@jaa/db';
import { bucketOf, effectiveRoute } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';

import { toAnswerRecord } from '../answers';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';

export const ACCOUNT_AUDIT_TYPES = { exported: 'account.exported', deleted: 'account.deleted' } as const;

type JobRow = typeof canonicalJobs.$inferSelect;
type CvRow = typeof cvAssets.$inferSelect;

const iso = (value: Date): string => value.toISOString();
const isoOrNull = (value: Date | null): string | null => value?.toISOString() ?? null;

function toJobSummary(job: JobRow, routeLabel: 'native' | 'external' | null): JobSummary {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    locationText: job.locationText,
    city: job.city,
    country: job.country,
    workMode: job.workMode,
    employmentType: job.employmentType,
    compensation: job.compensation,
    route: effectiveRoute({ type: job.routeType, evidence: job.routeEvidence }, routeLabel),
    status: job.status,
    sourceKind: job.sourceKind,
    publishedAt: isoOrNull(job.publishedAt),
    lastSeenAt: iso(job.lastSeenAt),
  };
}

function toExportedResume(row: CvRow, activeCvId: string | null): ExportedResume {
  return {
    id: row.id,
    versionNo: row.versionNo,
    filename: row.originalFilename,
    type: row.detectedType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    statusReason: row.statusReason,
    pageCount: row.pageCount,
    createdAt: iso(row.createdAt),
    parsedAt: isoOrNull(row.parsedAt),
    isActive: row.id === activeCvId,
    // The export is a record, not a screen: it carries the facts and no advice.
    actionable: {
      message: '',
      canFinishManually: row.status === 'needs_manual',
      canReplace: row.status === 'needs_manual' || row.status === 'rejected' || row.status === 'failed',
    },
    downloadPath: buildPath(ROUTE_META.resumeDownload.path, { resumeId: row.id }),
  };
}

const ITEM_STATE_COUNT: Readonly<Record<RunItemState, keyof Omit<AutoRunCounts, 'total'>>> = {
  pending: 'pending',
  in_flight: 'inFlight',
  done: 'done',
  review: 'review',
  cancelled: 'cancelled',
  failed: 'failed',
};

/** Reads everything the user owns on one handle (pass a transaction for a consistent picture). */
export async function buildAccountExport(db: Db, userId: string, exportedAt: Date): Promise<AccountExport> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (user === undefined) throw new AppError('unauthenticated');

  const revisionRows = await db
    .select()
    .from(profileRevisions)
    .where(eq(profileRevisions.userId, userId))
    .orderBy(asc(profileRevisions.revisionNo))
    .limit(MAX_EXPORT_ROWS);
  const profileRevisionsOut: ProfileRevision[] = revisionRows.map((row) => ({
    id: row.id,
    revisionNo: row.revisionNo,
    status: row.status,
    data: row.data,
    version: row.version,
    basedOnCvAssetId: row.basedOnCvAssetId,
    approvedAt: isoOrNull(row.approvedAt),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  }));

  const [preferenceRow] = await db
    .select({ data: searchPreferences.data, version: searchPreferences.version })
    .from(searchPreferences)
    .where(eq(searchPreferences.userId, userId))
    .limit(1);

  // Superseded records included: the history is the candidate's too.
  const answerRows = await db
    .select()
    .from(verifiedAnswers)
    .where(eq(verifiedAnswers.userId, userId))
    // Oldest first; of two records saved at the same instant the superseded one comes first.
    .orderBy(asc(verifiedAnswers.approvedAt), asc(verifiedAnswers.supersededAt), asc(verifiedAnswers.id))
    .limit(MAX_EXPORT_ROWS);

  const [candidate] = await db
    .select({ activeCvAssetId: candidateProfiles.activeCvAssetId })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .limit(1);
  const cvRows = await db
    .select()
    .from(cvAssets)
    .where(and(eq(cvAssets.userId, userId), isNull(cvAssets.deletedAt)))
    .orderBy(asc(cvAssets.versionNo))
    .limit(MAX_EXPORT_ROWS);
  const cvById = new Map(cvRows.map((row) => [row.id, row]));

  const searchRows = await db
    .select()
    .from(searchRuns)
    .where(eq(searchRuns.userId, userId))
    .orderBy(asc(searchRuns.createdAt), asc(searchRuns.id))
    .limit(MAX_EXPORT_ROWS);
  const searches: SearchRun[] = searchRows.map((row) => ({
    id: row.id,
    status: row.status,
    params: row.params,
    counts: row.counts,
    coverage: row.coverage,
    createdAt: iso(row.createdAt),
    startedAt: isoOrNull(row.startedAt),
    finishedAt: isoOrNull(row.finishedAt),
    errorCode: row.errorCode,
  }));

  // The job of each application: a shared feed job, or the user's own manual import. The route label
  // comes from this user's annotations only.
  const applicationRows = await db
    .select({ application: applications, job: canonicalJobs, routeLabel: userJobLinks.routeLabel })
    .from(applications)
    .innerJoin(canonicalJobs, eq(canonicalJobs.id, applications.canonicalJobId))
    .leftJoin(
      userJobLinks,
      and(eq(userJobLinks.userId, userId), eq(userJobLinks.canonicalJobId, applications.canonicalJobId)),
    )
    .where(eq(applications.userId, userId))
    .orderBy(asc(applications.createdAt), asc(applications.id))
    .limit(MAX_EXPORT_ROWS);
  const jobByApplication = new Map<string, JobSummary>();
  const applicationsOut: Application[] = applicationRows.map(({ application, job, routeLabel }) => {
    const summary = toJobSummary(job, routeLabel);
    jobByApplication.set(application.id, summary);
    return {
      id: application.id,
      jobId: application.canonicalJobId,
      job: summary,
      status: application.status,
      statusReason: application.statusReason,
      bucket: bucketOf(application.status),
      mode: application.mode,
      currentDraftId: application.currentDraftId,
      runId: application.runId,
      submittedAt: isoOrNull(application.submittedAt),
      manualReportedAt: isoOrNull(application.manualReportedAt),
      outcome: application.outcome,
      outcomeAt: isoOrNull(application.outcomeAt),
      outcomeNote: application.outcomeNote,
      version: application.version,
      createdAt: iso(application.createdAt),
      updatedAt: iso(application.updatedAt),
    };
  });
  const statusByApplication = new Map(
    applicationRows.map(({ application }) => [application.id, application.status]),
  );

  const draftRows = await db
    .select()
    .from(applicationDrafts)
    .where(eq(applicationDrafts.userId, userId))
    .orderBy(asc(applicationDrafts.createdAt), asc(applicationDrafts.id))
    .limit(MAX_EXPORT_ROWS);
  const drafts: ExportedDraft[] = draftRows.map((row) => {
    const cv = row.cvAssetId === null ? undefined : cvById.get(row.cvAssetId);
    return {
      id: row.id,
      applicationId: row.applicationId,
      version: row.version,
      status: row.status,
      fieldsSource: row.formSchema === null ? 'generic' : 'provider_form',
      expectedFields: row.expectedFields,
      cv:
        cv === undefined ? null : { resumeId: cv.id, filename: cv.originalFilename, versionNo: cv.versionNo },
      profileRevisionId: row.profileRevisionId,
      answers: row.answers.resolved,
      confirmations: row.answers.confirmations,
      consentChecklist: row.consentChecklist,
      postingRevision: row.postingRevision,
      formRevision: row.formRevision,
      createdAt: iso(row.createdAt),
    };
  });

  // Application events only: the contract's export has no place for run-level events (no application).
  const eventRows = await db
    .select()
    .from(applicationEvents)
    .where(and(eq(applicationEvents.userId, userId), isNotNull(applicationEvents.applicationId)))
    .orderBy(asc(applicationEvents.seq))
    .limit(MAX_EXPORT_ROWS);
  const events: ApplicationEvent[] = eventRows.flatMap((row) =>
    row.applicationId === null
      ? []
      : [
          {
            seq: row.seq,
            applicationId: row.applicationId,
            runId: row.runId,
            type: row.type,
            fromStatus: row.fromStatus,
            toStatus: row.toStatus,
            detail: row.detail,
            at: iso(row.at),
          },
        ],
  );

  const runRows = await db
    .select()
    .from(autoRuns)
    .where(eq(autoRuns.userId, userId))
    .orderBy(asc(autoRuns.createdAt), asc(autoRuns.id))
    .limit(MAX_EXPORT_ROWS);
  const itemRows = await db
    .select({ item: autoRunItems })
    .from(autoRunItems)
    .innerJoin(autoRuns, eq(autoRuns.id, autoRunItems.runId))
    .where(eq(autoRuns.userId, userId))
    .orderBy(asc(autoRunItems.position), asc(autoRunItems.id))
    .limit(MAX_EXPORT_ROWS);
  const autoRunsOut: AutoRun[] = runRows.map((run) => {
    const counts: AutoRunCounts = {
      total: 0,
      pending: 0,
      inFlight: 0,
      done: 0,
      review: 0,
      cancelled: 0,
      failed: 0,
    };
    const items: AutoRun['items'] = [];
    for (const { item } of itemRows) {
      if (item.runId !== run.id) continue;
      const job = jobByApplication.get(item.applicationId);
      const applicationStatus = statusByApplication.get(item.applicationId);
      if (job === undefined || applicationStatus === undefined) continue;
      counts.total += 1;
      counts[ITEM_STATE_COUNT[item.state]] += 1;
      items.push({
        applicationId: item.applicationId,
        job,
        state: item.state,
        applicationStatus,
        inFlight: item.state === 'in_flight',
      });
    }
    return {
      id: run.id,
      status: run.status,
      caps: { perRun: Math.max(1, run.perRunCap), perDay: Math.max(1, run.perDayCap) },
      sentCount: run.sentCount,
      expiresAt: iso(run.expiresAt),
      items,
      counts,
      createdAt: iso(run.createdAt),
      pausedAt: isoOrNull(run.pausedAt),
      stoppedAt: isoOrNull(run.stoppedAt),
      completedAt: isoOrNull(run.completedAt),
    };
  });

  const consentRows = await db
    .select()
    .from(consentReceipts)
    .where(eq(consentReceipts.userId, userId))
    .orderBy(asc(consentReceipts.grantedAt), asc(consentReceipts.id))
    .limit(MAX_EXPORT_ROWS);
  const consents: ConsentReceipt[] = consentRows.map((row) => ({
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    textVersion: row.textVersion,
    grantedAt: iso(row.grantedAt),
    expiresAt: isoOrNull(row.expiresAt),
    revokedAt: isoOrNull(row.revokedAt),
  }));

  const receiptRows = await db
    .select()
    .from(providerReceipts)
    .where(eq(providerReceipts.userId, userId))
    .orderBy(asc(providerReceipts.acceptedAt), asc(providerReceipts.id))
    .limit(MAX_EXPORT_ROWS);
  const receipts: Receipt[] = receiptRows.map((row) => ({
    id: row.id,
    applicationId: row.applicationId,
    provider: row.provider,
    tenant: row.tenant,
    providerReceiptId: row.providerReceiptId,
    acceptedAt: iso(row.acceptedAt),
    reconciled: row.reconciled,
    summary: row.summary,
  }));

  // Metadata only: never a token or a token hash.
  const sessionRows = await db
    .select({
      id: authSessions.id,
      createdAt: authSessions.createdAt,
      lastUsedAt: authSessions.lastUsedAt,
      expiresAt: authSessions.expiresAt,
      revokedAt: authSessions.revokedAt,
      clientOrigin: authSessions.clientOrigin,
    })
    .from(authSessions)
    .where(eq(authSessions.userId, userId))
    .orderBy(asc(authSessions.createdAt), asc(authSessions.id))
    .limit(MAX_EXPORT_ROWS);
  const sessions: ExportedSession[] = sessionRows.map((row) => ({
    id: row.id,
    createdAt: iso(row.createdAt),
    lastUsedAt: iso(row.lastUsedAt),
    expiresAt: iso(row.expiresAt),
    revokedAt: isoOrNull(row.revokedAt),
    clientOrigin: row.clientOrigin,
  }));

  const [autoApplyRow] = await db
    .select()
    .from(autoApplySettings)
    .where(eq(autoApplySettings.userId, userId))
    .limit(1);

  return {
    formatVersion: 1,
    exportedAt: iso(exportedAt),
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      createdAt: iso(user.createdAt),
      lastLoginAt: isoOrNull(user.lastLoginAt),
    },
    profileRevisions: profileRevisionsOut,
    preferences:
      preferenceRow === undefined ? null : { data: preferenceRow.data, version: preferenceRow.version },
    answers: answerRows.map(toAnswerRecord),
    resumes: cvRows.map((row) => toExportedResume(row, candidate?.activeCvAssetId ?? null)),
    searches,
    applications: applicationsOut,
    drafts,
    events,
    autoRuns: autoRunsOut,
    consents,
    autoApply:
      autoApplyRow === undefined
        ? null
        : {
            enabled: autoApplyRow.enabled,
            enabledAt: isoOrNull(autoApplyRow.enabledAt),
            consentReceiptId: autoApplyRow.consentReceiptId,
            updatedAt: iso(autoApplyRow.updatedAt),
          },
    receipts,
    sessions,
  };
}

export interface AccountExportFile {
  document: AccountExport;
  /** A fixed pattern with the export date: nothing of the user's is in the file name. */
  filename: string;
}

/** `accountExport`: the document plus the name it is downloaded under. */
export async function exportAccount(
  ctx: AppContext,
  userId: string,
  meta: { requestId?: string | null } = {},
): Promise<AccountExportFile> {
  const now = ctx.clock.now();
  const document = await ctx.db.transaction((tx) => buildAccountExport(tx, userId, now));
  await writeAudit(ctx.db, {
    userId,
    type: ACCOUNT_AUDIT_TYPES.exported,
    requestId: meta.requestId ?? null,
    at: now,
  });
  return { document, filename: `job-application-assistant-export-${now.toISOString().slice(0, 10)}.json` };
}
