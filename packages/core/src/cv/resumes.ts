// CV versions: upload into quarantine, read, explicit active selection, reparse, delete, download.
// Every statement is scoped by the user id; an id that belongs to someone else is simply not found.
import type { Readable } from 'node:stream';

import { MAX_FILENAME_LENGTH, OPEN_RUN_STATUSES } from '@jaa/contracts';
import type { CvFileType, Resume, ResumeExtraction, ResumeList, ResumeSelectResponse } from '@jaa/contracts';
import { isEncryptedOfficeFile, sniffFileType } from '@jaa/cv';
import {
  applicationDrafts,
  applications,
  autoRuns,
  candidateProfiles,
  cvAssets,
  cvExtractions,
  isUniqueViolation,
} from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError, CV_OBJECT_CONTENT_TYPES, cvObjectKey, randomId, sha256Hex } from '@jaa/platform';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { resumeActionable } from './messages';

type CvAssetRow = typeof cvAssets.$inferSelect;

export const CV_AUDIT_TYPES = {
  uploaded: 'cv.uploaded',
  selected: 'cv.selected',
  reparse: 'cv.reparse_requested',
  deleted: 'cv.deleted',
} as const;

/** Statuses in which the pipeline still owns the file. */
export const CV_PROCESSING_STATUSES = ['quarantined', 'scanning', 'parsing'] as const;
/** Statuses in which a CV can be the active one and can be downloaded. */
export const CV_USABLE_STATUSES = ['parsed', 'needs_manual'] as const;
/** Application states in which a submission may be reading the CV right now. */
const CV_IN_USE_APPLICATION_STATUSES = ['queued', 'submitting', 'unknown_outcome'] as const;

const UPLOAD_INSERT_ATTEMPTS = 3;

/** Shown when the file could not be written to storage: nothing was saved, and a retry is safe. */
export const CV_STORAGE_UNAVAILABLE_MESSAGE =
  'Your file was not saved because file storage is not available right now. Please try the upload again in a few minutes.';
/** One job per asset at a time: a second reparse click is a no-op while the first is unfinished. */
export function cvProcessDedupeKey(cvAssetId: string): string {
  return `cv.process:${cvAssetId}`;
}

export interface ResumeUploadInput {
  /** As sent by the client. Display only: never a storage key, never logged. */
  filename: string;
  /** Informational: the type is decided by the bytes. */
  declaredMime: string;
  bytes: Uint8Array;
}

export interface ResumeRequestMeta {
  requestId?: string | null;
}

export interface ResumeDownload {
  body: Readable;
  contentType: string;
  filename: string;
  size: number;
}

function isProcessing(status: CvAssetRow['status']): boolean {
  return (CV_PROCESSING_STATUSES as readonly string[]).includes(status);
}

function isUsable(status: CvAssetRow['status']): boolean {
  return (CV_USABLE_STATUSES as readonly string[]).includes(status);
}

/** The display name: no path, no control characters, bounded. Never used to build a key. */
function cleanFilename(raw: string, type: CvFileType): string {
  const base = (raw.split(/[\\/]/).pop() ?? '')
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_FILENAME_LENGTH)
    .toWellFormed();
  return base === '' ? `cv.${type}` : base;
}

function toResume(row: CvAssetRow, activeCvId: string | null): Resume {
  return {
    id: row.id,
    versionNo: row.versionNo,
    filename: row.originalFilename,
    type: row.detectedType,
    sizeBytes: row.sizeBytes,
    status: row.status,
    statusReason: row.statusReason,
    pageCount: row.pageCount,
    createdAt: row.createdAt.toISOString(),
    parsedAt: row.parsedAt === null ? null : row.parsedAt.toISOString(),
    isActive: row.id === activeCvId && isUsable(row.status),
    actionable: resumeActionable(row.status, row.statusReason),
  };
}

async function findAsset(db: Db, userId: string, resumeId: string): Promise<CvAssetRow | null> {
  const [row] = await db
    .select()
    .from(cvAssets)
    .where(and(eq(cvAssets.id, resumeId), eq(cvAssets.userId, userId), isNull(cvAssets.deletedAt)))
    .limit(1);
  return row ?? null;
}

async function requireAsset(db: Db, userId: string, resumeId: string): Promise<CvAssetRow> {
  const row = await findAsset(db, userId, resumeId);
  if (row === null) throw new AppError('not_found', 'This CV does not exist.');
  return row;
}

/** The candidate's explicit choice, as stored (it may name a CV that is no longer usable). */
async function storedActiveCvId(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ activeCvAssetId: candidateProfiles.activeCvAssetId })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .limit(1);
  return row?.activeCvAssetId ?? null;
}

