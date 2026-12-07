// Auto-apply runs behind the routes: preview (what the consent screen shows), start, read, pause,
// resume, stop and the event feed (30-api section 5). A run never starts implicitly: `startAutoRun`
// needs the acknowledgement of the current consent text and stores a receipt with the exact scope.
import { MAX_BLOCKERS, MAX_PREVIEW_APPLICATIONS } from '@jaa/contracts';
import type {
  AutoRun,
  AutoRunConsentScope,
  AutoRunEligible,
  AutoRunNotEligible,
  AutoRunPreview,
  AutoRunPreviewBody,
  AutoRunRules,
  AutoRunStartBody,
  ConsentTarget,
  EventsQuery,
  JobSummary,
  Preferences,
  ProfileData,
  RunEventPage,
} from '@jaa/contracts';
import {
  applicationEvents,
  applications,
  autoRunItems,
  autoRuns,
  candidateProfiles,
  consentReceipts,
  isUniqueViolation,
} from '@jaa/db';
import type { Db } from '@jaa/db';
import { describeAutoBlocker } from '@jaa/domain';
import type { CapabilityDenyReason } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, asc, desc, eq, gt, inArray } from 'drizzle-orm';

import { applicationNotFound, findCv, toSelectedCv } from '../applications/records';
import type { ApplicationCvRow, ApplicationRow } from '../applications/records';
import {
  evaluateApplicationEligibility,
  loadApplicationParts,
  submitContactOf,
} from '../applications/run-support';
import type { ApplicationForRun } from '../applications/run-support';
import { transitionApplication, writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import { toJobSummary } from '../discovery';
import { loadApprovedProfileData } from '../discovery/candidate';
import { loadJobLinks } from '../discovery/job-records';
import { capabilityDenied, loadPolicyFacts } from '../policy';
import type { PolicyFacts } from '../policy';
import { loadPreferences } from '../preferences';
import { assertOnboardingComplete } from '../questionnaire';
import { expireAutoRun, releaseQueuedItem, settleAutoRun } from './lifecycle';
import {
  buildAutoRun,
  dayKey,
  findOpenRun,
  loadRunConsent,
  loadRunItems,
  lockRun,
  requireRun,
  runNotFound,
  sentOnDay,
  toRunEvent,
  writeRunEvent,
} from './records';
import type { AutoRunRow } from './records';
import { AUTO_RUN_CONSENT, AUTO_RUN_SETTINGS } from './settings';

// --- Eligibility of one application for a run -------------------------------------------------

export interface Assessment {
  loaded: ApplicationForRun;
  job: JobSummary;
  eligible: boolean;
  /** Typed codes (domain `AutoBlocker` plus the run's own). */
  codes: string[];
  /** The same blockers as sentences for the candidate. */
  blockers: string[];
  policyReasons: CapabilityDenyReason[];
}

const RUN_BLOCKER_TEXT = {
  run_cv_missing: 'Choose a CV for the run first.',
  contact_phone_missing:
    'Add a phone number to your profile (or answer the phone question in this draft): employers refuse applications without one.',
  cv_differs_from_run:
    'This draft was prepared with a different CV. Prepare it again with the CV selected for the run.',
} as const;

/**
 * Auto-submit eligibility of one application by the effective policy (10-domain section 9), plus
 * the run's own rule: the draft must carry the CV the candidate consents to send.
 */
export async function assess(
  ctx: AppContext,
  db: Db,
  facts: PolicyFacts,
  application: ApplicationRow,
  runCvAssetId: string | null,
  now: Date,
  profile: ProfileData | null,
): Promise<Assessment | null> {
  const loaded = await loadApplicationParts(ctx, db, application);
  if (loaded === null) return null;
  const result = evaluateApplicationEligibility(ctx, facts, loaded, now);
  const codes: string[] = [...result.blockers];
  const blockers = result.blockers.map((blocker) => describeAutoBlocker(blocker));
  if (loaded.source === null && !codes.includes('submit_not_allowed')) {
    codes.push('submit_not_allowed');
    blockers.push(describeAutoBlocker('submit_not_allowed'));
  }
  if (loaded.draft !== null && loaded.draft.cvAssetId !== null) {
    const extra =
      runCvAssetId === null
        ? 'run_cv_missing'
        : loaded.draft.cvAssetId === runCvAssetId
          ? null
          : 'cv_differs_from_run';
    if (extra !== null) {
      codes.push(extra);
      blockers.push(RUN_BLOCKER_TEXT[extra]);
    }
  }
  // The employer refuses an application without a phone number (the sample employer answers 422):
  // say so before the run is started instead of after the request was sent.
  if (
    loaded.draft !== null &&
    loaded.draft.formRevision !== null &&
    profile !== null &&
    submitContactOf(loaded.draft, profile).phone === null
  ) {
    codes.push('contact_phone_missing');
    blockers.push(RUN_BLOCKER_TEXT.contact_phone_missing);
  }
  const label = (await loadJobLinks(db, application.userId, [loaded.job.id])).get(loaded.job.id);
  return {
    loaded,
    job: toJobSummary(loaded.job, label?.routeLabel ?? null, now),
    eligible: codes.length === 0,
    codes,
    blockers: blockers.slice(0, MAX_BLOCKERS),
    policyReasons: result.policyReasons,
  };
}

/** The user's applications with these ids, in the order given. Any id that is not theirs is `not_found`. */
async function loadOwnedApplications(
  db: Db,
  userId: string,
  ids: readonly string[],
): Promise<ApplicationRow[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.id, [...ids])));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.map((id) => {
    const row = byId.get(id);
    if (row === undefined) throw applicationNotFound();
    return row;
  });
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

