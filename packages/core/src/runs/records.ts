// Rows, reads and DTO mappers of the auto-run slice. Every read carries the user id: another
// user's run is indistinguishable from one that does not exist.
import { OPEN_RUN_STATUSES } from '@jaa/contracts';
import type {
  AutoRun,
  AutoRunConsentScope,
  AutoRunCounts,
  AutoRunItem,
  EventDetail,
  RunEvent,
  RunEventType,
} from '@jaa/contracts';
import {
  applicationEvents,
  applications,
  autoRunItems,
  autoRuns,
  consentReceipts,
  userDailyCounters,
} from '@jaa/db';
import type { applicationAttempts, Db } from '@jaa/db';
import { isInFlight } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import type { AppContext } from '../context';
import { toJobSummary } from '../discovery';
import { loadJobLinks, loadVisibleJobs } from '../discovery/job-records';

export type AutoRunRow = typeof autoRuns.$inferSelect;
export type AutoRunItemRow = typeof autoRunItems.$inferSelect;
export type ApplicationAttemptRow = typeof applicationAttempts.$inferSelect;
export type ConsentReceiptRow = typeof consentReceipts.$inferSelect;
type ApplicationEventRow = typeof applicationEvents.$inferSelect;

const OPEN_STATUSES: readonly AutoRunRow['status'][] = OPEN_RUN_STATUSES;

export function isOpenRun(run: Pick<AutoRunRow, 'status'>): boolean {
  return OPEN_STATUSES.includes(run.status);
}

/** A run that may still send: `active`, or `paused` and able to be resumed. */
export function isLiveRun(run: Pick<AutoRunRow, 'status' | 'expiresAt'>, now: Date): boolean {
  return (run.status === 'active' || run.status === 'paused') && now.getTime() < run.expiresAt.getTime();
}

export function runNotFound(): AppError {
  return new AppError('not_found', 'This run was not found.');
}

/** The UTC calendar day `user_daily_counters` counts in. */
export function dayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function startOfNextDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));
}

export async function findRun(db: Db, userId: string, runId: string): Promise<AutoRunRow | null> {
  const [row] = await db
    .select()
    .from(autoRuns)
    .where(and(eq(autoRuns.id, runId), eq(autoRuns.userId, userId)))
    .limit(1);
  return row ?? null;
}

/** The user's run, or `not_found` (also for an id that belongs to somebody else). */
export async function requireRun(db: Db, userId: string, runId: string): Promise<AutoRunRow> {
  const row = await findRun(db, userId, runId);
  if (row === null) throw runNotFound();
  return row;
}

/** The run row under `FOR UPDATE`: call it inside a transaction before changing the run or its items. */
export async function lockRun(tx: Db, userId: string, runId: string): Promise<AutoRunRow | null> {
  const [row] = await tx
    .select()
    .from(autoRuns)
    .where(and(eq(autoRuns.id, runId), eq(autoRuns.userId, userId)))
    .limit(1)
    .for('update');
  return row ?? null;
}

/** The user's one open run (`active`, `paused` or `stopping`), if any. */
export async function findOpenRun(db: Db, userId: string): Promise<AutoRunRow | null> {
  const [row] = await db
    .select()
    .from(autoRuns)
    .where(and(eq(autoRuns.userId, userId), inArray(autoRuns.status, [...OPEN_RUN_STATUSES])))
    .orderBy(desc(autoRuns.createdAt))
    .limit(1);
  return row ?? null;
}

export async function loadRunItems(db: Db, runId: string): Promise<AutoRunItemRow[]> {
  return db
    .select()
    .from(autoRunItems)
    .where(eq(autoRunItems.runId, runId))
    .orderBy(asc(autoRunItems.position), asc(autoRunItems.id));
}

export async function findRunItem(
  db: Db,
  runId: string,
  applicationId: string,
): Promise<AutoRunItemRow | null> {
  const [row] = await db
    .select()
    .from(autoRunItems)
    .where(and(eq(autoRunItems.runId, runId), eq(autoRunItems.applicationId, applicationId)))
    .limit(1);
  return row ?? null;
}

/** Moves an item to `to` if it is in one of `from`; false when it was not (somebody else moved it). */
export async function moveRunItem(
  db: Db,
  input: {
    runId: string;
    applicationId: string;
    from: readonly AutoRunItemRow['state'][];
    to: AutoRunItemRow['state'];
    now: Date;
  },
): Promise<boolean> {
  const rows = await db
    .update(autoRunItems)
    .set({ state: input.to, updatedAt: input.now })
    .where(
      and(
        eq(autoRunItems.runId, input.runId),
        eq(autoRunItems.applicationId, input.applicationId),
        inArray(autoRunItems.state, [...input.from]),
      ),
    )
    .returning({ id: autoRunItems.id });
  return rows.length > 0;
}