/**
 * The active CV of a user: the explicitly selected one, while it is still an undeleted, processed
 * file of that user. Uploading never sets it.
 */
export async function getActiveResume(
  db: Db,
  userId: string,
): Promise<{ id: string; filename: string; versionNo: number; sha256: string } | null> {
  const activeId = await storedActiveCvId(db, userId);
  if (activeId === null) return null;
  const row = await findAsset(db, userId, activeId);
  if (row === null || !isUsable(row.status)) return null;
  return { id: row.id, filename: row.originalFilename, versionNo: row.versionNo, sha256: row.sha256 };
}

function notReady(row: CvAssetRow, fallback: string): AppError {
  const message = resumeActionable(row.status, row.statusReason).message;
  return new AppError('cv_not_ready', message === '' ? fallback : message, {
    details: { status: row.status, statusReason: row.statusReason },
  });
}

/**
 * `resumeUpload`. Checks the size, decides the type from the bytes alone, stores the file under a
 * quarantine key and records it together with the `cv.process` job in one transaction. The same
 * bytes uploaded again by the same user return the existing version. Nothing is activated.
 */
export async function uploadResume(
  ctx: AppContext,
  userId: string,
  input: ResumeUploadInput,
  meta: ResumeRequestMeta = {},
): Promise<Resume> {
  const maxBytes = ctx.config.limits.maxCvBytes;
  const size = input.bytes.byteLength;
  if (size > maxBytes) {
    throw new AppError('file_too_large', 'The file is larger than the allowed size.', {
      details: { maxBytes },
    });
  }
  if (size === 0) {
    throw new AppError('file_unrecognized', 'The file is empty. Upload a PDF or DOCX file.');
  }

  const sniffed = sniffFileType(input.bytes);
  if (sniffed === 'ole') {
    if (isEncryptedOfficeFile(input.bytes)) {
      throw new AppError(
        'file_encrypted',
        'This document is password-protected. Upload a copy without a password.',
      );
    }
    throw new AppError(
      'file_unrecognized',
      'Older .doc files are not supported. Save the document as PDF or DOCX and upload that.',
    );
  }
  if (sniffed === 'unknown') {
    throw new AppError('file_unrecognized', 'This file is not a PDF or DOCX document.');
  }
  const type: CvFileType = sniffed;

  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength);
  // Computed here from the bytes that are stored: deduplication never trusts a caller's digest.
  const sha256 = sha256Hex(bytes);

  const findDuplicate = async (): Promise<CvAssetRow | null> => {
    const [row] = await ctx.db
      .select()
      .from(cvAssets)
      .where(and(eq(cvAssets.userId, userId), eq(cvAssets.sha256, sha256), isNull(cvAssets.deletedAt)))
      .orderBy(desc(cvAssets.versionNo))
      .limit(1);
    return row ?? null;
  };

  const existing = await findDuplicate();
  if (existing !== null) return toResume(existing, await storedActiveCvId(ctx.db, userId));

  const assetId = randomId();
  const storageKey = cvObjectKey('quarantine', userId, assetId, type);
  // The object first: the job may run the moment the transaction commits and must find the bytes.
  try {
    await ctx.storage.put(storageKey, bytes, {
      contentType: CV_OBJECT_CONTENT_TYPES[type],
      contentLength: size,
    });
  } catch (error) {
    // A missing bucket, a refused credential or an unreachable server: nothing was recorded, so the
    // candidate only has to send the file again once storage is back. The HTTP layer logs the cause.
    throw new AppError('service_unavailable', CV_STORAGE_UNAVAILABLE_MESSAGE, { cause: error });
  }

  const filename = cleanFilename(input.filename, type);
  const declaredMime = input.declaredMime.slice(0, 255);
  try {
    for (let attempt = 1; ; attempt += 1) {
      const now = ctx.clock.now();
      try {
        const created = await ctx.db.transaction(async (tx) => {
          const [last] = await tx
            .select({ versionNo: sql<number>`coalesce(max(${cvAssets.versionNo}), 0)::int` })
            .from(cvAssets)
            .where(eq(cvAssets.userId, userId));
          const [row] = await tx
            .insert(cvAssets)
            .values({
              id: assetId,
              userId,
              versionNo: (last?.versionNo ?? 0) + 1,
              originalFilename: filename,
              declaredMime,
              detectedType: type,
              sizeBytes: size,
              sha256,
              storageKey,
              status: 'quarantined',
              createdAt: now,
              updatedAt: now,
            })
            .returning();
          if (row === undefined) throw new AppError('internal_error');
          await ctx.queue.enqueue(tx, {
            kind: 'cv.process',
            payload: { cvAssetId: assetId },
            dedupeKey: cvProcessDedupeKey(assetId),
          });
          await writeAudit(tx, {
            userId,
            type: CV_AUDIT_TYPES.uploaded,
            meta: { cvAssetId: assetId, versionNo: row.versionNo, fileType: type, sizeBytes: size },
            requestId: meta.requestId ?? null,
            at: now,
          });
          return row;
        });
        ctx.logger.info('cv uploaded', { userId, cvAssetId: assetId, fileType: type, sizeBytes: size });
        return toResume(created, await storedActiveCvId(ctx.db, userId));
      } catch (error) {
        // Two uploads of one user raced for the same version number: look again, then retry.
        if (!isUniqueViolation(error) || attempt >= UPLOAD_INSERT_ATTEMPTS) throw error;
        const raced = await findDuplicate();
        if (raced !== null) {
          await ctx.storage.delete(storageKey);
          return toResume(raced, await storedActiveCvId(ctx.db, userId));
        }
      }
    }
  } catch (error) {
    // Nothing references the object: remove it rather than leave an orphan in quarantine.
    await ctx.storage.delete(storageKey).catch(() => undefined);
    throw error;
  }
}

