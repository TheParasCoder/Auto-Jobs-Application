// Applications: one history per user and canonical job, manual handoff, the candidate's own reports.
import { BUCKET_STATUSES } from '@jaa/contracts';
import type {
  Application,
  ApplicationCreateBody,
  ApplicationDetail,
  ApplicationEventPage,
  ApplicationListQuery,
  ApplicationPage,
  ApplicationReconcileBody,
  ApplicationStatus,
  EventsQuery,
  Handoff,
  Receipt,
  ReconcileResolution,
  RouteLabel,
  RunItemState,
} from '@jaa/contracts';
import { applicationAttempts, applicationEvents, applications, autoRunItems } from '@jaa/db';
import type { Db } from '@jaa/db';
import { assessUrl, describeUrlRejection, effectiveRoute } from '@jaa/domain';
import type { UrlRejectReason } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { portalForUrl } from '@jaa/providers';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { effectiveJobStatus, loadVisibleJob, sourceRouteOf } from '../discovery';
import type { CanonicalJobRow } from '../discovery';
import { loadJobLinks, loadMergedInto, loadVisibleJobs } from '../discovery/job-records';
import { assertOnboardingComplete } from '../questionnaire';
import { buildApplication, buildApplicationDetail } from './detail';
import { findReceipt, requireApplication, toApplication, toApplicationEvent, toReceipt } from './records';
import type { ApplicationRow } from './records';
import { transitionApplication, writeApplicationEvent } from './transition';

const MERGE_CHAIN_LIMIT = 8;

/** The job that carries the application: the end of the user's own merge chain, else the job itself. */
async function mergeTargetOf(db: Db, userId: string, job: CanonicalJobRow): Promise<CanonicalJobRow> {
  let current = job;
  for (let hop = 0; hop < MERGE_CHAIN_LIMIT; hop += 1) {
    const targetId = (await loadJobLinks(db, userId, [current.id])).get(current.id)?.mergedIntoJobId ?? null;
    if (targetId === null || targetId === current.id) return current;
    const target = (await loadVisibleJobs(db, userId, [targetId])).get(targetId);
    if (target === undefined) return current;
    current = target;
  }
  return current;
}

/**
 * `applicationCreate`: puts a job on the candidate's list (`shortlisted`). One application exists
 * per user and canonical job, and the user's own merges count: asking again, or asking for a job
 * merged with one that already has an application, returns that application unchanged.
 */
export async function createApplication(
  ctx: AppContext,
  userId: string,
  body: ApplicationCreateBody,
): Promise<Application> {
  const now = ctx.clock.now();
  // Another user's private job is `not_found`, exactly like an id that names nothing.
  const requested = await loadVisibleJob(ctx.db, userId, body.jobId);
  const row = await ctx.db.transaction(async (tx) => {
    const target = await mergeTargetOf(tx, userId, requested);
    const group = [target.id, ...((await loadMergedInto(tx, userId, [target.id])).get(target.id) ?? [])];
    const [existing] = await tx
      .select()
      .from(applications)
      .where(and(eq(applications.userId, userId), inArray(applications.canonicalJobId, group)))
      .orderBy(asc(applications.createdAt), asc(applications.id))
      .limit(1);
    if (existing !== undefined) return existing;

    await assertOnboardingComplete(ctx, tx, userId);
    if (effectiveJobStatus(target, now) === 'expired') {
      throw new AppError('job_expired', 'This posting is no longer listed.');
    }
    const [created] = await tx
      .insert(applications)
      .values({ userId, canonicalJobId: target.id, status: 'shortlisted', createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: [applications.userId, applications.canonicalJobId] })
      .returning();
    if (created === undefined) {
      // Lost a race against the same request: the unique key kept the other row.
      const [winner] = await tx
        .select()
        .from(applications)
        .where(and(eq(applications.userId, userId), eq(applications.canonicalJobId, target.id)))
        .limit(1);
      if (winner === undefined) throw new AppError('conflict', 'Try again.');
      return winner;
    }
    await writeApplicationEvent(tx, {
      userId,
      applicationId: created.id,
      type: 'status_changed',
      fromStatus: null,
      toStatus: 'shortlisted',
      detail: { reason: 'created' },
      at: now,
    });
    return created;
  });
  return buildApplication(ctx, ctx.db, row);
}

