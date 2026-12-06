// What the two workers share: closing an attempt and moving the application, the item and the
// run with it (40-worker sections 5F and 6). Every function here runs inside the caller's
// transaction and locks the application row first, so the outcomes of one application are serial.
import type { EventDetail } from '@jaa/contracts';
import { applicationAttempts, applicationDrafts, applications, providerReceipts } from '@jaa/db';
import type { Db } from '@jaa/db';
import type { ProviderReceipt } from '@jaa/providers';
import { and, count, eq, inArray } from 'drizzle-orm';

import { currentDraft, findCv, findReceipt } from '../applications/records';
import type { ApplicationDraftRow, ApplicationRow } from '../applications/records';
import { buildReceiptSummary } from '../applications/run-support';
import { transitionApplication, writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import { reconcileDedupeKey, settleAutoRun } from './lifecycle';
import { dayKey, isLiveRun, lockRun, moveRunItem, refundCaps } from './records';
import type { ApplicationAttemptRow } from './records';
import { AUTO_RUN_SETTINGS } from './settings';

type AttemptStatus = ApplicationAttemptRow['status'];

/** A status reason, an attempt error code or an event detail value: always a short code. */
export function toCode(value: string, fallback = 'unspecified'): string {
  const code = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '_')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64);
  return code === '' ? fallback : code;
}

/** The application row under `FOR UPDATE`: the serialisation point of everything that sends. */
export async function lockApplication(
  tx: Db,
  userId: string,
  applicationId: string,
): Promise<ApplicationRow | null> {
  const [row] = await tx
    .select()
    .from(applications)
    .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
    .limit(1)
    .for('update');
  return row ?? null;
}

export async function findAttempt(db: Db, attemptId: string): Promise<ApplicationAttemptRow | null> {
  const [row] = await db
    .select()
    .from(applicationAttempts)
    .where(eq(applicationAttempts.id, attemptId))
    .limit(1);
  return row ?? null;
}

