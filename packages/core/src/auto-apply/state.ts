// The Auto apply switch: one row per user, the standing consent behind it, and the state the panel
// shows. Turning it on needs the same consent payload as `autoRunStart` (the first time, and again
// once the stored consent stopped being valid); turning it off pauses the open run.
import type {
  AutoApplyConsentScope,
  AutoApplyConsentState,
  AutoApplyRun,
  AutoApplyState,
  AutoApplySwitchBody,
} from '@jaa/contracts';
import { autoApplySettings, consentReceipts } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { and, eq, isNull, ne } from 'drizzle-orm';

import { findCv } from '../applications/records';
import type { AppContext } from '../context';
import { loadPolicyFacts } from '../policy';
import { loadPreferences } from '../preferences';
import { assertOnboardingComplete } from '../questionnaire';
import { findOpenRun, loadRunConsent } from '../runs/records';
import type { AutoRunRow, ConsentReceiptRow } from '../runs/records';
import { pauseRun, resumeRun, rulesOf } from '../runs/service';
import { AUTO_RUN_CONSENT, AUTO_RUN_SETTINGS } from '../runs/settings';

export type AutoApplySettingRow = typeof autoApplySettings.$inferSelect;

export async function loadAutoApplySetting(db: Db, userId: string): Promise<AutoApplySettingRow | null> {
  const [row] = await db
    .select()
    .from(autoApplySettings)
    .where(eq(autoApplySettings.userId, userId))
    .limit(1);
  return row ?? null;
}

export interface StandingConsent {
  row: ConsentReceiptRow;
  scope: AutoApplyConsentScope;
}

/** The candidate's standing `auto_apply` receipt with this id, or null. */
export async function loadStandingConsent(
  db: Db,
  userId: string,
  consentReceiptId: string | null,
): Promise<StandingConsent | null> {
  if (consentReceiptId === null) return null;
  const [row] = await db
    .select()
    .from(consentReceipts)
    .where(and(eq(consentReceipts.id, consentReceiptId), eq(consentReceipts.userId, userId)))
    .limit(1);
  if (row === undefined || row.kind !== 'auto_apply' || row.scope.kind !== 'auto_apply') return null;
  return { row, scope: row.scope };
}

/** Why a standing consent no longer covers anything (null = it does). */
export type ConsentProblem =
  'consent_missing' | 'consent_revoked' | 'consent_expired' | 'consent_text_changed' | 'cv_not_ready';

export async function standingConsentProblem(
  db: Db,
  userId: string,
  consent: StandingConsent | null,
  now: Date,
): Promise<ConsentProblem | null> {
  if (consent === null) return 'consent_missing';
  if (consent.row.revokedAt !== null) return 'consent_revoked';
  const expiresAt = consent.row.expiresAt ?? new Date(consent.scope.expiresAt);
  if (now.getTime() >= expiresAt.getTime()) return 'consent_expired';
  if (consent.row.textVersion !== AUTO_RUN_CONSENT.textVersion) return 'consent_text_changed';
  const cv = await findCv(db, userId, consent.scope.cvAssetId);
  if (cv === null || cv.status !== 'parsed') return 'cv_not_ready';
  return null;
}

/** The standing consent and whether it is usable right now: what the switch may act on. */
export async function usableStandingConsent(
  db: Db,
  userId: string,
  setting: AutoApplySettingRow | null,
  now: Date,
): Promise<StandingConsent | null> {
  if (setting === null || !setting.enabled) return null;
  const consent = await loadStandingConsent(db, userId, setting.consentReceiptId);
  return (await standingConsentProblem(db, userId, consent, now)) === null ? consent : null;
}

/** True when the open run was started (or last extended) under this standing consent. */
export async function runBelongsToSwitch(
  db: Db,
  run: AutoRunRow,
  standingConsentId: string | null,
): Promise<boolean> {
  const consent = await loadRunConsent(db, run.userId, run.consentReceiptId);
  const origin = consent?.scope.standingConsentId;
  return origin !== undefined && (standingConsentId === null || origin === standingConsentId);
}