export function rulesOf(preferences: Preferences): AutoRunRules {
  return {
    titles: [...preferences.targetTitles],
    locations: preferences.locations.map((location) => ({ ...location })),
    routeFilter: preferences.routeFilter,
    weights: { ...preferences.rankingWeights },
  };
}

export function targetsOf(assessments: readonly Assessment[]): ConsentTarget[] {
  const seen = new Map<string, ConsentTarget>();
  for (const { loaded } of assessments) {
    if (loaded.source === null) continue;
    const { provider, tenant } = loaded.source;
    const key = `${provider}\u0000${tenant}\u0000${loaded.job.company}`;
    if (!seen.has(key)) seen.set(key, { provider, tenant, employer: loaded.job.company });
  }
  return [...seen.values()];
}

/**
 * The caps a run gets: what was asked for, never above the configured ceiling and never above a
 * limit the operator wrote into the `submit` grant of any provider and tenant the run sends to.
 */
export function clampCaps(
  ctx: AppContext,
  facts: PolicyFacts,
  targets: readonly Pick<ConsentTarget, 'provider' | 'tenant'>[],
  requested: { perRunCap: number; perDayCap: number },
): { perRunCap: number; perDayCap: number } {
  let perRunCap = Math.min(requested.perRunCap, ctx.config.limits.autoApplyMaxPerRun);
  let perDayCap = Math.min(requested.perDayCap, ctx.config.limits.autoApplyMaxPerDay);
  for (const grant of facts.grants) {
    if (grant.capability !== 'submit' || grant.revokedAt !== null || grant.environment !== facts.env) {
      continue;
    }
    if (!targets.some((target) => target.provider === grant.provider && target.tenant === grant.tenant)) {
      continue;
    }
    if (grant.scope.maxPerRun !== null) perRunCap = Math.min(perRunCap, grant.scope.maxPerRun);
    if (grant.scope.maxPerDay !== null) perDayCap = Math.min(perDayCap, grant.scope.maxPerDay);
  }
  return { perRunCap: Math.max(1, perRunCap), perDayCap: Math.max(1, perDayCap) };
}

/** The CV a run would send by default: the candidate's active CV while it exists. */
async function activeCv(db: Db, userId: string): Promise<ApplicationCvRow | null> {
  const [row] = await db
    .select({ activeCvAssetId: candidateProfiles.activeCvAssetId })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .limit(1);
  const id = row?.activeCvAssetId ?? null;
  return id === null ? null : findCv(db, userId, id);
}

// --- Preview ----------------------------------------------------------------------------------

/**
 * `autoRunPreview`: exactly what the consent screen shows. Reads only; nothing is queued, no
 * provider is called. Without `applicationIds` it previews every `draft_ready` application.
 */
