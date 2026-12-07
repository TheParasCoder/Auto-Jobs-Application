// With the Auto apply switch on, a draft that turned out ready and eligible is sent automatically:
// added to the switch's open run, or a new run is started under the stored consent. Everything else
// stays `draft_ready` for the guided one-by-one mode. Nothing here ever sends: the run's
// `application.submit` jobs do, with every pre-flight check of 40-worker section 5.
import { MAX_RUN_APPLICATIONS } from '@jaa/contracts';
import type { AutoRunConsentScope, ConsentTarget } from '@jaa/contracts';
import { applications, autoRunItems, autoRuns, consentReceipts } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { and, eq, inArray, isNull, max, sql } from 'drizzle-orm';

import { transitionApplication, writeApplicationEvent } from '../applications/transition';
import type { AppContext } from '../context';
import { loadApprovedProfileData } from '../discovery/candidate';
import { loadPolicyFacts } from '../policy';
import { loadPreferences } from '../preferences';
import {
  dayKey,
  findOpenRun,
  loadRunConsent,
  loadRunItems,
  lockRun,
  sentOnDay,
  writeRunEvent,
} from '../runs/records';
import type { AutoRunRow } from '../runs/records';
import { assess, clampCaps, rulesOf, targetsOf } from '../runs/service';
import type { Assessment } from '../runs/service';
import { AUTO_RUN_CONSENT, AUTO_RUN_SETTINGS } from '../runs/settings';
import { AUTO_APPLY_SETTINGS } from './settings';
import { loadAutoApplySetting, usableStandingConsent } from './state';
import type { StandingConsent } from './state';

export type DispatchResult =
  | { kind: 'off' }
  | { kind: 'consent_invalid' }
  | { kind: 'not_allowed' }
  | { kind: 'nothing_eligible' }
  | { kind: 'run_busy' }
  | { kind: 'cap_reached' }
  | { kind: 'started'; runId: string; queued: number }
  | { kind: 'added'; runId: string; queued: number };

/** Item states that use up a unit of the run's cap (or will). */
const CAP_STATES = ['pending', 'in_flight', 'done'] as const;

function mergeTargets(a: readonly ConsentTarget[], b: readonly ConsentTarget[]): ConsentTarget[] {
  const seen = new Map<string, ConsentTarget>();
  for (const target of [...a, ...b]) {
    seen.set(`${target.provider}\u0000${target.tenant}\u0000${target.employer}`, target);
  }
  return [...seen.values()];
}