/** `resumeList`: every undeleted version, newest first. */
export async function listResumes(ctx: AppContext, userId: string): Promise<ResumeList> {
  const rows = await ctx.db
    .select()
    .from(cvAssets)
    .where(and(eq(cvAssets.userId, userId), isNull(cvAssets.deletedAt)))
    .orderBy(desc(cvAssets.versionNo))
    .limit(500);
  const activeId = await storedActiveCvId(ctx.db, userId);
  return { items: rows.map((row) => toResume(row, activeId)) };
}

/** `resumeGet`. */
export async function getResume(ctx: AppContext, userId: string, resumeId: string): Promise<Resume> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  return toResume(row, await storedActiveCvId(ctx.db, userId));
}

/** `resumeExtraction`: the proposal the parser produced. `cv_not_ready` until the CV is parsed. */
export async function getResumeExtraction(
  ctx: AppContext,
  userId: string,
  resumeId: string,
): Promise<ResumeExtraction> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  if (row.status !== 'parsed') throw notReady(row, 'This CV has not been read yet.');
  const [extraction] = await ctx.db
    .select()
    .from(cvExtractions)
    .where(and(eq(cvExtractions.cvAssetId, row.id), eq(cvExtractions.userId, userId)))
    .limit(1);
  if (extraction === undefined) throw notReady(row, 'This CV has not been read yet.');
  return {
    extractionId: extraction.id,
    proposalStatus: extraction.proposalStatus,
    data: extraction.data,
    warnings: extraction.warnings,
  };
}

/** `resumeSelect`: the candidate's explicit choice of the active CV (processed files only). */
export async function selectResume(
  ctx: AppContext,
  userId: string,
  resumeId: string,
  meta: ResumeRequestMeta = {},
): Promise<ResumeSelectResponse> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  if (!isUsable(row.status)) throw notReady(row, 'This CV cannot be selected yet.');
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    await tx
      .insert(candidateProfiles)
      .values({ userId, activeCvAssetId: row.id, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: candidateProfiles.userId,
        set: { activeCvAssetId: row.id, updatedAt: now },
      });
    await writeAudit(tx, {
      userId,
      type: CV_AUDIT_TYPES.selected,
      meta: { cvAssetId: row.id },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
  return { activeCvId: row.id };
}

/**
 * `resumeReparse`: runs the pipeline again on the stored file. The profile is not touched; a
 * successful parse replaces this CV's proposal with a new pending one. While the file is already
 * being processed the call changes nothing.
 */
export async function reparseResume(
  ctx: AppContext,
  userId: string,
  resumeId: string,
  meta: ResumeRequestMeta = {},
): Promise<Resume> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  const activeId = await storedActiveCvId(ctx.db, userId);
  if (isProcessing(row.status)) return toResume(row, activeId);
  if (row.status === 'rejected') {
    throw new AppError('conflict', 'This file was not kept, so it cannot be read again. Upload it again.', {
      details: { status: row.status, statusReason: row.statusReason },
    });
  }

  const now = ctx.clock.now();
  // A file that passed the scan already sits under its clean key; the handler scans it again anyway.
  const cleanKey = cvObjectKey('clean', userId, row.id, row.detectedType);
  const next = row.storageKey === cleanKey ? 'parsing' : 'quarantined';
  const updated = await ctx.db.transaction(async (tx) => {
    const [changed] = await tx
      .update(cvAssets)
      .set({ status: next, statusReason: null, updatedAt: now })
      .where(
        and(
          eq(cvAssets.id, row.id),
          eq(cvAssets.userId, userId),
          eq(cvAssets.status, row.status),
          isNull(cvAssets.deletedAt),
        ),
      )
      .returning();
    if (changed === undefined) return null;
    await ctx.queue.enqueue(tx, {
      kind: 'cv.process',
      payload: { cvAssetId: row.id },
      dedupeKey: cvProcessDedupeKey(row.id),
    });
    await writeAudit(tx, {
      userId,
      type: CV_AUDIT_TYPES.reparse,
      meta: { cvAssetId: row.id },
      requestId: meta.requestId ?? null,
      at: now,
    });
    return changed;
  });
  // Someone else changed the CV in between: answer with what is there now.
  if (updated === null) return getResume(ctx, userId, resumeId);
  return toResume(updated, activeId);
}