interface ListCursor {
  /** `updated_at` of the last row, ISO, millisecond precision. */
  u: string;
  /** Its id (tie-break). */
  i: string;
}

function encodeCursor(row: ApplicationRow): string {
  const cursor: ListCursor = { u: row.updatedAt.toISOString(), i: row.id };
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): ListCursor {
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof value === 'object' && value !== null && 'u' in value && 'i' in value) {
      const { u, i } = value;
      if (
        typeof u === 'string' &&
        typeof i === 'string' &&
        !Number.isNaN(Date.parse(u)) &&
        /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(i)
      ) {
        return { u: new Date(Date.parse(u)).toISOString(), i };
      }
    }
  } catch {
    // Reported below: a cursor is opaque to the client, so any damage is the same error.
  }
  throw new AppError('validation_failed', 'This page link is not valid. Start again from the first page.', {
    details: { part: 'query', issues: [{ path: 'cursor', code: 'invalid_cursor' }] },
  });
}

/** `applicationList`: most recently changed first; `bucket` and `status` narrow it (both = both must hold). */
export async function listApplications(
  ctx: AppContext,
  userId: string,
  query: ApplicationListQuery,
): Promise<ApplicationPage> {
  let statuses: ApplicationStatus[] | null = null;
  if (query.bucket !== undefined) statuses = [...BUCKET_STATUSES[query.bucket]];
  if (query.status !== undefined) {
    statuses = statuses === null || statuses.includes(query.status) ? [query.status] : [];
  }
  if (statuses !== null && statuses.length === 0) return { items: [], nextCursor: null };

  // Rows written by the database clock carry microseconds; the cursor carries milliseconds.
  const stamp = sql`date_trunc('milliseconds', ${applications.updatedAt})`;
  const after = query.cursor === undefined ? null : decodeCursor(query.cursor);
  const rows = await ctx.db
    .select()
    .from(applications)
    .where(
      and(
        eq(applications.userId, userId),
        statuses === null ? undefined : inArray(applications.status, statuses),
        after === null
          ? undefined
          : sql`(${stamp}, ${applications.id}) < (${after.u}::timestamptz, ${after.i}::uuid)`,
      ),
    )
    .orderBy(desc(stamp), desc(applications.id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);
  const jobIds = page.map((row) => row.canonicalJobId);
  const jobs = await loadVisibleJobs(ctx.db, userId, jobIds);
  const links = await loadJobLinks(ctx.db, userId, jobIds);
  const now = ctx.clock.now();
  const items: Application[] = [];
  for (const row of page) {
    const job = jobs.get(row.canonicalJobId);
    if (job === undefined) continue;
    items.push(toApplication(row, job, links.get(job.id)?.routeLabel ?? null, now));
  }
  const last = page.at(-1);
  return { items, nextCursor: rows.length > query.limit && last !== undefined ? encodeCursor(last) : null };
}

/** `applicationGet` */
export async function getApplication(
  ctx: AppContext,
  userId: string,
  applicationId: string,
): Promise<ApplicationDetail> {
  return buildApplicationDetail(ctx, ctx.db, await requireApplication(ctx.db, userId, applicationId));
}

/** Plain-http loopback links exist only where the fixture services run on this machine. */
function loopbackAllowed(ctx: AppContext): boolean {
  return (ctx.config.env === 'development' || ctx.config.env === 'test') && ctx.config.fixtures.enabled;
}

export type HandoffAssessment =
  | { ok: true; handoff: Handoff; destination: 'apply_link' | 'posting_page' }
  | { ok: false; reason: UrlRejectReason };

/**
 * Where "Open application page" leads for this job, judged now with `assessUrl` (a stored link is
 * not trusted because it was stored). Reads nothing and writes nothing; the server never fetches it.
 */
export function assessHandoff(
  ctx: AppContext,
  job: Pick<CanonicalJobRow, 'applyUrl' | 'originalUrl' | 'routeType' | 'routeEvidence'>,
  label: RouteLabel | null,
): HandoffAssessment {
  const assessed = assessUrl(job.applyUrl ?? job.originalUrl, { allowLoopbackHttp: loopbackAllowed(ctx) });
  if (!assessed.ok) return { ok: false, reason: assessed.reason };
  return {
    ok: true,
    destination: job.applyUrl === null ? 'posting_page' : 'apply_link',
    handoff: {
      url: assessed.url,
      hostname: assessed.hostname,
      idn: assessed.idn,
      routeType: effectiveRoute(sourceRouteOf(job), label).type,
      portal: portalForUrl(assessed.url),
    },
  };
}

/**
 * `applicationHandoff`: where "Open application page" will lead. The stored link is judged again
 * with `assessUrl` at the moment of the click (a stored value is not trusted because it was stored);
 * a link that fails is `url_rejected` and nothing is returned to open. The server never fetches the
 * link. Writes a `handoff_opened` event that names the host, never the full address.
 */
export async function openHandoff(ctx: AppContext, userId: string, applicationId: string): Promise<Handoff> {
  const now = ctx.clock.now();
  const application = await requireApplication(ctx.db, userId, applicationId);
  const job = await loadVisibleJob(ctx.db, userId, application.canonicalJobId);
  const label = (await loadJobLinks(ctx.db, userId, [job.id])).get(job.id)?.routeLabel ?? null;
  const assessed = assessHandoff(ctx, job, label);
  if (!assessed.ok) {
    ctx.logger.warn('handoff refused', { applicationId, reason: assessed.reason });
    throw new AppError('url_rejected', describeUrlRejection(assessed.reason), {
      details: { reason: assessed.reason },
    });
  }
  const { handoff } = assessed;
  await writeApplicationEvent(ctx.db, {
    userId,
    applicationId,
    type: 'handoff_opened',
    detail: {
      hostname: handoff.hostname,
      idn: handoff.idn,
      routeType: handoff.routeType,
      portal: handoff.portal,
      destination: assessed.destination,
    },
    at: now,
  });
  return handoff;
}

/** Moves the item of the application's run out of the way when the candidate decides by hand. */
async function settleRunItem(
  db: Db,
  application: ApplicationRow,
  from: readonly RunItemState[],
  to: RunItemState,
  now: Date,
): Promise<boolean> {
  if (application.runId === null) return false;
  const changed = await db
    .update(autoRunItems)
    .set({ state: to, updatedAt: now })
    .where(
      and(
        eq(autoRunItems.runId, application.runId),
        eq(autoRunItems.applicationId, application.id),
        inArray(autoRunItems.state, [...from]),
      ),
    )
    .returning({ id: autoRunItems.id });
  return changed.length > 0;
}

/**
 * `applicationManualReport`: the candidate says they applied themselves. The application becomes
 * `submitted_manual` with `manual_reported_at`; no receipt is created and `submitted_at` stays empty,
 * so a report can never look like a provider-confirmed submission. Reporting again returns the
 * same application and writes nothing.
 */
export async function reportManual(
  ctx: AppContext,
  userId: string,
  applicationId: string,
): Promise<Application> {
  const now = ctx.clock.now();
  const row = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    if (application.status === 'submitted_manual') return application;
    const updated = await transitionApplication(tx, {
      applicationId,
      userId,
      to: 'submitted_manual',
      reason: 'manual_report',
      now,
      expectedVersion: application.version,
      set: { mode: 'manual' },
    });
    if (application.status === 'unknown_outcome')
      await settleRunItem(tx, application, ['review'], 'done', now);
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      type: 'manual_reported',
      detail: { from: application.status },
      at: now,
    });
    return updated;
  });
  return buildApplication(ctx, ctx.db, row);
}

