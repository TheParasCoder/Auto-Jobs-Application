// Drafts prepared in the background: `applicationsPrepareBatch`, the switch's preparation after a
// search, and the `application.prepare` worker that prepares one draft and, with the switch on,
// hands it to `dispatchAutoApply`.
import type {
  ApplicationStatus,
  ApplicationsPrepareBatchBody,
  JobPayload,
  PrepareBatchItem,
  PrepareBatchResult,
} from '@jaa/contracts';
import { applications, jobs } from '@jaa/db';
import type { Db } from '@jaa/db';
import { isAppError } from '@jaa/platform';
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import { prepareDraft } from '../applications/draft';
import { createApplication } from '../applications/service';
import { writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import type { JobHandler } from '../jobs/types';
import { assertOnboardingComplete } from '../questionnaire';
import { dispatchAutoApply } from './dispatch';
import { AUTO_APPLY_SETTINGS } from './settings';
import { loadAutoApplySetting } from './state';

/** Statuses in which an application has no draft yet: background preparation applies. */
const WITHOUT_DRAFT: readonly ApplicationStatus[] = ['discovered', 'shortlisted'];

/** Queue key of the one background preparation of an application. */
export function prepareDedupeKey(applicationId: string): string {
  return `application.prepare:${applicationId}`;
}

/**
 * Enqueues one `application.prepare` per application (never two for one application while one is
 * unfinished), a few at a time: wave `n` may start `n x prepareWaveGapMs` after now. `db` may be a
 * transaction handle. Returns how many jobs were newly queued.
 */
export async function enqueuePreparations(
  ctx: AppContext,
  db: Db,
  applicationIds: readonly string[],
  now: Date,
  options: { refresh?: boolean } = {},
): Promise<number> {
  let queued = 0;
  for (const [index, applicationId] of applicationIds.entries()) {
    const wave = Math.floor(index / AUTO_APPLY_SETTINGS.prepareWaveSize);
    const result = await ctx.queue.enqueue(db, {
      kind: 'application.prepare',
      payload: options.refresh === true ? { applicationId, refresh: true } : { applicationId },
      dedupeKey: prepareDedupeKey(applicationId),
      runAt: new Date(now.getTime() + wave * AUTO_APPLY_SETTINGS.prepareWaveGapMs),
      priority: AUTO_APPLY_SETTINGS.preparePriority,
      maxAttempts: AUTO_APPLY_SETTINGS.prepareMaxAttempts,
    });
    if (!result.deduped) queued += 1;
  }
  return queued;
}

/** Codes a refused job takes as final: preparing again would be refused the same way. */
const TAKEN_AS_FINAL: ReadonlySet<string> = new Set(['not_found', 'job_expired', 'validation_failed']);

/**
 * `applicationsPrepareBatch`: puts each job on the candidate's list (exactly like `applicationCreate`:
 * one application per user and job, merges respected, another user's job is `not_found`) and queues
 * the background preparation of every application that has no draft yet. Idempotent per user and
 * job: asking again queues nothing new. Needs completed onboarding.
 */
export async function prepareApplicationsBatch(
  ctx: AppContext,
  userId: string,
  body: ApplicationsPrepareBatchBody,
): Promise<PrepareBatchResult> {
  await assertOnboardingComplete(ctx, ctx.db, userId);
  const items: PrepareBatchItem[] = [];
  const toPrepare: string[] = [];
  for (const jobId of [...new Set(body.jobIds)]) {
    try {
      const application = await createApplication(ctx, userId, { jobId });
      const preparing = WITHOUT_DRAFT.includes(application.status);
      if (preparing && !toPrepare.includes(application.id)) toPrepare.push(application.id);
      items.push({
        jobId,
        applicationId: application.id,
        status: application.status,
        preparing,
        error: null,
      });
    } catch (error) {
      if (!isAppError(error) || !TAKEN_AS_FINAL.has(error.code)) throw error;
      items.push({ jobId, applicationId: null, status: null, preparing: false, error: error.code });
    }
  }
  const queued = await enqueuePreparations(ctx, ctx.db, toPrepare, ctx.clock.now());
  return { items, queued };
}

/**
 * Called by `search.execute` inside the transaction that writes the results: with the switch on, the
 * new relevant ready matches (best first, at most `preparePerSearch`, jobs without an application)
 * become `shortlisted` applications and get a background preparation. Returns how many.
 */
export async function queueSearchPreparations(
  ctx: AppContext,
  tx: Db,
  userId: string,
  jobIds: readonly string[],
  now: Date,
): Promise<number> {
  if (jobIds.length === 0) return 0;
  const setting = await loadAutoApplySetting(tx, userId);
  if (setting === null || !setting.enabled) return 0;
  const wanted = [...new Set(jobIds)].slice(0, AUTO_APPLY_SETTINGS.preparePerSearch);
  const created = await tx
    .insert(applications)
    .values(
      wanted.map((canonicalJobId) => ({
        userId,
        canonicalJobId,
        status: 'shortlisted' as const,
        createdAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing({ target: [applications.userId, applications.canonicalJobId] })
    .returning({ id: applications.id, canonicalJobId: applications.canonicalJobId });
  const order = new Map(wanted.map((id, index) => [id, index]));
  created.sort((a, b) => (order.get(a.canonicalJobId) ?? 0) - (order.get(b.canonicalJobId) ?? 0));
  for (const row of created) {
    await writeApplicationEvent(tx, {
      userId,
      applicationId: row.id,
      type: 'status_changed',
      fromStatus: null,
      toStatus: 'shortlisted',
      detail: { reason: 'created', by: 'auto_apply' },
      at: now,
    });
  }
  await enqueuePreparations(
    ctx,
    tx,
    created.map((row) => row.id),
    now,
  );
  return created.length;
}

/**
 * After the candidate answered a question of a draft (`applicationAnswer`), so that one answer is
 * enough: with the switch on, a draft that is now ready goes to the dispatch (through the queue, so
 * the answer's request never waits for a send); an answer saved for later also prepares again the
 * candidate's other drafts that still wait for an answer, which may now be settled by it. Returns
 * how many background jobs were newly queued.
 */
export async function afterDraftAnswer(
  ctx: AppContext,
  userId: string,
  answered: { id: string; status: ApplicationStatus },
  savedForReuse: boolean,
): Promise<number> {
  const now = ctx.clock.now();
  let queued = 0;
  if (answered.status === 'draft_ready') {
    const setting = await loadAutoApplySetting(ctx.db, userId);
    if (setting !== null && setting.enabled) {
      queued += await enqueuePreparations(ctx, ctx.db, [answered.id], now);
    }
  }
  if (!savedForReuse) return queued;
  const waiting = await ctx.db
    .select({ id: applications.id })
    .from(applications)
    .where(
      and(
        eq(applications.userId, userId),
        eq(applications.status, 'needs_review'),
        isNull(applications.runId),
        ne(applications.id, answered.id),
      ),
    )
    .orderBy(asc(applications.updatedAt))
    .limit(AUTO_APPLY_SETTINGS.refreshAfterAnswer);
  queued += await enqueuePreparations(
    ctx,
    ctx.db,
    waiting.map((row) => row.id),
    now,
    { refresh: true },
  );
  return queued;
}

/**
 * `application.prepare`: prepares the draft of one application (if it still has none, or again when
 * asked to refresh a draft that waits for an answer), then, with the switch on, sends it when it may
 * be sent. Safe to run twice: a prepared application is not prepared again, and the dispatch only
 * takes `draft_ready` applications outside a run.
 */
export const applicationPrepareHandler: JobHandler = async (ctx, payload, meta) => {
  const { applicationId, refresh } = payload as JobPayload<'application.prepare'>;
  const [row] = await ctx.db.select().from(applications).where(eq(applications.id, applicationId)).limit(1);
  // Gone with the account: nothing to do.
  if (row === undefined) return;
  const stale = refresh === true && row.status === 'needs_review' && row.runId === null;
  if (WITHOUT_DRAFT.includes(row.status) || stale) {
    try {
      await prepareDraft(ctx, row.userId, row.id, {}, { signal: meta.signal });
    } catch (error) {
      // A refusal that will not change by trying again (closed posting, onboarding undone, status
      // moved on): the application stays as it is and shows why when the candidate opens it.
      if (
        isAppError(error) &&
        error.httpStatus < 500 &&
        error.code !== 'version_conflict' &&
        error.code !== 'rate_limited'
      ) {
        ctx.logger.info('background preparation ended', { applicationId, code: error.code });
        return;
      }
      throw error;
    }
  }
  await dispatchAutoApply(ctx, row.userId, [row.id]);
};

/** Applications of this user without a draft whose background preparation is waiting or running. */
export async function countPreparing(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(jobs)
    .where(
      and(
        eq(jobs.kind, 'application.prepare'),
        inArray(jobs.status, ['queued', 'running']),
        sql`${jobs.payload} ->> 'applicationId' in (select ${applications.id}::text from ${applications} where ${applications.userId} = ${userId} and ${inArray(applications.status, [...WITHOUT_DRAFT])})`,
      ),
    );
  return row?.n ?? 0;
}
