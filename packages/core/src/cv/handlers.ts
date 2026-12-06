// Job handlers of the CV pipeline (40-worker section 3) and of storage erasure.
//
// cv.process: read the quarantined bytes -> structural scan -> move to the clean key -> parse in an
// isolated child process -> deterministic fact extraction -> store the proposal. Everything a CV
// contains ends up as DATA in a proposal the candidate reviews: nothing here follows a link, runs a
// command or enqueues work because of what a file says.
import type { Readable } from 'node:stream';

import { MAX_EXTRACTION_WARNINGS, MAX_LINE_TEXT, ProfileDataSchema } from '@jaa/contracts';
import type {
  CvManualReason,
  CvProcessPayload,
  CvRejectReason,
  CvScanReport,
  ProfileData,
  StoragePurgePayload,
} from '@jaa/contracts';
import {
  DEFAULT_LIMITS,
  extractProfile,
  outcomeDisposition,
  parseCvIsolated,
  ParserUnavailableError,
  structuralScan,
} from '@jaa/cv';
import type { CvLimits, IsolationOptions, ParseOutcome, ScanFlag } from '@jaa/cv';
import { cvAssets, cvExtractions, jobs } from '@jaa/db';
import { CV_STORAGE_STAGES, cvObjectKey } from '@jaa/platform';
import { and, eq, inArray, isNull, lt, notExists, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import type { JobHandler } from '../jobs/types';
import { CV_PROCESSING_STATUSES } from './resumes';

type CvAssetRow = typeof cvAssets.$inferSelect;

/** Stored with every proposal, so proposals of an older extractor can be told apart. */
export const CV_PARSER_VERSION = 'jaa-cv-1';

/** `cv_assets.status_reason` values of the `failed` status. */
export const CV_FAILURE_REASONS = {
  /** Neither the quarantined nor the clean object exists any more. */
  fileMissing: 'file_missing',
  /** The pipeline kept failing for a reason that is not the file's (storage or database trouble). */
  processingFailed: 'processing_failed',
  /** No job is working on the file any more (the worker died on every attempt). */
  abandoned: 'processing_abandoned',
} as const;

/**
 * Scan findings that refuse a file. A CV has no use for scripts, program launches, attachments or
 * content pulled from elsewhere, and the original file is later sent on to employers. An open action
 * alone (often just "open at page 1") and an encryption dictionary are recorded, not refused: the
 * parser reports a locked file as `needs_manual / encrypted`.
 */
export const CV_REFUSED_SCAN_FLAGS: readonly ScanFlag[] = [
  'pdf_javascript',
  'pdf_launch_action',
  'pdf_embedded_file',
  'docx_external_relationship',
];

/** Seams for tests; production uses the defaults. */
export interface CvProcessOptions {
  /** Replaces the isolated parser. */
  parse?: (bytes: Uint8Array, options: IsolationOptions) => Promise<ParseOutcome>;
  isolation?: IsolationOptions;
}

// One child process at a time per worker process: each may use a few hundred megabytes.
let parseQueue: Promise<unknown> = Promise.resolve();
function parseOneAtATime(
  parse: NonNullable<CvProcessOptions['parse']>,
  bytes: Uint8Array,
  options: IsolationOptions,
): Promise<ParseOutcome> {
  const run = parseQueue.then(() => parse(bytes, options));
  parseQueue = run.catch(() => undefined);
  return run;
}

async function readAll(body: Readable, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of body as AsyncIterable<Buffer | string>) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    total += buffer.length;
    if (total > maxBytes) {
      body.destroy();
      return null;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

type Loaded = { state: 'ok'; bytes: Buffer } | { state: 'missing' } | { state: 'too_large' };

async function loadObject(ctx: AppContext, key: string, maxBytes: number): Promise<Loaded> {
  const object = await ctx.storage.get(key);
  if (object === null) return { state: 'missing' };
  if (object.size > maxBytes) {
    object.body.destroy();
    return { state: 'too_large' };
  }
  const bytes = await readAll(object.body, maxBytes);
  return bytes === null ? { state: 'too_large' } : { state: 'ok', bytes };
}

interface Settlement {
  status: 'parsed' | 'needs_manual' | 'rejected' | 'failed' | 'scanning' | 'parsing';
  /** A CvRejectReason, a CvManualReason or one of CV_FAILURE_REASONS, depending on `status`. */
  statusReason?: string | null;
  scan?: CvScanReport;
  storageKey?: string;
  pageCount?: number | null;
  textChars?: number | null;
  parsedAt?: Date | null;
}

/** The only writer of a processing asset: nothing changes once it is decided or deleted. */
function stillProcessing(assetId: string) {
  return and(
    eq(cvAssets.id, assetId),
    inArray(cvAssets.status, CV_PROCESSING_STATUSES),
    isNull(cvAssets.deletedAt),
  );
}

function patchOf(settlement: Settlement, now: Date): Partial<typeof cvAssets.$inferInsert> {
  return {
    status: settlement.status,
    updatedAt: now,
    ...(settlement.statusReason === undefined ? {} : { statusReason: settlement.statusReason }),
    ...(settlement.scan === undefined ? {} : { scan: settlement.scan }),
    ...(settlement.storageKey === undefined ? {} : { storageKey: settlement.storageKey }),
    ...(settlement.pageCount === undefined ? {} : { pageCount: settlement.pageCount }),
    ...(settlement.textChars === undefined ? {} : { textChars: settlement.textChars }),
    ...(settlement.parsedAt === undefined ? {} : { parsedAt: settlement.parsedAt }),
  };
}

/** False when the asset was deleted or decided by someone else in the meantime. */
async function settle(ctx: AppContext, assetId: string, settlement: Settlement): Promise<boolean> {
  const changed = await ctx.db
    .update(cvAssets)
    .set(patchOf(settlement, ctx.clock.now()))
    .where(stillProcessing(assetId))
    .returning({ id: cvAssets.id });
  return changed.length > 0;
}

async function removeObjects(ctx: AppContext, asset: CvAssetRow): Promise<void> {
  await ctx.storage.delete(cvObjectKey('quarantine', asset.userId, asset.id, asset.detectedType));
  await ctx.storage.delete(cvObjectKey('clean', asset.userId, asset.id, asset.detectedType));
}

function scanReport(clean: boolean, flags: readonly string[], sizeBytes: number): CvScanReport {
  return { scanner: 'structural', clean, flags: [...flags], stats: { sizeBytes } };
}

function limitsFor(ctx: AppContext): CvLimits {
  return {
    ...DEFAULT_LIMITS,
    maxFileBytes: Math.min(DEFAULT_LIMITS.maxFileBytes, ctx.config.limits.maxCvBytes),
  };
}

function boundedWarnings(warnings: readonly string[]): string[] {
  return warnings.slice(0, MAX_EXTRACTION_WARNINGS).map((warning) => warning.slice(0, MAX_LINE_TEXT));
}

/**
 * Runs the pipeline for one asset. Re-entrant: it may be called again at any point (lease expiry,
 * retry, duplicate job) and continues from what the row and the storage say. An asset that is
 * already decided, or deleted, is left alone.
 */
export async function processCvAsset(
  ctx: AppContext,
  cvAssetId: string,
  signal: AbortSignal,
  options: CvProcessOptions = {},
): Promise<void> {
  const [asset] = await ctx.db.select().from(cvAssets).where(eq(cvAssets.id, cvAssetId)).limit(1);
  if (asset === undefined) return;
  if (asset.deletedAt !== null) {
    // Deleted while it waited: make sure nothing of it stays behind.
    await removeObjects(ctx, asset);
    return;
  }
  if (!(CV_PROCESSING_STATUSES as readonly string[]).includes(asset.status)) return;

  const log = ctx.logger.child({ cvAssetId: asset.id, userId: asset.userId });
  const quarantineKey = cvObjectKey('quarantine', asset.userId, asset.id, asset.detectedType);
  const cleanKey = cvObjectKey('clean', asset.userId, asset.id, asset.detectedType);
  const limits = limitsFor(ctx);

  // 1. The bytes. Where the row says they are, else the other stage: a run that died between the
  //    move and the row update has left the file under its clean key.
  const firstKey = asset.storageKey === cleanKey ? cleanKey : quarantineKey;
  const secondKey = firstKey === cleanKey ? quarantineKey : cleanKey;
  let sourceKey = firstKey;
  let loaded = await loadObject(ctx, firstKey, limits.maxFileBytes);
  if (loaded.state === 'missing') {
    sourceKey = secondKey;
    loaded = await loadObject(ctx, secondKey, limits.maxFileBytes);
  }
  if (loaded.state === 'missing') {
    await settle(ctx, asset.id, { status: 'failed', statusReason: CV_FAILURE_REASONS.fileMissing });
    log.warn('cv file missing from storage');
    return;
  }
  if (loaded.state === 'too_large') {
    if (await settle(ctx, asset.id, { status: 'rejected', statusReason: 'too_large' })) {
      await removeObjects(ctx, asset);
    }
    log.info('cv processed', { status: 'rejected', reason: 'too_large' });
    return;
  }
  const bytes = loaded.bytes;

  // 2. Structural scan: always, also for a file that passed before (reparse).
  if (asset.status === 'quarantined' && !(await settle(ctx, asset.id, { status: 'scanning' }))) return;
  signal.throwIfAborted();
  const scan = await structuralScan(bytes, asset.detectedType, limits);
  const refusedFlags =
    scan.status === 'ok' ? scan.flags.filter((flag) => CV_REFUSED_SCAN_FLAGS.includes(flag)) : [];
  if (scan.status === 'rejected' || refusedFlags.length > 0) {
    const reason: CvRejectReason = scan.status === 'rejected' ? scan.reason : 'suspicious_content';
    const findings = scan.status === 'rejected' ? [scan.detail] : scan.flags;
    const settled = await settle(ctx, asset.id, {
      status: 'rejected',
      statusReason: reason,
      scan: scanReport(false, findings, bytes.length),
    });
    // A refused file is not kept.
    if (settled) await removeObjects(ctx, asset);
    log.info('cv processed', { status: 'rejected', reason, findings });
    return;
  }

  // 3. Clean: out of quarantine, then parsing.
  signal.throwIfAborted();
  if (sourceKey === quarantineKey) await ctx.storage.move(quarantineKey, cleanKey);
  const flags = scan.status === 'ok' ? scan.flags : [];
  const moved = await settle(ctx, asset.id, {
    status: 'parsing',
    storageKey: cleanKey,
    scan: scanReport(true, flags, bytes.length),
  });
  if (!moved) {
    await cleanUpIfDeleted(ctx, asset);
    return;
  }

  // 4. Text, in a child process that has no credentials, a memory cap, a kill timer and capped output.
  signal.throwIfAborted();
  let outcome: Awaited<ReturnType<typeof parseCvIsolated>>;
  try {
    outcome = await parseOneAtATime(options.parse ?? parseCvIsolated, bytes, {
      ...options.isolation,
      limits,
    });
  } catch (error) {
    // The parser could not run at all: an installation fault, never the file's. The job fails and is
    // retried; the operator needs to see why.
    if (error instanceof ParserUnavailableError) {
      log.error('cv parser unavailable', { reason: error.reason, detail: error.detail });
    }
    throw error;
  }
  signal.throwIfAborted();
  const disposition = outcomeDisposition(outcome);

  if (disposition.status === 'rejected') {
    const settled = await settle(ctx, asset.id, { status: 'rejected', statusReason: disposition.reason });
    if (settled) await removeObjects(ctx, asset);
    else await cleanUpIfDeleted(ctx, asset);
    log.info('cv processed', { status: 'rejected', reason: disposition.reason });
    return;
  }
  if (disposition.status === 'needs_manual' || outcome.status !== 'ok') {
    const reason: CvManualReason = disposition.status === 'needs_manual' ? disposition.reason : 'unreadable';
    const settled = await settle(ctx, asset.id, {
      status: 'needs_manual',
      statusReason: reason,
      pageCount: outcome.status === 'scanned' ? outcome.pageCount : null,
      textChars: null,
      parsedAt: null,
    });
    if (!settled) await cleanUpIfDeleted(ctx, asset);
    log.info('cv processed', {
      status: 'needs_manual',
      reason,
      detail: outcome.status === 'unreadable' ? outcome.reason : outcome.status,
    });
    return;
  }

  // 5. Facts: deterministic, pure, in this process. The result is a proposal, never the profile.
  const document = outcome.document;
  const now = ctx.clock.now();
  let proposal: { data: ProfileData; warnings: string[] } | null = null;
  try {
    const extracted = extractProfile(document, {
      snapshotDate: now.toISOString().slice(0, 10),
      cvAssetId: asset.id,
    });
    const checked = ProfileDataSchema.safeParse(extracted.data);
    if (checked.success) proposal = { data: checked.data, warnings: boundedWarnings(extracted.warnings) };
    else
      log.warn('cv extraction did not match the profile schema', { issueCount: checked.error.issues.length });
  } catch (error) {
    log.warn('cv extraction failed', { errorType: error instanceof Error ? error.name : 'unknown' });
  }
  if (proposal === null) {
    // The text was readable but no proposal could be built: the candidate fills the profile by hand.
    const settled = await settle(ctx, asset.id, {
      status: 'needs_manual',
      statusReason: 'unreadable',
      pageCount: document.pageCount,
      textChars: document.stats.chars,
      parsedAt: null,
    });
    if (!settled) await cleanUpIfDeleted(ctx, asset);
    log.info('cv processed', { status: 'needs_manual', reason: 'unreadable', detail: 'extraction' });
    return;
  }

  const { data, warnings } = proposal;
  const stored = await ctx.db.transaction(async (tx) => {
    const changed = await tx
      .update(cvAssets)
      .set(
        patchOf(
          {
            status: 'parsed',
            statusReason: null,
            pageCount: document.pageCount,
            textChars: document.stats.chars,
            parsedAt: now,
          },
          now,
        ),
      )
      .where(stillProcessing(asset.id))
      .returning({ id: cvAssets.id });
    if (changed.length === 0) return false;
    await tx
      .insert(cvExtractions)
      .values({
        cvAssetId: asset.id,
        userId: asset.userId,
        parserVersion: CV_PARSER_VERSION,
        data,
        warnings,
        proposalStatus: 'pending',
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      // A reparse replaces this CV's proposal with a fresh pending one.
      .onConflictDoUpdate({
        target: cvExtractions.cvAssetId,
        set: {
          parserVersion: CV_PARSER_VERSION,
          data,
          warnings,
          proposalStatus: 'pending',
          resolvedAt: null,
          createdAt: now,
          updatedAt: now,
        },
      });
    return true;
  });
  if (!stored) {
    await cleanUpIfDeleted(ctx, asset);
    return;
  }
  log.info('cv processed', {
    status: 'parsed',
    pageCount: document.pageCount,
    textChars: document.stats.chars,
    warningCount: warnings.length,
    scanFlags: flags,
  });
}

/** A delete that arrived while the file was being processed: the purge job may have run before the move. */
async function cleanUpIfDeleted(ctx: AppContext, asset: CvAssetRow): Promise<void> {
  const [row] = await ctx.db
    .select({ deletedAt: cvAssets.deletedAt })
    .from(cvAssets)
    .where(eq(cvAssets.id, asset.id))
    .limit(1);
  if (row === undefined || row.deletedAt !== null) await removeObjects(ctx, asset);
}

/** `cv.process` with test seams. The registered handler is `cvProcessHandler`. */
export function createCvProcessHandler(options: CvProcessOptions = {}): JobHandler {
  return async (ctx, payload, meta) => {
    const { cvAssetId } = payload as CvProcessPayload;
    try {
      await processCvAsset(ctx, cvAssetId, meta.signal, options);
    } catch (error) {
      if (meta.attempt >= meta.maxAttempts) {
        // No retry is left: tell the candidate instead of showing "processing" for ever.
        await settle(ctx, cvAssetId, {
          status: 'failed',
          statusReason: CV_FAILURE_REASONS.processingFailed,
        }).catch(() => false);
      }
      throw error;
    }
  };
}

export const cvProcessHandler: JobHandler = createCvProcessHandler();

/**
 * For the maintenance sweep: CVs that still look "in progress" although no `cv.process` job is
 * queued or running for them any more (the worker died on every attempt). They become `failed`, and
 * the candidate can ask to read the file again. Returns how many were changed.
 */
export async function failAbandonedCvProcessing(ctx: AppContext, options: { before: Date }): Promise<number> {
  const liveJob = ctx.db
    .select({ one: sql`1` })
    .from(jobs)
    .where(
      and(
        eq(jobs.kind, 'cv.process'),
        inArray(jobs.status, ['queued', 'running']),
        sql`${jobs.payload}->>'cvAssetId' = ${cvAssets.id}::text`,
      ),
    );
  const changed = await ctx.db
    .update(cvAssets)
    .set({
      status: 'failed',
      statusReason: CV_FAILURE_REASONS.abandoned,
      updatedAt: ctx.clock.now(),
    })
    .where(
      and(
        inArray(cvAssets.status, CV_PROCESSING_STATUSES),
        isNull(cvAssets.deletedAt),
        lt(cvAssets.updatedAt, options.before),
        notExists(liveJob),
      ),
    )
    .returning({ id: cvAssets.id });
  return changed.length;
}

const CV_KEY_PATTERN = new RegExp(
  `^(${CV_STORAGE_STAGES.join('|')})/[0-9a-f-]{36}/[0-9a-f-]{36}/original\\.(pdf|docx)$`,
);

/**
 * `storage.purge`: deletes stored CV objects (CV deleted, account deleted). Deleting a key that is
 * already gone succeeds, so the job can run any number of times. Keys that are not CV objects are
 * never touched.
 */
export const storagePurgeHandler: JobHandler = async (ctx, payload, meta) => {
  const { keys } = payload as StoragePurgePayload;
  let deleted = 0;
  let skipped = 0;
  for (const key of new Set(keys)) {
    meta.signal.throwIfAborted();
    if (!CV_KEY_PATTERN.test(key)) {
      skipped += 1;
      continue;
    }
    await ctx.storage.delete(key);
    deleted += 1;
  }
  if (skipped > 0) ctx.logger.warn('storage purge skipped keys outside the CV prefixes', { skipped });
  ctx.logger.info('storage purged', { deleted });
};