export async function previewAutoRun(
  ctx: AppContext,
  userId: string,
  body: AutoRunPreviewBody,
): Promise<AutoRunPreview> {
  const now = ctx.clock.now();
  const { db } = ctx;
  const rows =
    body.applicationIds === undefined
      ? await db
          .select()
          .from(applications)
          .where(and(eq(applications.userId, userId), eq(applications.status, 'draft_ready')))
          .orderBy(desc(applications.updatedAt), asc(applications.id))
          .limit(MAX_PREVIEW_APPLICATIONS)
      : await loadOwnedApplications(db, userId, unique(body.applicationIds));

  const facts = await loadPolicyFacts(db, ctx);
  const cv = await activeCv(db, userId);
  const runCv = cv !== null && cv.status === 'parsed' ? cv : null;
  const profile = await loadApprovedProfileData(db, userId);
  const eligible: AutoRunEligible[] = [];
  const notEligible: AutoRunNotEligible[] = [];
  const chosen: Assessment[] = [];
  for (const row of rows) {
    const assessment = await assess(ctx, db, facts, row, runCv?.id ?? null, now, profile);
    if (assessment === null) continue;
    const source = assessment.loaded.source;
    if (assessment.eligible && source !== null) {
      chosen.push(assessment);
      eligible.push({
        applicationId: row.id,
        job: assessment.job,
        provider: source.provider,
        tenant: source.tenant,
        employer: assessment.loaded.job.company,
      });
    } else {
      notEligible.push({ applicationId: row.id, job: assessment.job, blockers: assessment.blockers });
    }
  }

  const targets = targetsOf(chosen);
  const preferences = await loadPreferences(db, userId);
  const caps = clampCaps(ctx, facts, targets, preferences.autoApply);
  const sentToday = await sentOnDay(db, userId, dayKey(now));
  return {
    eligible,
    notEligible,
    providers: unique(
      targets.map((target) => ctx.providers.get(target.provider)?.displayName ?? target.provider),
    ),
    employers: unique(targets.map((target) => target.employer)),
    cv: toSelectedCv(runCv),
    rules: rulesOf(preferences),
    answerPolicy: [...AUTO_RUN_CONSENT.answerPolicy],
    caps: {
      perRun: caps.perRunCap,
      perDay: caps.perDayCap,
      remainingToday: Math.max(0, caps.perDayCap - sentToday),
    },
    defaultExpiresAt: new Date(now.getTime() + AUTO_RUN_SETTINGS.defaultExpiryMs).toISOString(),
    consent: { textVersion: AUTO_RUN_CONSENT.textVersion, text: AUTO_RUN_CONSENT.text },
  };
}

// --- Start ------------------------------------------------------------------------------------

function runAlreadyOpen(run: AutoRunRow): AppError {
  return new AppError('conflict', 'You already have a run in progress. Stop it before starting another.', {
    details: { reason: 'run_already_open', runId: run.id, status: run.status },
  });
}

/** Refusal when nothing in the request can be sent: the policy's own code when the policy is why. */
function nothingEligible(assessments: readonly Assessment[]): AppError {
  const reason = assessments.every((item) => item.policyReasons.length > 0)
    ? assessments[0]?.policyReasons[0]
    : undefined;
  if (reason !== undefined) return capabilityDenied({ capability: 'submit', reason });
  return new AppError('conflict', 'None of these applications can be sent automatically right now.', {
    details: {
      reason: 'no_eligible_applications',
      notEligible: assessments.slice(0, MAX_BLOCKERS).map((item) => ({
        applicationId: item.loaded.application.id,
        blockers: item.codes,
      })),
    },
  });
}

/**
 * `autoRunStart`. Inside one transaction: re-validates every application with the effective
 * policy, clamps the caps, stores the consent receipt with the exact scope (only the applications
 * that are really queued), creates the run, moves each eligible application `draft_ready -> queued`
 * and enqueues one `application.submit` job per item.
 *
 * Repeat-safe: a second call with the same request while that run is still open returns the run
 * (the HTTP layer may run a handler twice); any other request while a run is open is a `conflict`.
 */