/** The consent receipt of a run, with its scope narrowed to the auto-run shape (null when it is not one). */
export async function loadRunConsent(
  db: Db,
  userId: string,
  consentReceiptId: string,
): Promise<{ row: ConsentReceiptRow; scope: AutoRunConsentScope } | null> {
  const [row] = await db
    .select()
    .from(consentReceipts)
    .where(and(eq(consentReceipts.id, consentReceiptId), eq(consentReceipts.userId, userId)))
    .limit(1);
  if (row === undefined || row.kind !== 'auto_run' || row.scope.kind !== 'auto_run') return null;
  return { row, scope: row.scope };
}

/** Applications counted against the per-day cap on `day`. */
export async function sentOnDay(db: Db, userId: string, day: string): Promise<number> {
  const [row] = await db
    .select({ sentCount: userDailyCounters.sentCount })
    .from(userDailyCounters)
    .where(and(eq(userDailyCounters.userId, userId), eq(userDailyCounters.day, day)))
    .limit(1);
  return row?.sentCount ?? 0;
}

/**
 * Gives one unit back to the run and day counters. Call it in the transaction that closes the
 * attempt the unit was taken for, so a unit is returned exactly once.
 */
export async function refundCaps(
  tx: Db,
  input: { userId: string; runId: string | null; day: string; now: Date },
): Promise<void> {
  if (input.runId !== null) {
    await tx
      .update(autoRuns)
      .set({ sentCount: sql`greatest(${autoRuns.sentCount} - 1, 0)`, updatedAt: input.now })
      .where(and(eq(autoRuns.id, input.runId), eq(autoRuns.userId, input.userId)));
  }
  await tx
    .update(userDailyCounters)
    .set({ sentCount: sql`greatest(${userDailyCounters.sentCount} - 1, 0)` })
    .where(and(eq(userDailyCounters.userId, input.userId), eq(userDailyCounters.day, input.day)));
}

/**
 * Appends a run-level event (no single application). Write it late in the transaction: the row
 * takes the user's event lock until the transaction ends.
 */
export async function writeRunEvent(
  db: Db,
  input: { userId: string; runId: string; type: RunEventType; detail?: EventDetail; at: Date },
): Promise<void> {
  await db.insert(applicationEvents).values({
    userId: input.userId,
    applicationId: null,
    runId: input.runId,
    type: input.type,
    detail: input.detail ?? {},
    at: input.at,
    createdAt: input.at,
  });
}

export function toRunEvent(row: ApplicationEventRow, runId: string): RunEvent {
  return {
    seq: row.seq,
    runId,
    applicationId: row.applicationId,
    type: row.type,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    detail: row.detail,
    at: row.at.toISOString(),
  };
}

/** `AutoRun` for a row of this user: the run, its items in order with their jobs, and the counts. */
export async function buildAutoRun(
  ctx: Pick<AppContext, 'clock'>,
  db: Db,
  run: AutoRunRow,
): Promise<AutoRun> {
  const now = ctx.clock.now();
  const itemRows = await loadRunItems(db, run.id);
  const ids = itemRows.map((item) => item.applicationId);
  const applicationRows =
    ids.length === 0
      ? []
      : await db
          .select({
            id: applications.id,
            status: applications.status,
            canonicalJobId: applications.canonicalJobId,
          })
          .from(applications)
          .where(and(eq(applications.userId, run.userId), inArray(applications.id, ids)));
  const byId = new Map(applicationRows.map((row) => [row.id, row]));
  const jobIds = applicationRows.map((row) => row.canonicalJobId);
  const jobs = await loadVisibleJobs(db, run.userId, jobIds);
  const links = await loadJobLinks(db, run.userId, jobIds);

  const counts: AutoRunCounts = {
    total: 0,
    pending: 0,
    inFlight: 0,
    done: 0,
    review: 0,
    cancelled: 0,
    failed: 0,
  };
  const items: AutoRunItem[] = [];
  for (const item of itemRows) {
    const application = byId.get(item.applicationId);
    const job = application === undefined ? undefined : jobs.get(application.canonicalJobId);
    // An application or job that is gone (account deletion in progress) has nothing to show.
    if (application === undefined || job === undefined) continue;
    counts.total += 1;
    if (item.state === 'in_flight') counts.inFlight += 1;
    else counts[item.state] += 1;
    items.push({
      applicationId: item.applicationId,
      job: toJobSummary(job, links.get(job.id)?.routeLabel ?? null, now),
      state: item.state,
      applicationStatus: application.status,
      inFlight: item.state === 'in_flight' || isInFlight(application.status),
    });
  }

  return {
    id: run.id,
    status: run.status,
    caps: { perRun: run.perRunCap, perDay: run.perDayCap },
    sentCount: run.sentCount,
    expiresAt: run.expiresAt.toISOString(),
    items,
    counts,
    createdAt: run.createdAt.toISOString(),
    pausedAt: run.pausedAt?.toISOString() ?? null,
    stoppedAt: run.stoppedAt?.toISOString() ?? null,
    completedAt: run.completedAt?.toISOString() ?? null,
  };
}
