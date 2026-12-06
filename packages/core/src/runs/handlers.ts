// The two workers of the submission pipeline (40-worker sections 5 and 6).
//
// `application.submit` walks steps A to F in that order. What keeps it from ever sending twice:
// - step B: an attempt left in `sending` or `unknown` is never sent again, only reconciled;
// - step D locks the application row, re-checks everything that can change, takes the caps with
//   conditional updates and inserts the attempt (`prepared`) under the one-open-attempt index;
// - step E moves the attempt `prepared -> sending` with a conditional update and commits BEFORE the
//   request leaves, so a crash after that point is visible as `sending`;
// - every outcome is applied through a conditional update of the attempt, so it applies once;
// - the idempotency key is derived from ids only and is the same for every attempt.
//
// No transaction is ever open across a provider call.
import { FormSchemaSchema } from '@jaa/contracts';
import type {
  ApplicationReconcilePayload,
  ApplicationSubmitPayload,
  EventDetail,
  FormSchema,
} from '@jaa/contracts';
import { applicationAttempts, autoRuns, isUniqueViolation, userDailyCounters } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError, sha256Hex } from '@jaa/platform';
import type {
  JobRef,
  ProviderAdapter,
  ProviderContext,
  ReconcileResult,
  SubmitRequest,
  SubmitResult,
} from '@jaa/providers';
import { and, eq, lt, max, sql } from 'drizzle-orm';