/** `applicationSkip`: off the list, kept in history. A queued item of a run is cancelled with it. */
export async function skipApplication(
  ctx: AppContext,
  userId: string,
  applicationId: string,
): Promise<Application> {
  const now = ctx.clock.now();
  const row = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    if (application.status === 'skipped') return application;
    const updated = await transitionApplication(tx, {
      applicationId,
      userId,
      to: 'skipped',
      reason: 'skipped_by_candidate',
      now,
      expectedVersion: application.version,
    });
    if (await settleRunItem(tx, application, ['pending'], 'cancelled', now)) {
      await writeApplicationEvent(tx, {
        userId,
        applicationId,
        runId: application.runId,
        type: 'run_item_cancelled',
        detail: { reason: 'skipped_by_candidate' },
        at: now,
      });
    }
    return updated;
  });
  return buildApplication(ctx, ctx.db, row);
}

/** `applicationRestore`: a skipped application returns to the list as `shortlisted` (prepare a draft again). */
export async function restoreApplication(
  ctx: AppContext,
  userId: string,
  applicationId: string,
): Promise<Application> {
  const now = ctx.clock.now();
  const application = await requireApplication(ctx.db, userId, applicationId);
  if (application.status !== 'skipped') {
    throw new AppError('invalid_transition', 'Only a skipped application can be restored.', {
      details: { from: application.status, to: 'shortlisted' },
    });
  }
  const row = await transitionApplication(ctx.db, {
    applicationId,
    userId,
    to: 'shortlisted',
    expectedVersion: application.version,
    reason: null,
    now,
    detail: { action: 'restored' },
  });
  return buildApplication(ctx, ctx.db, row);
}