/** Moves the chosen applications into the run: `draft_ready -> queued`, items, events, submit jobs. */
async function queueIntoRun(
  ctx: AppContext,
  tx: Db,
  run: AutoRunRow,
  chosen: readonly Assessment[],
  now: Date,
): Promise<void> {
  const [last] = await tx
    .select({ position: max(autoRunItems.position) })
    .from(autoRunItems)
    .where(eq(autoRunItems.runId, run.id));
  let position = (last?.position ?? -1) + 1;
  for (const item of chosen) {
    const application = item.loaded.application;
    await transitionApplication(tx, {
      applicationId: application.id,
      userId: run.userId,
      to: 'queued',
      reason: null,
      now,
      runId: run.id,
      expectedVersion: application.version,
      detail: { by: 'auto_apply' },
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
  for (const item of chosen) {
    const applicationId = item.loaded.application.id;
    await writeApplicationEvent(tx, {
      userId: run.userId,
      applicationId,
      runId: run.id,
      type: 'run_item_queued',
      detail: { by: 'auto_apply' },
      at: now,
    });
    // A paused run gets its jobs back from `autoRunResume`.
    if (run.status === 'active') {
      await ctx.queue.enqueue(tx, { kind: 'application.submit', payload: { applicationId, runId: run.id } });
    }
  }
}

/** A new run under the standing consent, with its own receipt naming exactly these applications. */
async function startSwitchRun(
  ctx: AppContext,
  tx: Db,
  userId: string,
  standing: StandingConsent,
  eligible: readonly Assessment[],
  now: Date,
): Promise<DispatchResult> {
  const facts = await loadPolicyFacts(tx, ctx);
  const caps = clampCaps(ctx, facts, targetsOf(eligible), standing.scope);
  // What today's cap still allows: a run is not started for applications it could only hand back.
  const leftToday = caps.perDayCap - (await sentOnDay(tx, userId, dayKey(now)));
  if (leftToday <= 0) return { kind: 'cap_reached' };
  const chosen = eligible.slice(0, Math.min(caps.perRunCap, leftToday, MAX_RUN_APPLICATIONS));
  const targets = targetsOf(chosen);
  const standingExpiry = standing.row.expiresAt ?? new Date(standing.scope.expiresAt);
  const expiresAt = new Date(
    Math.min(standingExpiry.getTime(), now.getTime() + AUTO_RUN_SETTINGS.maxExpiryMs),
  );
  const rules = rulesOf(await loadPreferences(tx, userId));
  const scope: AutoRunConsentScope = {
    kind: 'auto_run',
    applicationIds: chosen.map((item) => item.loaded.application.id),
    targets,
    cvAssetId: standing.scope.cvAssetId,
    perRunCap: caps.perRunCap,
    perDayCap: caps.perDayCap,
    expiresAt: expiresAt.toISOString(),
    rules,
    answerPolicy: [...AUTO_RUN_CONSENT.answerPolicy],
    text: AUTO_RUN_CONSENT.text,
    standingConsentId: standing.row.id,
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
      cvAssetId: standing.scope.cvAssetId,
      rulesSnapshot: rules,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (run === undefined) throw new AppError('internal_error');
  await queueIntoRun(ctx, tx, run, chosen, now);
  await writeRunEvent(tx, {
    userId,
    runId: run.id,
    type: 'run_started',
    detail: {
      by: 'auto_apply',
      items: chosen.length,
      perRunCap: caps.perRunCap,
      perDayCap: caps.perDayCap,
    },
    at: now,
  });
  return { kind: 'started', runId: run.id, queued: chosen.length };
}

/**
 * Adds applications to the switch's open run. The run's receipt is never edited: a new receipt with
 * the wider scope (same CV, caps and expiry) replaces it on the run. The run's cap is respected
 * here already (items that will use a unit), and again by the worker before each send.
 */
async function extendSwitchRun(
  ctx: AppContext,
  tx: Db,
  run: AutoRunRow,
  eligible: readonly Assessment[],
  now: Date,
): Promise<DispatchResult> {
  const consent = await loadRunConsent(tx, run.userId, run.consentReceiptId);
  if (consent === null || consent.row.revokedAt !== null) return { kind: 'run_busy' };
  const items = await loadRunItems(tx, run.id);
  const used = items.filter((item) => (CAP_STATES as readonly string[]).includes(item.state)).length;
  // In-flight items already hold a unit of today's counter; pending ones will take one.
  const waiting = items.filter((item) => item.state === 'pending').length;
  const leftToday = run.perDayCap - (await sentOnDay(tx, run.userId, dayKey(now))) - waiting;
  if (leftToday <= 0) return { kind: 'cap_reached' };
  const room = Math.min(run.perRunCap - used, MAX_RUN_APPLICATIONS - items.length, leftToday);
  if (room <= 0) return { kind: 'run_busy' };
  const fresh = eligible.filter((item) => !consent.scope.applicationIds.includes(item.loaded.application.id));
  const chosen = fresh.slice(0, room);
  if (chosen.length === 0) return { kind: 'nothing_eligible' };

  const scope: AutoRunConsentScope = {
    ...consent.scope,
    applicationIds: [...consent.scope.applicationIds, ...chosen.map((item) => item.loaded.application.id)],
    targets: mergeTargets(consent.scope.targets, targetsOf(chosen)),
  };
  const [receipt] = await tx
    .insert(consentReceipts)
    .values({
      userId: run.userId,
      kind: 'auto_run',
      scope,
      textVersion: consent.row.textVersion,
      grantedAt: now,
      expiresAt: consent.row.expiresAt,
      createdAt: now,
    })
    .returning({ id: consentReceipts.id });
  if (receipt === undefined) throw new AppError('internal_error');
  // The replaced receipt is not revoked: a worker that read it a moment ago must not see a refusal
  // for an item the candidate did agree to. It stays as the record of what was agreed until now.
  await tx
    .update(autoRuns)
    .set({ consentReceiptId: receipt.id, updatedAt: now })
    .where(and(eq(autoRuns.id, run.id), eq(autoRuns.userId, run.userId)));
  await queueIntoRun(ctx, tx, { ...run, consentReceiptId: receipt.id }, chosen, now);
  return { kind: 'added', runId: run.id, queued: chosen.length };
}

/**
 * Sends what may be sent among these applications of one user, when the switch is on and its
 * consent is valid. Only `draft_ready` applications outside any run are considered, each assessed
 * exactly like `autoRunStart` does (effective policy of its provider and tenant, draft, CV of the
 * consent, phone number); anything not eligible is left alone. Serialised per user, so two drafts
 * finishing at once cannot start two runs. Never starts without a valid consent.
 */
export async function dispatchAutoApply(
  ctx: AppContext,
  userId: string,
  applicationIds: readonly string[],
): Promise<DispatchResult> {
  const now = ctx.clock.now();
  if (applicationIds.length === 0) return { kind: 'nothing_eligible' };
  const setting = await loadAutoApplySetting(ctx.db, userId);
  if (setting === null || !setting.enabled) return { kind: 'off' };
  const facts = await loadPolicyFacts(ctx.db, ctx);
  if (facts.killSwitch.global || facts.writesKillSwitch || !facts.submissionsEnabled) {
    return { kind: 'not_allowed' };
  }

  const result = await ctx.db.transaction(async (tx): Promise<DispatchResult> => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${AUTO_APPLY_SETTINGS.dispatchLockKey}, hashtext(${userId}))`,
    );
    const current = await loadAutoApplySetting(tx, userId);
    const standing = await usableStandingConsent(tx, userId, current, now);
    if (standing === null) return current?.enabled === true ? { kind: 'consent_invalid' } : { kind: 'off' };

    const rows = await tx
      .select()
      .from(applications)
      .where(
        and(
          eq(applications.userId, userId),
          inArray(applications.id, [...new Set(applicationIds)]),
          eq(applications.status, 'draft_ready'),
          isNull(applications.runId),
        ),
      );
    if (rows.length === 0) return { kind: 'nothing_eligible' };
    const policy = await loadPolicyFacts(tx, ctx);
    const profile = await loadApprovedProfileData(tx, userId);
    const eligible: Assessment[] = [];
    for (const row of rows) {
      const assessment = await assess(ctx, tx, policy, row, standing.scope.cvAssetId, now, profile);
      if (assessment !== null && assessment.eligible && assessment.loaded.source !== null) {
        eligible.push(assessment);
      }
    }
    if (eligible.length === 0) return { kind: 'nothing_eligible' };

    const open = await findOpenRun(tx, userId);
    if (open === null) return startSwitchRun(ctx, tx, userId, standing, eligible, now);
    const run = await lockRun(tx, userId, open.id);
    if (run === null) return { kind: 'run_busy' };
    const consent = await loadRunConsent(tx, userId, run.consentReceiptId);
    const compatible =
      (run.status === 'active' || run.status === 'paused') &&
      now.getTime() < run.expiresAt.getTime() &&
      run.cvAssetId === standing.scope.cvAssetId &&
      consent?.scope.standingConsentId === standing.row.id;
    // A run the candidate started by hand (or under an older consent) is theirs: leave it alone.
    if (!compatible) return { kind: 'run_busy' };
    return extendSwitchRun(ctx, tx, run, eligible, now);
  });
  if (result.kind === 'started' || result.kind === 'added') {
    ctx.logger.info('auto apply queued applications', {
      runId: result.runId,
      queued: result.queued,
      mode: result.kind,
    });
  }
  return result;
}