import { findApplication, findReceipt } from '../applications/records';
import type { ApplicationRow } from '../applications/records';
import {
  applicationIdempotencyKey,
  buildSubmitRequest,
  draftRequiredReviewCount,
  hashSubmitRequest,
  jobRefOf,
  loadApplicationForRun,
} from '../applications/run-support';
import type { ApplicationForRun } from '../applications/run-support';
import { transitionApplication, writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import { effectiveJobStatus, isJobFresh } from '../discovery';
import type { JobHandler, JobMeta } from '../jobs/types';
import { evaluatePolicy, loadPolicyFacts } from '../policy';
import { loadApprovedProfile } from '../profile';
import { expireAutoRun, releaseQueuedItem, settleAutoRun } from './lifecycle';
import {
  attemptsInRun,
  closeAttempt,
  enqueueReconcile,
  findAttempt,
  findUnfinishedAttempt,
  finishInFlight,
  lockApplication,
  recordAcceptance,
  recordNotDelivered,
  toCode,
} from './pipeline';
import {
  dayKey,
  findRunItem,
  loadRunConsent,
  lockRun,
  moveRunItem,
  refundCaps,
  startOfNextDay,
  writeRunEvent,
} from './records';
import type { ApplicationAttemptRow, AutoRunRow } from './records';
import { AUTO_RUN_SETTINGS } from './settings';

type HandlerResult = void | { retryAt: Date };

/** Where the submit worker is between two commits. Tests use it to stop the worker there. */
export type SubmitCheckpoint =
  /** Step D committed: the attempt is `prepared`, nothing was sent. */
  | 'prepared'
  /** Step E committed: the attempt is `sending`, the request has not left yet. */
  | 'sending'
  /** The provider call returned; its outcome is not recorded yet. */
  | 'sent';

export interface SubmitHandlerOptions {
  /** Timeout of the application POST. Default `AUTO_RUN_SETTINGS.submitTimeoutMs`. */
  submitTimeoutMs?: number;
  /**
   * Called after each commit of steps D and E and after the provider call. Throwing here is what a
   * crash at that point looks like to the rest of the system. Never set outside tests.
   */
  checkpoint?: (stage: SubmitCheckpoint) => void | Promise<void>;
}

export interface ReconcileHandlerOptions {
  /** Timeout of the lookup by idempotency key. Default `AUTO_RUN_SETTINGS.reconcileTimeoutMs`. */
  reconcileTimeoutMs?: number;
  /** How long after `sending_at` an attempt still in `sending` is left alone. Default from the settings. */
  sendingSettleMs?: number;
}

// --- Shared pieces ----------------------------------------------------------------------------

/**
 * The run named by a job payload. The payload carries ids only and no user: the run row is where
 * the user id comes from, and every read after this one is scoped by it.
 */
async function findRunOfJob(db: Db, runId: string): Promise<AutoRunRow | null> {
  const [row] = await db.select().from(autoRuns).where(eq(autoRuns.id, runId)).limit(1);
  return row ?? null;
}

function providerContext(ctx: AppContext, signal?: AbortSignal): ProviderContext {
  return {
    clock: ctx.clock,
    logger: ctx.logger,
    environment: ctx.providerEnvironment,
    ...(signal === undefined ? {} : { signal }),
  };
}

function retryDelayMs(attemptsUsed: number): number {
  const steps = AUTO_RUN_SETTINGS.retryBackoffMs;
  const index = Math.min(Math.max(attemptsUsed, 1), steps.length) - 1;
  return steps[index] ?? 30_000;
}

/** The wait a provider asked for in a `rate_limited` detail (`retry_after_seconds=N`), bounded. */
function advertisedRetryMs(detail: string): number | null {
  const match = /retry_after_seconds=(\d{1,6})/.exec(detail);
  if (match?.[1] === undefined) return null;
  return Math.min(Number(match[1]) * 1000, AUTO_RUN_SETTINGS.maxRetryAfterMs);
}

/**
 * Queues the next try of an application that went back to `queued` (same idempotency key: it is
 * derived from ids). Call it in the transaction that re-queued the application.
 */
async function enqueueRetry(
  ctx: AppContext,
  tx: Db,
  attempt: Pick<ApplicationAttemptRow, 'applicationId' | 'userId' | 'runId'>,
  input: { now: Date; minDelayMs?: number | null },
): Promise<void> {
  if (attempt.runId === null) return;
  const used = await attemptsInRun(tx, attempt.userId, attempt.applicationId, attempt.runId);
  const delay = Math.max(retryDelayMs(used), input.minDelayMs ?? 0);
  await ctx.queue.enqueue(tx, {
    kind: 'application.submit',
    payload: { applicationId: attempt.applicationId, runId: attempt.runId },
    runAt: new Date(input.now.getTime() + delay),
  });
}

async function readObject(ctx: AppContext, key: string, maxBytes: number): Promise<Buffer | null> {
  const object = await ctx.storage.get(key);
  if (object === null) return null;
  if (object.size > maxBytes) {
    object.body.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of object.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.length;
    if (total > maxBytes) {
      object.body.destroy();
      return null;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

// --- Step C: what a failed pre-flight check does ----------------------------------------------

type PreflightStep = 'C2' | 'C3' | 'C4' | 'C5' | 'C6' | 'C7' | 'C8';

interface Block {
  step: PreflightStep;
  /** `needs_review`: the candidate can fix it. `failed_final`: nobody can. `skipped`: already applied. */
  outcome: 'needs_review' | 'failed_final' | 'skipped';
  /** A code: the application's `status_reason`. */
  reason: string;
}

const review = (step: PreflightStep, reason: string): Block => ({ step, outcome: 'needs_review', reason });
const failed = (step: PreflightStep, reason: string): Block => ({ step, outcome: 'failed_final', reason });

const ITEM_AFTER_BLOCK = { needs_review: 'review', failed_final: 'failed', skipped: 'cancelled' } as const;

/**
 * Takes a `queued` application out of the pipeline without sending it. Does nothing when the
 * application is no longer `queued` for this run (somebody else decided). Runs in `tx`.
 */
async function applyBlock(
  tx: Db,
  input: { userId: string; applicationId: string; runId: string; block: Block; now: Date },
): Promise<boolean> {
  const { userId, applicationId, runId, block, now } = input;
  const current = await lockApplication(tx, userId, applicationId);
  if (current === null || current.status !== 'queued' || current.runId !== runId) return false;
  const reason = toCode(block.reason);
  await writeApplicationEvent(tx, {
    userId,
    applicationId,
    runId,
    type: 'preflight_blocked',
    detail: { step: block.step, reason },
    at: now,
  });
  if (block.outcome === 'failed_final') {
    // The state machine has no `queued -> failed_final`: the pipeline took the application up
    // (`submitting`) and ended it for good in the same transaction. No attempt exists, nothing was sent.
    await transitionApplication(tx, {
      applicationId,
      userId,
      to: 'submitting',
      reason: null,
      now,
      runId,
      detail: { preflight: true },
    });
  }
  await transitionApplication(tx, { applicationId, userId, to: block.outcome, reason, now, runId });
  await moveRunItem(tx, {
    runId,
    applicationId,
    from: ['pending', 'in_flight'],
    to: ITEM_AFTER_BLOCK[block.outcome],
    now,
  });
  await settleAutoRun(tx, { runId, userId, now });
  return true;
}

type RunGate = 'proceed' | 'hold' | 'closed';

/**
 * Step C1 on a run row read under `lockRun` in `tx`: only an `active` run inside its expiry sends.
 * A paused run holds the item; a run that is over releases it (`queued -> draft_ready`), and a run
 * past its expiry is expired here, with all its pending items.
 */
async function gateOnRun(
  tx: Db,
  run: AutoRunRow,
  input: { applicationId: string; now: Date },
): Promise<RunGate> {
  const { now } = input;
  const live = run.status === 'active' || run.status === 'paused';
  if (live && now.getTime() >= run.expiresAt.getTime()) {
    await expireAutoRun(tx, run, now);
    return 'closed';
  }
  if (run.status === 'active') return 'proceed';
  if (run.status === 'paused') return 'hold';
  await releaseQueuedItem(tx, {
    runId: run.id,
    userId: run.userId,
    applicationId: input.applicationId,
    reason: run.status === 'expired' ? 'run_expired' : 'run_stopped',
    now,
  });
  await settleAutoRun(tx, { runId: run.id, userId: run.userId, now });
  return 'closed';
}

type CapResult = 'ok' | 'per_run' | 'per_day';

/**
 * Step C9: one unit on the run and one on the user's day, each by a conditional update, so two
 * workers can never pass a cap together. Both or neither.
 */
async function takeCaps(tx: Db, run: AutoRunRow, now: Date): Promise<CapResult> {
  const [counted] = await tx
    .update(autoRuns)
    .set({ sentCount: sql`${autoRuns.sentCount} + 1`, updatedAt: now })
    .where(
      and(
        eq(autoRuns.id, run.id),
        eq(autoRuns.userId, run.userId),
        lt(autoRuns.sentCount, autoRuns.perRunCap),
      ),
    )
    .returning({ sentCount: autoRuns.sentCount });
  if (counted === undefined) return 'per_run';

  const day = dayKey(now);
  await tx.insert(userDailyCounters).values({ userId: run.userId, day, sentCount: 0 }).onConflictDoNothing();
  const [daily] = await tx
    .update(userDailyCounters)
    .set({ sentCount: sql`${userDailyCounters.sentCount} + 1` })
    .where(
      and(
        eq(userDailyCounters.userId, run.userId),
        eq(userDailyCounters.day, day),
        lt(userDailyCounters.sentCount, run.perDayCap),
      ),
    )
    .returning({ sentCount: userDailyCounters.sentCount });
  if (daily === undefined) {
    await tx
      .update(autoRuns)
      .set({ sentCount: sql`greatest(${autoRuns.sentCount} - 1, 0)`, updatedAt: now })
      .where(and(eq(autoRuns.id, run.id), eq(autoRuns.userId, run.userId)));
    return 'per_day';
  }
  return 'ok';
}

// --- application.submit -----------------------------------------------------------------------

interface Destination {
  adapter: ProviderAdapter;
  job: JobRef;
}

/** Steps C2 to C5: everything that needs no provider call. Null = all pass. */
async function checkBeforeFormRead(
  ctx: AppContext,
  run: AutoRunRow,
  loaded: ApplicationForRun,
  now: Date,
): Promise<{ block: Block } | { destination: Destination }> {
  const { application, job, draft, source } = loaded;
  const jobStatus = effectiveJobStatus(job, now);
  const jobBlock =
    jobStatus === 'expired'
      ? review('C4', 'job_expired')
      : jobStatus !== 'active' || !isJobFresh(job, now)
        ? review('C4', 'job_stale')
        : null;
  if (source === null) {
    // No listed posting an integration can send to: the posting went away, or it never had one.
    return { block: jobBlock ?? failed('C5', 'destination_unavailable') };
  }

  // C2: the consent receipt, with the exact scope the candidate agreed to.
  const consent = await loadRunConsent(ctx.db, run.userId, run.consentReceiptId);
  if (consent === null) return { block: review('C2', 'consent_required') };
  if (consent.row.revokedAt !== null) return { block: review('C2', 'consent_revoked') };
  if (consent.row.expiresAt !== null && now.getTime() >= consent.row.expiresAt.getTime()) {
    return { block: review('C2', 'consent_expired') };
  }
  const { scope } = consent;
  const targetCovered = scope.targets.some(
    (target) => target.provider === source.provider && target.tenant === source.tenant,
  );
  if (!scope.applicationIds.includes(application.id) || !targetCovered) {
    return { block: review('C2', 'consent_scope') };
  }

  // C3: the same effective policy the API showed, read now.
  const facts = await loadPolicyFacts(ctx.db, ctx, { provider: source.provider, tenant: source.tenant });
  for (const capability of ['submit', 'readQuestions', 'reconcile'] as const) {
    const decision = evaluatePolicy(ctx, facts, {
      provider: source.provider,
      tenant: source.tenant,
      capability,
    });
    if (!decision.allowed) return { block: review('C3', decision.reason) };
  }

  // C4: the posting is still there, was seen recently and is the one the draft was made for.
  if (jobBlock !== null) return { block: jobBlock };
  if (draft === null) return { block: review('C7', 'draft_missing') };
  if (draft.postingRevision !== job.postingRevision) return { block: review('C4', 'posting_changed') };

  // C5: a bundled adapter with a fixed endpoint for this environment.
  const adapter = ctx.providers.get(source.provider);
  if (
    adapter === null ||
    adapter.submit === undefined ||
    adapter.readQuestions === undefined ||
    source.canonicalJobId !== job.id
  ) {
    return { block: failed('C5', 'destination_unavailable') };
  }
  try {
    if (adapter.hosts(ctx.providerEnvironment).length === 0) {
      return { block: failed('C5', 'destination_not_allowed') };
    }
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return { block: failed('C5', 'destination_not_allowed') };
  }
  return { destination: { adapter, job: jobRefOf(source) } };
}

/** `detail` of a submit the adapter refused because the provider is disabled in this deployment. */
const DEPLOYMENT_REFUSED = 'adapter_refused_feature_disabled';

/**
 * A provider that refused our credentials. `api_key_not_configured` (the adapter has no tenant key in
 * this deployment, so nothing was sent) is a configuration / grant problem for the operator, not the
 * candidate's: it gets its own reason and an error in the log. Any other refusal (a revoked or wrong
 * key) stays `provider_unauthorized`.
 */
function unauthorizedReason(
  ctx: AppContext,
  job: { provider: string; tenant: string },
  detail: string | undefined,
): 'provider_not_configured' | 'provider_unauthorized' {
  if (detail !== undefined && detail.includes('api_key_not_configured')) {
    ctx.logger.error('provider credentials are not configured', {
      provider: job.provider,
      tenant: job.tenant,
    });
    return 'provider_not_configured';
  }
  return 'provider_unauthorized';
}

/** Step C6: the form as the employer serves it now. A provider that cannot answer is tried again later. */
async function readFormNow(
  ctx: AppContext,
  destination: Destination,
  meta: JobMeta,
): Promise<{ block: Block } | { form: FormSchema }> {
  const { adapter, job } = destination;
  if (adapter.readQuestions === undefined) return { block: failed('C5', 'destination_unavailable') };
  let result;
  try {
    result = await adapter.readQuestions(providerContext(ctx, meta.signal), job);
  } catch (error) {
    // An adapter rejects only before any request: it is not configured for this environment.
    if (!(error instanceof AppError)) throw error;
    return { block: failed('C5', 'destination_not_allowed') };
  }
  let transient: string;
  if (result.status === 'error') {
    if (result.code === 'job_closed' || result.code === 'not_found') {
      return { block: failed('C6', 'job_closed') };
    }
    if (result.code === 'unauthorized') {
      return { block: review('C6', unauthorizedReason(ctx, job, result.detail)) };
    }
    transient = result.code;
  } else {
    const parsed = FormSchemaSchema.safeParse(result.form);
    if (
      parsed.success &&
      parsed.data.provider === job.provider &&
      parsed.data.tenant === job.tenant &&
      parsed.data.sourceJobId === job.sourceJobId
    ) {
      return { form: parsed.data };
    }
    transient = 'invalid_response';
  }
  if (meta.attempt >= meta.maxAttempts) return { block: review('C6', 'form_unavailable') };
  ctx.logger.warn('form read before submit failed', { provider: job.provider, code: transient });
  throw new AppError('source_unavailable', undefined, { details: { reason: transient } });
}

/** Step C7 and the request itself, built from the draft the candidate reviewed. */
async function buildRequest(
  ctx: AppContext,
  run: AutoRunRow,
  loaded: ApplicationForRun,
  destination: Destination,
  form: FormSchema,
  timeoutMs: number,
): Promise<{ block: Block } | { request: SubmitRequest }> {
  const { application, draft, cv } = loaded;
  if (draft === null) return { block: review('C7', 'draft_missing') };
  if (draft.formRevision === null) return { block: review('C7', 'form_not_read') };
  if (form.revision !== draft.formRevision) return { block: review('C6', 'form_changed') };
  if (draft.status !== 'ready' || draftRequiredReviewCount(draft) > 0) {
    return { block: review('C7', 'answers_need_review') };
  }
  if (cv === null || run.cvAssetId === null) return { block: review('C7', 'cv_not_selected') };
  if (cv.status !== 'parsed') return { block: review('C7', 'cv_not_ready') };
  // The candidate consented to one CV: a draft that carries another is not what they agreed to.
  if (cv.id !== run.cvAssetId) return { block: review('C7', 'cv_differs_from_consent') };
  const bytes = await readObject(ctx, cv.storageKey, ctx.config.limits.maxCvBytes);
  if (bytes === null || bytes.byteLength === 0) return { block: review('C7', 'cv_missing') };
  if (sha256Hex(bytes) !== cv.sha256.toLowerCase()) return { block: review('C7', 'cv_integrity') };
  const profile = await loadApprovedProfile(ctx.db, application.userId);
  if (profile === null) return { block: review('C7', 'profile_not_approved') };
  try {
    const request = buildSubmitRequest(
      draft,
      profile.data,
      {
        filename: cv.originalFilename === '' ? `cv.${cv.detectedType}` : cv.originalFilename,
        sha256: cv.sha256,
        bytes,
      },
      {
        job: destination.job,
        idempotencyKey: applicationIdempotencyKey(application, destination.job),
        timeoutMs,
      },
    );
    // The employer refuses an application without a phone number: never send one that is bound to fail.
    if (request.candidate.phone === null) return { block: review('C7', 'contact_phone_missing') };
    // The revision the employer serves now (equal to the draft's, checked above) goes with the request.
    return { request: { ...request, formRevision: form.revision } };
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== 'conflict') throw error;
    const reason = error.details?.['reason'];
    return { block: review('C7', typeof reason === 'string' ? reason : 'draft_not_ready') };
  }
}

type Prepared =
  { kind: 'prepared'; attempt: ApplicationAttemptRow } | { kind: 'done' } | { kind: 'later'; retryAt: Date };

/**
 * Step D (with C1, C3, C8 and C9 re-checked on the locked rows): `queued -> submitting`, the attempt
 * `prepared`, the item `in_flight`, all in this one transaction.
 */
async function prepareAttempt(
  ctx: AppContext,
  tx: Db,
  input: {
    run: AutoRunRow;
    application: ApplicationRow;
    draftVersion: number;
    request: SubmitRequest;
  },
): Promise<Prepared> {
  const now = ctx.clock.now();
  const { request } = input;
  const { userId, id: applicationId } = input.application;
  const runId = input.run.id;

  const current = await lockApplication(tx, userId, applicationId);
  if (current === null || current.status !== 'queued' || current.runId !== runId) return { kind: 'done' };
  if (
    current.version !== input.application.version ||
    current.currentDraftId !== input.application.currentDraftId
  ) {
    // The application changed while the form was being read: start over with what is there now.
    return { kind: 'later', retryAt: new Date(now.getTime() + 1_000) };
  }
  const run = await lockRun(tx, userId, runId);
  if (run === null) return { kind: 'done' };
  if ((await gateOnRun(tx, run, { applicationId, now })) !== 'proceed') return { kind: 'done' };

  const block = async (value: Block): Promise<Prepared> => {
    await applyBlock(tx, { userId, applicationId, runId, block: value, now });
    return { kind: 'done' };
  };
  const consent = await loadRunConsent(tx, userId, run.consentReceiptId);
  if (consent === null || consent.row.revokedAt !== null) return block(review('C2', 'consent_revoked'));
  const facts = await loadPolicyFacts(tx, ctx, {
    provider: request.job.provider,
    tenant: request.job.tenant,
  });
  const decision = evaluatePolicy(ctx, facts, { ...request.job, capability: 'submit' });
  if (!decision.allowed) return block(review('C3', decision.reason));

  // C8: one application per user and job, whoever recorded it.
  if (
    (await findReceipt(tx, userId, applicationId)) !== null ||
    current.submittedAt !== null ||
    current.manualReportedAt !== null
  ) {
    return block({ step: 'C8', outcome: 'skipped', reason: 'duplicate_application' });
  }
  if ((await findUnfinishedAttempt(tx, userId, applicationId)) !== null) return { kind: 'done' };

  // C9
  const caps = await takeCaps(tx, run, now);
  if (caps !== 'ok') {
    const nextDay = startOfNextDay(now);
    const detail: EventDetail = { cap: caps, perRunCap: run.perRunCap, perDayCap: run.perDayCap };
    if (caps === 'per_day' && nextDay.getTime() < run.expiresAt.getTime()) {
      // Tomorrow is still inside the consent: the item waits for the new day.
      await writeRunEvent(tx, { userId, runId, type: 'run_cap_reached', detail, at: now });
      return { kind: 'later', retryAt: nextDay };
    }
    await releaseQueuedItem(tx, { runId, userId, applicationId, reason: 'cap_exceeded', now });
    await writeRunEvent(tx, { userId, runId, type: 'run_cap_reached', detail, at: now });
    await settleAutoRun(tx, { runId, userId, now });
    return { kind: 'done' };
  }

  await transitionApplication(tx, {
    applicationId,
    userId,
    to: 'submitting',
    reason: null,
    now,
    runId,
    expectedVersion: current.version,
  });
  const [last] = await tx
    .select({ no: max(applicationAttempts.attemptNo) })
    .from(applicationAttempts)
    .where(and(eq(applicationAttempts.applicationId, applicationId), eq(applicationAttempts.userId, userId)));
  const [attempt] = await tx
    .insert(applicationAttempts)
    .values({
      applicationId,
      userId,
      runId,
      attemptNo: (last?.no ?? 0) + 1,
      idempotencyKey: request.idempotencyKey,
      provider: request.job.provider,
      tenant: request.job.tenant,
      sourceJobId: request.job.sourceJobId,
      draftVersion: input.draftVersion,
      formRevision: request.formRevision,
      status: 'prepared',
      requestHash: hashSubmitRequest(request),
      preparedAt: now,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (attempt === undefined) throw new AppError('internal_error');
  await moveRunItem(tx, { runId, applicationId, from: ['pending'], to: 'in_flight', now });
  await writeApplicationEvent(tx, {
    userId,
    applicationId,
    runId,
    type: 'attempt_prepared',
    detail: { attemptNo: attempt.attemptNo, provider: attempt.provider },
    at: now,
  });
  return { kind: 'prepared', attempt };
}

/** Step F for a rejection that will not get better by itself: `needs_review` or `failed_final`. */
async function recordFinalRejection(
  tx: Db,
  input: {
    attempt: ApplicationAttemptRow;
    code: string;
    to: 'needs_review' | 'failed_final';
    reason: string;
    info: string;
    now: Date;
  },
): Promise<void> {
  const { attempt, now } = input;
  const application = await lockApplication(tx, attempt.userId, attempt.applicationId);
  if (application === null) return;
  const closed = await closeAttempt(tx, {
    attemptId: attempt.id,
    from: ['sending'],
    to: 'rejected',
    errorCode: toCode(input.code),
    now,
  });
  if (closed === null) return;
  // The provider holds no application: the units taken for this attempt go back.
  await refundCaps(tx, {
    userId: attempt.userId,
    runId: attempt.runId,
    day: dayKey(attempt.preparedAt),
    now,
  });
  await writeApplicationEvent(tx, {
    userId: attempt.userId,
    applicationId: attempt.applicationId,
    runId: attempt.runId,
    type: 'attempt_rejected',
    detail: { attemptNo: attempt.attemptNo, code: toCode(input.code), info: input.info.slice(0, 200) },
    at: now,
  });
  if (application.status !== 'submitting') return;
  await finishInFlight(tx, {
    application,
    runId: attempt.runId,
    to: input.to,
    reason: input.reason,
    item: input.to === 'needs_review' ? 'review' : 'failed',
    now,
  });
}

/** Step F: one transaction per outcome; each is applied at most once (conditional attempt update). */
async function recordSubmitResult(
  ctx: AppContext,
  attempt: ApplicationAttemptRow,
  result: SubmitResult,
): Promise<void> {
  const { userId } = attempt;
  await ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    if (result.outcome === 'accepted') {
      await recordAcceptance(tx, {
        attemptId: attempt.id,
        userId,
        receipt: result.receipt,
        reconciled: false,
        now,
      });
      return;
    }
    if (result.outcome === 'ambiguous') {
      // The request may have arrived. Nothing is sent again until the provider has been asked.
      const application = await lockApplication(tx, userId, attempt.applicationId);
      if (application === null) return;
      const unknown = await closeAttempt(tx, {
        attemptId: attempt.id,
        from: ['sending'],
        to: 'unknown',
        errorCode: result.reason,
        now,
      });
      if (unknown === null) return;
      await writeApplicationEvent(tx, {
        userId,
        applicationId: attempt.applicationId,
        runId: attempt.runId,
        type: 'attempt_ambiguous',
        detail: { attemptNo: attempt.attemptNo, reason: result.reason },
        at: now,
      });
      await enqueueReconcile(ctx, tx, attempt, { now, cause: result.reason });
      return;
    }
    if (result.outcome === 'not_sent') {
      const outcome = await recordNotDelivered(tx, {
        attemptId: attempt.id,
        userId,
        from: ['sending'],
        to: 'failed_transport',
        code: 'not_sent',
        event: 'attempt_not_sent',
        detail: { info: toCode(result.detail) },
        now,
      });
      if (outcome === 'requeued') await enqueueRetry(ctx, tx, attempt, { now });
      return;
    }
    if (result.retryable || result.code === 'rate_limited') {
      const outcome = await recordNotDelivered(tx, {
        attemptId: attempt.id,
        userId,
        from: ['sending'],
        to: 'rejected',
        code: result.code === 'other' ? 'provider_unavailable' : result.code,
        event: 'attempt_rejected',
        detail: { info: result.detail.slice(0, 200) },
        now,
      });
      if (outcome === 'requeued') {
        await enqueueRetry(ctx, tx, attempt, { now, minDelayMs: advertisedRetryMs(result.detail) });
      }
      return;
    }
    const final =
      result.code === 'form_changed'
        ? ({ to: 'needs_review', reason: 'form_changed' } as const)
        : result.code === 'validation_failed'
          ? ({ to: 'needs_review', reason: 'validation_failed' } as const)
          : result.code === 'unauthorized'
            ? ({ to: 'needs_review', reason: unauthorizedReason(ctx, attempt, result.detail) } as const)
            : result.code === 'job_closed'
              ? ({ to: 'failed_final', reason: 'job_closed' } as const)
              : result.detail === DEPLOYMENT_REFUSED
                ? ({ to: 'failed_final', reason: 'destination_not_allowed' } as const)
                : ({ to: 'failed_final', reason: 'provider_rejected' } as const);
    await recordFinalRejection(tx, { attempt, code: result.code, ...final, info: result.detail, now });
  });
}

async function submitApplication(
  ctx: AppContext,
  payload: ApplicationSubmitPayload,
  meta: JobMeta,
  options: SubmitHandlerOptions,
): Promise<HandlerResult> {
  const { applicationId, runId } = payload;
  const timeoutMs = options.submitTimeoutMs ?? AUTO_RUN_SETTINGS.submitTimeoutMs;

  // A. Everything by id and user id. The user is the run's owner.
  const run = await findRunOfJob(ctx.db, runId);
  if (run === null) return;
  const { userId } = run;
  if ((await findRunItem(ctx.db, runId, applicationId)) === null) return;
  if ((await findApplication(ctx.db, userId, applicationId)) === null) return;

  // B. An attempt that may have reached the provider is never repeated: ask the provider first.
  const open = await findUnfinishedAttempt(ctx.db, userId, applicationId);
  if (open !== null && open.status !== 'prepared') {
    const now = ctx.clock.now();
    const settled = (open.sendingAt ?? now).getTime() + timeoutMs + 10_000;
    await ctx.db.transaction((tx) =>
      enqueueReconcile(ctx, tx, open, {
        now,
        cause: 'unsettled_attempt',
        ...(open.status === 'sending' && settled > now.getTime() ? { runAt: new Date(settled) } : {}),
      }),
    );
    return;
  }
  if (open !== null) {
    // Prepared for another run: that run's own job (or the sweep) deals with it.
    if (open.runId !== runId) return;
    // A worker stopped between D and E: the attempt was prepared and nothing left the process.
    // It is closed (its cap units returned) and the application gets a fresh attempt, same key.
    const outcome = await ctx.db.transaction((tx) =>
      recordNotDelivered(tx, {
        attemptId: open.id,
        userId,
        from: ['prepared'],
        to: 'failed_transport',
        code: 'interrupted_before_send',
        event: 'attempt_not_sent',
        now: ctx.clock.now(),
      }),
    );
    if (outcome !== 'requeued') return;
  }

  const loaded = await loadApplicationForRun(ctx, ctx.db, { applicationId, userId });
  if (loaded === null) return;
  const { application } = loaded;
  if (application.status !== 'queued' || application.runId !== runId) {
    // Skipped, reported by hand, released or already decided: nothing to send. The run may be done.
    await ctx.db.transaction((tx) => settleAutoRun(tx, { runId, userId, now: ctx.clock.now() }));
    return;
  }
  const block = (value: Block): Promise<boolean> =>
    ctx.db.transaction((tx) =>
      applyBlock(tx, { userId, applicationId, runId, block: value, now: ctx.clock.now() }),
    );

  // C1. Only an active run inside its expiry sends.
  const gate = await ctx.db.transaction(async (tx) => {
    const locked = await lockRun(tx, userId, runId);
    return locked === null ? 'closed' : gateOnRun(tx, locked, { applicationId, now: ctx.clock.now() });
  });
  if (gate !== 'proceed') return;

  // C2 to C5.
  const before = await checkBeforeFormRead(ctx, run, loaded, ctx.clock.now());
  if ('block' in before) {
    await block(before.block);
    return;
  }
  // C6: the provider is asked outside any transaction.
  const read = await readFormNow(ctx, before.destination, meta);
  if ('block' in read) {
    await block(read.block);
    return;
  }
  // C7 and the request.
  const built = await buildRequest(ctx, run, loaded, before.destination, read.form, timeoutMs);
  if ('block' in built) {
    await block(built.block);
    return;
  }
  const { request } = built;
  const adapter = before.destination.adapter;
  if (adapter.submit === undefined || loaded.draft === null) return;
  const draftVersion = loaded.draft.version;
  if (meta.signal.aborted) throw new AppError('service_unavailable');

  // D. Locks, C8, C9, `queued -> submitting`, attempt `prepared`, item `in_flight`. One commit.
  let prepared: Prepared;
  try {
    prepared = await ctx.db.transaction((tx) =>
      prepareAttempt(ctx, tx, { run, application, draftVersion, request }),
    );
  } catch (error) {
    // Another worker holds the open attempt of this application: it is theirs to send.
    if (isUniqueViolation(error, 'application_attempts_one_open_uq')) return;
    throw error;
  }
  if (prepared.kind === 'later') return { retryAt: prepared.retryAt };
  if (prepared.kind === 'done') return;
  await options.checkpoint?.('prepared');
  // Shutting down: the attempt stays `prepared` (nothing sent) and the next run of the job redoes it.
  if (meta.signal.aborted) throw new AppError('service_unavailable');

  // E. `sending` is committed before the request leaves.
  const attemptId = prepared.attempt.id;
  const sending = await ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const [row] = await tx
      .update(applicationAttempts)
      .set({ status: 'sending', sendingAt: now, updatedAt: now })
      .where(and(eq(applicationAttempts.id, attemptId), eq(applicationAttempts.status, 'prepared')))
      .returning();
    if (row === undefined) return null;
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      runId,
      type: 'attempt_sending',
      detail: { attemptNo: row.attemptNo, provider: row.provider },
      at: now,
    });
    return row;
  });
  if (sending === null) return;
  await options.checkpoint?.('sending');

  // The request is not tied to the job's abort signal: once it is on its way it is left to finish
  // (bounded by its own timeout), so a shutdown does not turn a clean answer into an unknown one.
  let result: SubmitResult;
  try {
    result = await adapter.submit(providerContext(ctx), request);
  } catch (error) {
    // An adapter rejects only before any request (not configured here). Anything else is unknown.
    // `feature_disabled` is a deployment error: nothing was sent and sending again cannot help.
    result =
      error instanceof AppError
        ? error.code === 'feature_disabled'
          ? { outcome: 'rejected', code: 'other', retryable: false, detail: DEPLOYMENT_REFUSED }
          : { outcome: 'not_sent', detail: `adapter_refused_${error.code}` }
        : { outcome: 'ambiguous', reason: 'connection_lost', detail: 'adapter_error' };
  }
  await options.checkpoint?.('sent');

  // F.
  await recordSubmitResult(ctx, sending, result);
  ctx.logger.info('application submit finished', {
    applicationId,
    runId,
    attemptNo: sending.attemptNo,
    outcome: result.outcome,
  });
}