/** The attempt that may still reach the provider or may have reached it, if there is one. */
export async function findUnfinishedAttempt(
  db: Db,
  userId: string,
  applicationId: string,
): Promise<ApplicationAttemptRow | null> {
  const [row] = await db
    .select()
    .from(applicationAttempts)
    .where(
      and(
        eq(applicationAttempts.applicationId, applicationId),
        eq(applicationAttempts.userId, userId),
        inArray(applicationAttempts.status, ['prepared', 'sending', 'unknown']),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Attempts this application has had in this run (the bound on automatic retries). */
export async function attemptsInRun(db: Db, userId: string, applicationId: string, runId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(applicationAttempts)
    .where(
      and(
        eq(applicationAttempts.applicationId, applicationId),
        eq(applicationAttempts.userId, userId),
        eq(applicationAttempts.runId, runId),
      ),
    );
  return row?.n ?? 0;
}

/**
 * Moves an attempt out of `from` into a closed or settled status. Returns the row, or null when
 * the attempt was no longer in one of `from`: somebody else decided it, and the caller must not
 * act on its own result (this conditional update is what makes every outcome apply exactly once).
 */
export async function closeAttempt(
  tx: Db,
  input: {
    attemptId: string;
    from: readonly AttemptStatus[];
    to: AttemptStatus;
    errorCode: string | null;
    now: Date;
  },
): Promise<ApplicationAttemptRow | null> {
  const finished = input.to !== 'unknown';
  const [row] = await tx
    .update(applicationAttempts)
    .set({
      status: input.to,
      errorCode: input.errorCode,
      ...(finished ? { finishedAt: input.now } : {}),
      updatedAt: input.now,
    })
    .where(
      and(eq(applicationAttempts.id, input.attemptId), inArray(applicationAttempts.status, [...input.from])),
    )
    .returning();
  return row ?? null;
}

async function draftOfAttempt(tx: Db, attempt: ApplicationAttemptRow): Promise<ApplicationDraftRow | null> {
  const [row] = await tx
    .select()
    .from(applicationDrafts)
    .where(
      and(
        eq(applicationDrafts.applicationId, attempt.applicationId),
        eq(applicationDrafts.userId, attempt.userId),
        eq(applicationDrafts.version, attempt.draftVersion),
      ),
    )
    .limit(1);
  return row ?? currentDraft(tx, { applicationId: attempt.applicationId, userId: attempt.userId });
}

function acceptedAtOf(receipt: ProviderReceipt, now: Date): Date {
  const at = new Date(receipt.acceptedAt);
  return Number.isNaN(at.getTime()) ? now : at;
}

/**
 * The provider accepted the application: attempt `accepted`, ONE receipt, application `submitted`,
 * item `done`. Used by the submit worker (`reconciled: false`) and by reconciliation
 * (`reconciled: true`): the provider accepted once, it is recorded once. Returns false when the
 * attempt or the application had already been decided.
 */
export async function recordAcceptance(
  tx: Db,
  input: {
    attemptId: string;
    userId: string;
    receipt: ProviderReceipt;
    reconciled: boolean;
    now: Date;
  },
): Promise<boolean> {
  const { attemptId, userId, receipt, reconciled, now } = input;
  const before = await findAttempt(tx, attemptId);
  if (before === null || before.userId !== userId) return false;
  const application = await lockApplication(tx, userId, before.applicationId);
  if (application === null) return false;
  if (application.status !== 'submitting' && application.status !== 'unknown_outcome') return false;
  const attempt = await closeAttempt(tx, {
    attemptId,
    from: ['sending', 'unknown'],
    to: 'accepted',
    errorCode: null,
    now,
  });
  if (attempt === null) return false;

  const draft = await draftOfAttempt(tx, attempt);
  if ((await findReceipt(tx, userId, application.id)) === null) {
    const cv = draft === null || draft.cvAssetId === null ? null : await findCv(tx, userId, draft.cvAssetId);
    await tx.insert(providerReceipts).values({
      attemptId: attempt.id,
      applicationId: application.id,
      userId,
      provider: attempt.provider,
      tenant: attempt.tenant,
      providerReceiptId: receipt.providerReceiptId,
      acceptedAt: acceptedAtOf(receipt, now),
      summary:
        draft === null
          ? {
              sourceJobId: attempt.sourceJobId,
              formRevision: attempt.formRevision,
              questionIds: [],
              cvAssetId: null,
              cvSha256: null,
              provider: receipt.summary,
            }
          : buildReceiptSummary(draft, {
              sourceJobId: attempt.sourceJobId,
              cvSha256: cv?.sha256 ?? null,
              provider: receipt.summary,
            }),
      reconciled,
      createdAt: now,
    });
  }
  await transitionApplication(tx, {
    applicationId: application.id,
    userId,
    to: 'submitted',
    reason: null,
    now,
    runId: attempt.runId,
    set: { submittedAt: acceptedAtOf(receipt, now) },
  });
  const detail: EventDetail = { attemptNo: attempt.attemptNo, provider: attempt.provider };
  await writeApplicationEvent(tx, {
    userId,
    applicationId: application.id,
    runId: attempt.runId,
    type: reconciled ? 'reconcile_accepted' : 'attempt_accepted',
    detail,
    at: now,
  });
  await writeApplicationEvent(tx, {
    userId,
    applicationId: application.id,
    runId: attempt.runId,
    type: 'receipt_stored',
    detail: { reconciled },
    at: now,
  });
  if (attempt.runId !== null) {
    await moveRunItem(tx, {
      runId: attempt.runId,
      applicationId: application.id,
      from: ['in_flight', 'pending', 'review'],
      to: 'done',
      now,
    });
    await settleAutoRun(tx, { runId: attempt.runId, userId, now });
  }
  return true;
}

export type NotDeliveredResult = 'requeued' | 'held' | 'failed' | 'ignored';

/**
 * The provider did NOT take the application and says so (nothing left the process, a retryable
 * refusal, or reconciliation found nothing): the attempt is closed, its cap units are given back,
 * and the application either waits for another try (`submitting -> failed_retryable -> queued`,
 * item `pending`) while the run is live and attempts remain, or ends as `failed_final`.
 *
 * `requeued`: the run is active, the caller schedules the next submit. `held`: the run is paused,
 * `autoRunResume` will. The same idempotency key is used by every later attempt.
 */
export async function recordNotDelivered(
  tx: Db,
  input: {
    attemptId: string;
    userId: string;
    from: readonly AttemptStatus[];
    to: Extract<AttemptStatus, 'failed_transport' | 'rejected'>;
    /** Why, as a code: the attempt's `error_code` and the reason on the application. */
    code: string;
    event: 'attempt_not_sent' | 'attempt_rejected' | 'reconcile_not_found';
    detail?: EventDetail;
    now: Date;
  },
): Promise<NotDeliveredResult> {
  const { attemptId, userId, now } = input;
  const code = toCode(input.code);
  const before = await findAttempt(tx, attemptId);
  if (before === null || before.userId !== userId) return 'ignored';
  const application = await lockApplication(tx, userId, before.applicationId);
  if (application === null) return 'ignored';
  const attempt = await closeAttempt(tx, {
    attemptId,
    from: input.from,
    to: input.to,
    errorCode: code,
    now,
  });
  if (attempt === null) return 'ignored';
  await refundCaps(tx, { userId, runId: attempt.runId, day: dayKey(attempt.preparedAt), now });
  await writeApplicationEvent(tx, {
    userId,
    applicationId: application.id,
    runId: attempt.runId,
    type: input.event,
    detail: { attemptNo: attempt.attemptNo, code, ...(input.detail ?? {}) },
    at: now,
  });
  if (application.status !== 'submitting') {
    // `unknown_outcome` is the candidate's to resolve; nothing is retried from there.
    if (application.status === 'unknown_outcome') {
      await transitionApplication(tx, {
        applicationId: application.id,
        userId,
        to: 'draft_ready',
        reason: code,
        now,
        runId: attempt.runId,
        set: { runId: null, mode: null },
      });
      if (attempt.runId !== null) {
        await moveRunItem(tx, {
          runId: attempt.runId,
          applicationId: application.id,
          from: ['in_flight', 'review'],
          to: 'failed',
          now,
        });
        await settleAutoRun(tx, { runId: attempt.runId, userId, now });
      }
    }
    return 'ignored';
  }

  const run = attempt.runId === null ? null : await lockRun(tx, userId, attempt.runId);
  const used = run === null ? 0 : await attemptsInRun(tx, userId, application.id, run.id);
  if (run !== null && isLiveRun(run, now) && used < AUTO_RUN_SETTINGS.maxSubmitAttempts) {
    await transitionApplication(tx, {
      applicationId: application.id,
      userId,
      to: 'failed_retryable',
      reason: code,
      now,
      runId: run.id,
    });
    await transitionApplication(tx, {
      applicationId: application.id,
      userId,
      to: 'queued',
      reason: null,
      now,
      runId: run.id,
      detail: { retry: used + 1 },
    });
    await moveRunItem(tx, {
      runId: run.id,
      applicationId: application.id,
      from: ['in_flight'],
      to: 'pending',
      now,
    });
    return run.status === 'active' ? 'requeued' : 'held';
  }

  await finishInFlight(tx, {
    application,
    runId: attempt.runId,
    to: 'failed_final',
    reason: code,
    item: 'failed',
    now,
  });
  return 'failed';
}

/**
 * Ends an application that is `submitting` without a receipt: `needs_review`, `failed_final` or
 * `unknown_outcome`, with the matching item state, then lets the run close if this was its last item.
 */
export async function finishInFlight(
  tx: Db,
  input: {
    application: Pick<ApplicationRow, 'id' | 'userId'>;
    runId: string | null;
    to: 'needs_review' | 'failed_final' | 'unknown_outcome';
    reason: string;
    item: 'review' | 'failed';
    detail?: EventDetail;
    now: Date;
  },
): Promise<void> {
  const { application, runId, now } = input;
  await transitionApplication(tx, {
    applicationId: application.id,
    userId: application.userId,
    to: input.to,
    reason: toCode(input.reason),
    now,
    runId,
    ...(input.detail === undefined ? {} : { detail: input.detail }),
  });
  if (runId !== null) {
    await moveRunItem(tx, {
      runId,
      applicationId: application.id,
      from: ['in_flight', 'pending'],
      to: input.item,
      now,
    });
    await settleAutoRun(tx, { runId, userId: application.userId, now });
  }
}

/** Queues the reconciliation of one attempt (at most one unfinished job per attempt). */
export async function enqueueReconcile(
  ctx: Pick<AppContext, 'queue'>,
  db: Db,
  attempt: Pick<ApplicationAttemptRow, 'id' | 'userId' | 'applicationId' | 'runId'>,
  input: { now: Date; runAt?: Date; cause: string },
): Promise<void> {
  const result = await ctx.queue.enqueue(db, {
    kind: 'application.reconcile',
    payload: { attemptId: attempt.id },
    dedupeKey: reconcileDedupeKey(attempt.id),
    ...(input.runAt === undefined ? {} : { runAt: input.runAt }),
  });
  if (result.deduped) return;
  await writeApplicationEvent(db, {
    userId: attempt.userId,
    applicationId: attempt.applicationId,
    runId: attempt.runId,
    type: 'reconcile_scheduled',
    detail: { cause: toCode(input.cause) },
    at: input.now,
  });
}