const RECONCILE_OUTCOME: Readonly<
  Record<ReconcileResolution, { to: ApplicationStatus; reason: string | null; item: RunItemState }>
> = {
  confirmed_received: { to: 'submitted_manual', reason: 'manual_reconcile_received', item: 'done' },
  not_received_final: { to: 'failed_final', reason: 'manual_reconcile_not_received', item: 'failed' },
  not_received_retry: { to: 'draft_ready', reason: null, item: 'cancelled' },
};

/**
 * `applicationReconcile`: the candidate settles an application whose outcome the provider could not
 * confirm (`unknown_outcome` only).
 * - `confirmed_received`: `submitted_manual` (their word, so it is a manual report: no receipt);
 * - `not_received_final`: `failed_final`;
 * - `not_received_retry`: `draft_ready`, to be reviewed and queued again by the candidate.
 * When the candidate says nothing was received, the attempt that was left open is closed, so a
 * later attempt (with the same idempotency key) is possible.
 */
export async function reconcileManually(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  body: ApplicationReconcileBody,
): Promise<Application> {
  const now = ctx.clock.now();
  const outcome = RECONCILE_OUTCOME[body.resolution];
  const row = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    if (application.status !== 'unknown_outcome') {
      throw new AppError(
        'invalid_transition',
        'Only an application with an unknown outcome can be settled.',
        {
          details: { from: application.status, action: 'reconcile' },
        },
      );
    }
    const updated = await transitionApplication(tx, {
      applicationId,
      userId,
      to: outcome.to,
      reason: outcome.reason,
      now,
      expectedVersion: application.version,
      detail: { resolution: body.resolution },
      ...(body.resolution === 'confirmed_received' ? { set: { mode: 'manual' as const } } : {}),
    });
    const received = body.resolution === 'confirmed_received';
    await tx
      .update(applicationAttempts)
      .set({
        // "Received" is the candidate's word, not the provider's: the attempt stays `unknown`.
        ...(received ? {} : { status: 'failed_transport' as const }),
        errorCode: received ? 'manual_confirmed_received' : 'manual_not_received',
        finishedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(applicationAttempts.applicationId, applicationId),
          eq(applicationAttempts.userId, userId),
          inArray(applicationAttempts.status, ['prepared', 'sending', 'unknown']),
        ),
      );
    await settleRunItem(tx, application, ['review', 'in_flight'], outcome.item, now);
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      runId: application.runId,
      type: 'manual_reconciled',
      detail: { resolution: body.resolution },
      at: now,
    });
    return updated;
  });
  return buildApplication(ctx, ctx.db, row);
}

/** `applicationEvents`: the application's feed, oldest first, after the given sequence number. */
export async function listApplicationEvents(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  query: EventsQuery,
): Promise<ApplicationEventPage> {
  await requireApplication(ctx.db, userId, applicationId);
  const rows = await ctx.db
    .select()
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.userId, userId),
        eq(applicationEvents.applicationId, applicationId),
        gt(applicationEvents.seq, query.after),
      ),
    )
    .orderBy(asc(applicationEvents.seq))
    .limit(query.limit);
  return {
    items: rows.map((row) => toApplicationEvent(row, applicationId)),
    nextAfter: rows.at(-1)?.seq ?? query.after,
  };
}

/** `applicationReceipt`: the provider's receipt. A manual report has none (`not_found`). */
export async function getApplicationReceipt(
  ctx: AppContext,
  userId: string,
  applicationId: string,
): Promise<Receipt> {
  await requireApplication(ctx.db, userId, applicationId);
  const receipt = await findReceipt(ctx.db, userId, applicationId);
  if (receipt === null) {
    throw new AppError('not_found', 'There is no provider receipt for this application.');
  }
  return toReceipt(receipt);
}