export async function startAutoRun(
  ctx: AppContext,
  userId: string,
  body: AutoRunStartBody,
): Promise<AutoRun> {
  const now = ctx.clock.now();
  if (body.consent.textVersion !== AUTO_RUN_CONSENT.textVersion) {
    throw new AppError('consent_required', 'The consent text has changed. Review it before starting.', {
      details: { reason: 'text_version_changed', textVersion: AUTO_RUN_CONSENT.textVersion },
    });
  }
  const requestedExpiry = new Date(body.expiresAt);
  if (!(requestedExpiry.getTime() > now.getTime())) {
    throw new AppError('validation_failed', 'The run must expire in the future.', {
      details: {
        part: 'body',
        issues: [{ path: 'expiresAt', code: 'not_in_future', message: 'Must be in the future.' }],
      },
    });
  }
  const expiresAt = new Date(
    Math.min(requestedExpiry.getTime(), now.getTime() + AUTO_RUN_SETTINGS.maxExpiryMs),
  );
  const ids = unique(body.applicationIds);

  try {
    return await ctx.db.transaction(async (tx) => {
      const open = await findOpenRun(tx, userId);
      if (open !== null) {
        const consent = await loadRunConsent(tx, userId, open.consentReceiptId);
        const same =
          consent !== null &&
          consent.scope.cvAssetId === body.cvAssetId &&
          consent.scope.expiresAt === expiresAt.toISOString() &&
          consent.scope.applicationIds.every((id) => ids.includes(id));
        if (!same) throw runAlreadyOpen(open);
        return buildAutoRun(ctx, tx, open);
      }

      await assertOnboardingComplete(ctx, tx, userId);
      const facts = await loadPolicyFacts(tx, ctx);
      if (facts.killSwitch.global || facts.writesKillSwitch) {
        throw new AppError('kill_switch_engaged', 'Automatic submission is switched off at the moment.', {
          details: { capability: 'submit', reason: 'kill_switch_engaged' },
        });
      }
      if (!facts.submissionsEnabled) {
        throw capabilityDenied({ capability: 'submit', reason: 'submissions_disabled' });
      }
      const cv = await findCv(tx, userId, body.cvAssetId);
      if (cv === null || cv.status !== 'parsed') {
        throw new AppError('cv_not_ready', 'The selected CV is not ready to be sent.');
      }

      const rows = await loadOwnedApplications(tx, userId, ids);
      const profile = await loadApprovedProfileData(tx, userId);
      const assessments: Assessment[] = [];
      for (const row of rows) {
        const assessment = await assess(ctx, tx, facts, row, cv.id, now, profile);
        if (assessment === null) throw applicationNotFound();
        assessments.push(assessment);
      }
      const eligible = assessments.filter((item) => item.eligible && item.loaded.source !== null);
      if (eligible.length === 0) throw nothingEligible(assessments);

      const targets = targetsOf(eligible);
      const caps = clampCaps(ctx, facts, targets, body);
      const preferences = await loadPreferences(tx, userId);
      const rules = rulesOf(preferences);
      const scope: AutoRunConsentScope = {
        kind: 'auto_run',
        applicationIds: eligible.map((item) => item.loaded.application.id),
        targets,
        cvAssetId: cv.id,
        perRunCap: caps.perRunCap,
        perDayCap: caps.perDayCap,
        expiresAt: expiresAt.toISOString(),
        rules,
        answerPolicy: [...AUTO_RUN_CONSENT.answerPolicy],
        text: AUTO_RUN_CONSENT.text,
      };
      const [receipt] = await tx
        .insert(consentReceipts)
        .values({
          userId,
          kind: 'auto_run',
          scope,
          textVersion: AUTO_RUN_CONSENT.textVersion,
          grantedAt: now,
          expiresAt,
          createdAt: now,
        })
        .returning({ id: consentReceipts.id });
      if (receipt === undefined) throw new AppError('internal_error');
      const [run] = await tx
        .insert(autoRuns)
        .values({
          userId,
          consentReceiptId: receipt.id,
          status: 'active',
          perRunCap: caps.perRunCap,
          perDayCap: caps.perDayCap,
          cvAssetId: cv.id,
          rulesSnapshot: rules,
          expiresAt,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (run === undefined) throw new AppError('internal_error');

      let position = 0;
      for (const item of eligible) {
        const application = item.loaded.application;
        await transitionApplication(tx, {
          applicationId: application.id,
          userId,
          to: 'queued',
          reason: null,
          now,
          runId: run.id,
          expectedVersion: application.version,
          set: { runId: run.id, mode: 'auto' },
        });
        await tx.insert(autoRunItems).values({
          runId: run.id,
          applicationId: application.id,
          position,
          state: 'pending',
          createdAt: now,
          updatedAt: now,
        });
        position += 1;
      }
      for (const item of eligible) {
        const applicationId = item.loaded.application.id;
        await writeApplicationEvent(tx, {
          userId,
          applicationId,
          runId: run.id,
          type: 'run_item_queued',
          at: now,
        });
        await ctx.queue.enqueue(tx, {
          kind: 'application.submit',
          payload: { applicationId, runId: run.id },
        });
      }
      await writeRunEvent(tx, {
        userId,
        runId: run.id,
        type: 'run_started',
        detail: {
          items: eligible.length,
          notEligible: assessments.length - eligible.length,
          perRunCap: caps.perRunCap,
          perDayCap: caps.perDayCap,
        },
        at: now,
      });
      return buildAutoRun(ctx, tx, run);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'auto_runs_one_open_per_user_uq')) {
      const open = await findOpenRun(ctx.db, userId);
      if (open !== null) throw runAlreadyOpen(open);
      throw new AppError('conflict', 'You already have a run in progress.', {
        details: { reason: 'run_already_open' },
      });
    }
    throw error;
  }
}

// --- Read -------------------------------------------------------------------------------------

/** `autoRunGet` */
export async function getRun(ctx: AppContext, userId: string, runId: string): Promise<AutoRun> {
  return buildAutoRun(ctx, ctx.db, await requireRun(ctx.db, userId, runId));
}

/** `autoRunCurrent`: the user's open run, or null. */
export async function getCurrentRun(ctx: AppContext, userId: string): Promise<AutoRun | null> {
  const run = await findOpenRun(ctx.db, userId);
  return run === null ? null : buildAutoRun(ctx, ctx.db, run);
}

/** `autoRunEvents`: the run's feed by cursor (run-level events and those of its applications). */
export async function listRunEvents(
  ctx: AppContext,
  userId: string,
  runId: string,
  query: EventsQuery,
): Promise<RunEventPage> {
  await requireRun(ctx.db, userId, runId);
  const rows = await ctx.db
    .select()
    .from(applicationEvents)
    .where(
      and(
        eq(applicationEvents.userId, userId),
        eq(applicationEvents.runId, runId),
        gt(applicationEvents.seq, query.after),
      ),
    )
    .orderBy(asc(applicationEvents.seq))
    .limit(query.limit);
  return { items: rows.map((row) => toRunEvent(row, runId)), nextAfter: rows.at(-1)?.seq ?? query.after };
}

// --- Pause, resume, stop ----------------------------------------------------------------------

function runNotActive(run: Pick<AutoRunRow, 'status'>): AppError {
  if (run.status === 'expired') {
    return new AppError('run_expired', 'This run has expired.', { details: { status: run.status } });
  }
  return new AppError('run_not_active', 'This run is no longer active.', {
    details: { status: run.status },
  });
}

/**
 * `autoRunPause`: an `active` run stops sending; pending items stay `queued` until it is resumed.
 * A request already on the wire is left to finish. Pausing a paused run changes nothing.
 */
export async function pauseRun(ctx: AppContext, userId: string, runId: string): Promise<AutoRun> {
  const now = ctx.clock.now();
  const result = await ctx.db.transaction(async (tx) => {
    const run = await lockRun(tx, userId, runId);
    if (run === null) throw runNotFound();
    if (run.status === 'paused') return { expired: false, run: await buildAutoRun(ctx, tx, run) };
    if (run.status !== 'active') throw runNotActive(run);
    if (now.getTime() >= run.expiresAt.getTime()) {
      await expireAutoRun(tx, run, now);
      return { expired: true, run: null };
    }
    const [paused] = await tx
      .update(autoRuns)
      .set({ status: 'paused', pausedAt: now, updatedAt: now })
      .where(eq(autoRuns.id, run.id))
      .returning();
    if (paused === undefined) throw new AppError('internal_error');
    await writeRunEvent(tx, { userId, runId, type: 'run_paused', at: now });
    return { expired: false, run: await buildAutoRun(ctx, tx, paused) };
  });
  if (result.run === null) throw runNotActive({ status: 'expired' });
  return result.run;
}

/**
 * `autoRunResume`: a `paused` run sends again and its pending items get their jobs back. After
 * the expiry (or once the run is `expired`) this is `consent_expired`: a new run with fresh consent
 * is the only way on, and the pending items have returned to `draft_ready`.
 */
export async function resumeRun(ctx: AppContext, userId: string, runId: string): Promise<AutoRun> {
  const now = ctx.clock.now();
  const resumed = await ctx.db.transaction(async (tx) => {
    const run = await lockRun(tx, userId, runId);
    if (run === null) throw runNotFound();
    if (run.status === 'expired') return null;
    if (run.status !== 'active' && run.status !== 'paused') throw runNotActive(run);
    const consent = await loadRunConsent(tx, userId, run.consentReceiptId);
    const consentExpiry = consent?.row.expiresAt ?? null;
    if (
      now.getTime() >= run.expiresAt.getTime() ||
      (consentExpiry !== null && now.getTime() >= consentExpiry.getTime())
    ) {
      await expireAutoRun(tx, run, now);
      return null;
    }
    if (consent === null || consent.row.revokedAt !== null) {
      throw new AppError('consent_required', 'This run no longer has your consent. Start a new run.');
    }
    if (run.status === 'active') return buildAutoRun(ctx, tx, run);

    const [active] = await tx
      .update(autoRuns)
      .set({ status: 'active', pausedAt: null, updatedAt: now })
      .where(eq(autoRuns.id, run.id))
      .returning();
    if (active === undefined) throw new AppError('internal_error');
    let requeued = 0;
    for (const item of await loadRunItems(tx, run.id)) {
      if (item.state !== 'pending') continue;
      await ctx.queue.enqueue(tx, {
        kind: 'application.submit',
        payload: { applicationId: item.applicationId, runId: run.id },
      });
      requeued += 1;
    }
    await writeRunEvent(tx, { userId, runId, type: 'run_resumed', detail: { requeued }, at: now });
    return buildAutoRun(ctx, tx, active);
  });
  if (resumed === null) {
    throw new AppError('consent_expired', 'This run has expired. Start a new run to continue.', {
      details: { runId },
    });
  }
  return resumed;
}

/**
 * `autoRunStop`: pending items are cancelled (`queued -> draft_ready`), the consent receipt is
 * revoked, and the run is `stopping` until the requests already on the wire have finished (they are
 * never interrupted), then `stopped`. Stopping a run that is already over changes nothing.
 */
export async function stopRun(ctx: AppContext, userId: string, runId: string): Promise<AutoRun> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const run = await lockRun(tx, userId, runId);
    if (run === null) throw runNotFound();
    if (run.status === 'active' || run.status === 'paused') {
      let cancelled = 0;
      let inFlight = 0;
      for (const item of await loadRunItems(tx, run.id)) {
        if (item.state === 'in_flight') inFlight += 1;
        if (item.state !== 'pending') continue;
        await releaseQueuedItem(tx, {
          runId,
          userId,
          applicationId: item.applicationId,
          reason: 'run_stopped',
          now,
        });
        cancelled += 1;
      }
      await tx
        .update(autoRuns)
        .set({ status: 'stopping', pausedAt: null, updatedAt: now })
        .where(eq(autoRuns.id, run.id));
      await tx
        .update(consentReceipts)
        .set({ revokedAt: now })
        .where(and(eq(consentReceipts.id, run.consentReceiptId), eq(consentReceipts.userId, userId)));
      await writeRunEvent(tx, {
        userId,
        runId,
        type: 'run_stopping',
        detail: { cancelled, inFlight },
        at: now,
      });
    }
    if (run.status === 'active' || run.status === 'paused' || run.status === 'stopping') {
      await settleAutoRun(tx, { runId, userId, now });
    }
    const after = await lockRun(tx, userId, runId);
    if (after === null) throw runNotFound();
    return buildAutoRun(ctx, tx, after);
  });
}