/** `application.submit` with non-default tuning (tests). The worker uses `applicationSubmitHandler`. */
export function createApplicationSubmitHandler(options: SubmitHandlerOptions = {}): JobHandler {
  return (ctx, payload, meta) => submitApplication(ctx, payload as ApplicationSubmitPayload, meta, options);
}

/** `application.submit` (40-worker section 5). Safe to run twice for the same job. */
export const applicationSubmitHandler: JobHandler = createApplicationSubmitHandler();

// --- application.reconcile --------------------------------------------------------------------

/**
 * Reconciliation cannot decide: the application is `unknown_outcome`, its item `review`, and
 * nothing is sent or looked up automatically from here on. The candidate reconciles by hand.
 */
async function giveUp(
  ctx: AppContext,
  attempt: ApplicationAttemptRow,
  input: { reason: string; detail?: EventDetail },
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const application = await lockApplication(tx, attempt.userId, attempt.applicationId);
    if (application === null || application.status !== 'submitting') return;
    const current = await findAttempt(tx, attempt.id);
    if (current === null || (current.status !== 'sending' && current.status !== 'unknown')) return;
    if (current.status === 'sending') {
      await closeAttempt(tx, {
        attemptId: attempt.id,
        from: ['sending'],
        to: 'unknown',
        errorCode: toCode(input.reason),
        now,
      });
    }
    await writeApplicationEvent(tx, {
      userId: attempt.userId,
      applicationId: attempt.applicationId,
      runId: attempt.runId,
      type: 'reconcile_unavailable',
      detail: { final: true, reason: toCode(input.reason), ...(input.detail ?? {}) },
      at: now,
    });
    await finishInFlight(tx, {
      application,
      runId: attempt.runId,
      to: 'unknown_outcome',
      reason: input.reason,
      item: 'review',
      now,
    });
  });
}