async function toRunSummary(db: Db, run: AutoRunRow | null): Promise<AutoApplyRun | null> {
  if (run === null) return null;
  return {
    id: run.id,
    status: run.status,
    sentCount: run.sentCount,
    perRunCap: run.perRunCap,
    expiresAt: run.expiresAt.toISOString(),
    startedBySwitch: await runBelongsToSwitch(db, run, null),
  };
}

/** `autoApplyGet`: the switch, its consent and the open run. */
export async function getAutoApplyState(ctx: AppContext, userId: string): Promise<AutoApplyState> {
  const now = ctx.clock.now();
  const setting = await loadAutoApplySetting(ctx.db, userId);
  const consent = await loadStandingConsent(ctx.db, userId, setting?.consentReceiptId ?? null);
  const problem = await standingConsentProblem(ctx.db, userId, consent, now);
  const facts = await loadPolicyFacts(ctx.db, ctx);
  const consentState: AutoApplyConsentState | null =
    consent === null
      ? null
      : {
          valid: problem === null,
          reason: problem,
          expiresAt: (consent.row.expiresAt ?? new Date(consent.scope.expiresAt)).toISOString(),
          cvAssetId: consent.scope.cvAssetId,
          perRunCap: consent.scope.perRunCap,
          perDayCap: consent.scope.perDayCap,
        };
  return {
    enabled: setting?.enabled ?? false,
    enabledAt: setting?.enabledAt?.toISOString() ?? null,
    consentReceiptId: setting?.consentReceiptId ?? null,
    consent: consentState,
    run: await toRunSummary(ctx.db, await findOpenRun(ctx.db, userId)),
    submissionsEnabled: facts.submissionsEnabled && !facts.killSwitch.global && !facts.writesKillSwitch,
  };
}

function consentRequired(reason: ConsentProblem): AppError {
  return new AppError(
    'consent_required',
    reason === 'consent_missing'
      ? 'Review and accept the Auto apply consent to turn it on.'
      : 'Your Auto apply consent is no longer valid. Review it again to turn Auto apply on.',
    { details: { reason } },
  );
}

/** Stores a new standing consent for the switch from the same payload a run start takes. */
async function grantStandingConsent(
  ctx: AppContext,
  tx: Db,
  userId: string,
  consent: NonNullable<AutoApplySwitchBody['consent']>,
  now: Date,
): Promise<string> {
  if (consent.consent.textVersion !== AUTO_RUN_CONSENT.textVersion) {
    throw new AppError(
      'consent_required',
      'The consent text has changed. Review it before turning Auto apply on.',
      {
        details: { reason: 'text_version_changed', textVersion: AUTO_RUN_CONSENT.textVersion },
      },
    );
  }
  const requested = new Date(consent.expiresAt);
  if (!(requested.getTime() > now.getTime())) {
    throw new AppError('validation_failed', 'The consent must expire in the future.', {
      details: {
        part: 'body',
        issues: [{ path: 'consent.expiresAt', code: 'not_in_future', message: 'Must be in the future.' }],
      },
    });
  }
  const expiresAt = new Date(Math.min(requested.getTime(), now.getTime() + AUTO_RUN_SETTINGS.maxExpiryMs));
  await assertOnboardingComplete(ctx, tx, userId);
  const cv = await findCv(tx, userId, consent.cvAssetId);
  if (cv === null || cv.status !== 'parsed') {
    throw new AppError('cv_not_ready', 'The selected CV is not ready to be sent.');
  }
  const preferences = await loadPreferences(tx, userId);
  const scope: AutoApplyConsentScope = {
    kind: 'auto_apply',
    cvAssetId: cv.id,
    // The configured ceilings apply now; the limits of each provider's grant apply when a run starts.
    perRunCap: Math.max(1, Math.min(consent.perRunCap, ctx.config.limits.autoApplyMaxPerRun)),
    perDayCap: Math.max(1, Math.min(consent.perDayCap, ctx.config.limits.autoApplyMaxPerDay)),
    expiresAt: expiresAt.toISOString(),
    rules: rulesOf(preferences),
    answerPolicy: [...AUTO_RUN_CONSENT.answerPolicy],
    text: AUTO_RUN_CONSENT.text,
  };
  const [receipt] = await tx
    .insert(consentReceipts)
    .values({
      userId,
      kind: 'auto_apply',
      scope,
      textVersion: AUTO_RUN_CONSENT.textVersion,
      grantedAt: now,
      expiresAt,
      createdAt: now,
    })
    .returning({ id: consentReceipts.id });
  if (receipt === undefined) throw new AppError('internal_error');
  // Only one standing consent is live: the one it replaces is withdrawn. Runs started under the old
  // one keep their own receipts and run to their end (or until they are stopped).
  await tx
    .update(consentReceipts)
    .set({ revokedAt: now })
    .where(
      and(
        eq(consentReceipts.userId, userId),
        eq(consentReceipts.kind, 'auto_apply'),
        ne(consentReceipts.id, receipt.id),
        isNull(consentReceipts.revokedAt),
      ),
    );
  return receipt.id;
}