/**
 * `resumeDelete`. Refused while an open auto-apply run or an application that is being sent uses the
 * CV. The row is kept as a tombstone (version numbers and receipts keep pointing at something), the
 * proposal and the file name are erased, and the stored bytes are purged by a job enqueued in the
 * same transaction.
 */
export async function deleteResume(
  ctx: AppContext,
  userId: string,
  resumeId: string,
  meta: ResumeRequestMeta = {},
): Promise<void> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    const [run] = await tx
      .select({ id: autoRuns.id })
      .from(autoRuns)
      .where(
        and(
          eq(autoRuns.userId, userId),
          eq(autoRuns.cvAssetId, row.id),
          inArray(autoRuns.status, OPEN_RUN_STATUSES),
        ),
      )
      .limit(1);
    if (run !== undefined) {
      throw new AppError(
        'conflict',
        'An auto-apply run is using this CV. Stop the run before deleting the file.',
        { details: { reason: 'cv_in_use', runId: run.id } },
      );
    }
    const [sending] = await tx
      .select({ id: applications.id })
      .from(applications)
      .innerJoin(applicationDrafts, eq(applicationDrafts.id, applications.currentDraftId))
      .where(
        and(
          eq(applications.userId, userId),
          eq(applicationDrafts.userId, userId),
          eq(applicationDrafts.cvAssetId, row.id),
          inArray(applications.status, CV_IN_USE_APPLICATION_STATUSES),
        ),
      )
      .limit(1);
    if (sending !== undefined) {
      throw new AppError(
        'conflict',
        'An application that is being sent uses this CV. Wait until it has finished before deleting the file.',
        { details: { reason: 'cv_in_use', applicationId: sending.id } },
      );
    }

    const [deleted] = await tx
      .update(cvAssets)
      .set({ deletedAt: now, updatedAt: now, originalFilename: '' })
      .where(and(eq(cvAssets.id, row.id), eq(cvAssets.userId, userId), isNull(cvAssets.deletedAt)))
      .returning({ id: cvAssets.id });
    if (deleted === undefined) throw new AppError('not_found', 'This CV does not exist.');

    await tx
      .delete(cvExtractions)
      .where(and(eq(cvExtractions.cvAssetId, row.id), eq(cvExtractions.userId, userId)));
    await tx
      .update(candidateProfiles)
      .set({ activeCvAssetId: null, updatedAt: now })
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.activeCvAssetId, row.id)));
    // Both stages: a job that is processing the file right now may have moved it already.
    await ctx.queue.enqueue(tx, {
      kind: 'storage.purge',
      payload: {
        keys: [
          cvObjectKey('quarantine', userId, row.id, row.detectedType),
          cvObjectKey('clean', userId, row.id, row.detectedType),
        ],
      },
    });
    await writeAudit(tx, {
      userId,
      type: CV_AUDIT_TYPES.deleted,
      meta: { cvAssetId: row.id },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
  ctx.logger.info('cv deleted', { userId, cvAssetId: row.id });
}

/**
 * `resumeDownload`: the original bytes, to their owner only, and only once the file has passed the
 * scan (it is then stored under its clean key). The caller must consume or destroy `body`.
 */
export async function openResumeDownload(
  ctx: AppContext,
  userId: string,
  resumeId: string,
): Promise<ResumeDownload> {
  const row = await requireAsset(ctx.db, userId, resumeId);
  const cleanKey = cvObjectKey('clean', userId, row.id, row.detectedType);
  if (row.status === 'rejected' || row.storageKey !== cleanKey) {
    throw notReady(row, 'This file is not available for download.');
  }
  const object = await ctx.storage.get(cleanKey);
  if (object === null) throw new AppError('not_found', 'This file is no longer stored.');
  return {
    body: object.body,
    contentType: CV_OBJECT_CONTENT_TYPES[row.detectedType],
    filename: row.originalFilename === '' ? `cv.${row.detectedType}` : row.originalFilename,
    size: object.size,
  };
}