async function reconcileAttempt(
  ctx: AppContext,
  payload: ApplicationReconcilePayload,
  meta: JobMeta,
  options: ReconcileHandlerOptions,
): Promise<HandlerResult> {
  const attempt = await findAttempt(ctx.db, payload.attemptId);
  // Decided already (or never sent): nothing to ask.
  if (attempt === null || (attempt.status !== 'sending' && attempt.status !== 'unknown')) return;
  const { userId } = attempt;
  const application = await findApplication(ctx.db, userId, attempt.applicationId);
  if (application === null) return;
  if (application.status !== 'submitting' && application.status !== 'unknown_outcome') return;

  const now = ctx.clock.now();
  if (attempt.status === 'sending') {
    // The POST behind it may still be on the wire: asking now could read "not found" too early.
    const settleMs = options.sendingSettleMs ?? AUTO_RUN_SETTINGS.sendingSettleMs;
    const settled = (attempt.sendingAt ?? attempt.preparedAt).getTime() + settleMs;
    if (now.getTime() < settled) return { retryAt: new Date(settled) };
  }

  const job: JobRef = {
    provider: attempt.provider,
    tenant: attempt.tenant,
    sourceJobId: attempt.sourceJobId,
  };
  const facts = await loadPolicyFacts(ctx.db, ctx, { provider: job.provider, tenant: job.tenant });
  const decision = evaluatePolicy(ctx, facts, { ...job, capability: 'reconcile' });
  const adapter = ctx.providers.get(job.provider);
  if (!decision.allowed) {
    await giveUp(ctx, attempt, { reason: 'reconcile_not_permitted', detail: { policy: decision.reason } });
    return;
  }
  if (adapter?.reconcile === undefined) {
    await giveUp(ctx, attempt, { reason: 'reconcile_not_supported' });
    return;
  }

  let result: ReconcileResult;
  try {
    result = await adapter.reconcile(providerContext(ctx, meta.signal), {
      job,
      idempotencyKey: attempt.idempotencyKey,
      timeoutMs: options.reconcileTimeoutMs ?? AUTO_RUN_SETTINGS.reconcileTimeoutMs,
    });
  } catch (error) {
    // An adapter rejects only when it is not configured for this environment: it cannot be asked.
    if (!(error instanceof AppError)) throw error;
    await giveUp(ctx, attempt, { reason: 'reconcile_not_supported', detail: { code: error.code } });
    return;
  }

  if (result.status === 'accepted') {
    const { receipt } = result;
    // The provider accepted once; it is recorded once.
    await ctx.db.transaction((tx) =>
      recordAcceptance(tx, {
        attemptId: attempt.id,
        userId,
        receipt,
        reconciled: true,
        now: ctx.clock.now(),
      }),
    );
    return;
  }
  if (result.status === 'not_found') {
    // The provider guarantees it received nothing: a new attempt with the same key is safe.
    await ctx.db.transaction(async (tx) => {
      const at = ctx.clock.now();
      const outcome = await recordNotDelivered(tx, {
        attemptId: attempt.id,
        userId,
        from: ['sending', 'unknown'],
        to: 'failed_transport',
        code: 'not_received',
        event: 'reconcile_not_found',
        now: at,
      });
      if (outcome === 'requeued') await enqueueRetry(ctx, tx, attempt, { now: at });
    });
    return;
  }

  // unavailable: 30 s, 2 min, 10 min, 30 min, then the candidate decides.
  const info = toCode(result.detail);
  const retryAt = await ctx.db.transaction(async (tx) => {
    const at = ctx.clock.now();
    const locked = await lockApplication(tx, userId, attempt.applicationId);
    if (locked === null || locked.status !== 'submitting') return 'stop' as const;
    const current = await findAttempt(tx, attempt.id);
    if (current === null || (current.status !== 'sending' && current.status !== 'unknown')) {
      return 'stop' as const;
    }
    const wait = AUTO_RUN_SETTINGS.reconcileBackoffMs[current.reconcileAttempts];
    if (wait === undefined) return 'give_up' as const;
    await tx
      .update(applicationAttempts)
      .set({ status: 'unknown', reconcileAttempts: current.reconcileAttempts + 1, updatedAt: at })
      .where(eq(applicationAttempts.id, attempt.id));
    await writeApplicationEvent(tx, {
      userId,
      applicationId: attempt.applicationId,
      runId: attempt.runId,
      type: 'reconcile_unavailable',
      detail: { final: false, try: current.reconcileAttempts + 1, info },
      at,
    });
    return new Date(at.getTime() + wait);
  });
  if (retryAt === 'stop') return;
  if (retryAt === 'give_up') {
    await giveUp(ctx, attempt, { reason: 'reconcile_unavailable', detail: { info } });
    return;
  }
  return { retryAt };
}

/** `application.reconcile` with non-default tuning (tests). */
export function createApplicationReconcileHandler(options: ReconcileHandlerOptions = {}): JobHandler {
  return (ctx, payload, meta) => reconcileAttempt(ctx, payload as ApplicationReconcilePayload, meta, options);
}

/** `application.reconcile` (40-worker section 6). Safe to run twice for the same job. */
export const applicationReconcileHandler: JobHandler = createApplicationReconcileHandler();