/**
 * `autoApplySwitch`.
 * - On with `consent`: a new standing consent (validated like `autoRunStart`: current text version,
 *   future expiry shortened to 7 days, own parsed CV, completed onboarding) replaces the old one.
 * - On without `consent`: allowed only while the stored consent is still valid (`consent_required`
 *   otherwise, `details.reason` says why). A run of the switch that was paused is resumed.
 * - Off: the open run is paused (nothing is sent); the consent is kept for turning it on again.
 * Asking for the state the switch is already in changes nothing.
 */
export async function switchAutoApply(
  ctx: AppContext,
  userId: string,
  body: AutoApplySwitchBody,
): Promise<AutoApplyState> {
  const now = ctx.clock.now();
  if (!body.enabled) {
    await ctx.db
      .insert(autoApplySettings)
      .values({ userId, enabled: false, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({ target: autoApplySettings.userId, set: { enabled: false, updatedAt: now } });
    const open = await findOpenRun(ctx.db, userId);
    if (open !== null && open.status === 'active') {
      try {
        await pauseRun(ctx, userId, open.id);
      } catch (error) {
        // A run that expired or finished meanwhile has nothing left to pause.
        if (
          !(error instanceof AppError) ||
          (error.code !== 'run_expired' && error.code !== 'run_not_active')
        ) {
          throw error;
        }
      }
    }
    ctx.logger.info('auto apply switched off', { userId });
    return getAutoApplyState(ctx, userId);
  }

  const consentId = await ctx.db.transaction(async (tx) => {
    const setting = await loadAutoApplySetting(tx, userId);
    let receiptId = setting?.consentReceiptId ?? null;
    if (body.consent !== undefined) {
      receiptId = await grantStandingConsent(ctx, tx, userId, body.consent, now);
    } else {
      const problem = await standingConsentProblem(
        tx,
        userId,
        await loadStandingConsent(tx, userId, receiptId),
        now,
      );
      if (problem !== null) throw consentRequired(problem);
    }
    const enabledAt = setting?.enabled === true && setting.enabledAt !== null ? setting.enabledAt : now;
    await tx
      .insert(autoApplySettings)
      .values({
        userId,
        enabled: true,
        consentReceiptId: receiptId,
        enabledAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: autoApplySettings.userId,
        set: { enabled: true, consentReceiptId: receiptId, enabledAt, updatedAt: now },
      });
    return receiptId;
  });

  // A run the switch had paused goes on (its own consent and expiry still apply).
  const open = await findOpenRun(ctx.db, userId);
  if (open !== null && open.status === 'paused' && (await runBelongsToSwitch(ctx.db, open, consentId))) {
    try {
      await resumeRun(ctx, userId, open.id);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'consent_expired') throw error;
    }
  }
  ctx.logger.info('auto apply switched on', { userId, renewed: body.consent !== undefined });
  return getAutoApplyState(ctx, userId);
}
