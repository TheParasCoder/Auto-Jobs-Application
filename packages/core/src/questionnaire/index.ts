// The pre-application questionnaire: its status is always computed from what is stored (approved
// profile, preferences, active answers); completing it only records that the candidate finished it.
import type { ProfileData, QuestionnaireStatus } from '@jaa/contracts';
import { candidateProfiles, profileRevisions } from '@jaa/db';
import type { Db } from '@jaa/db';
import { missingQuestionnaireItems, questionnaireStatus } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, eq, sql } from 'drizzle-orm';

import { loadActiveAnswers } from '../answers';
import { writeAudit } from '../audit';
import { getOnboarding } from '../auth';
import type { AppContext } from '../context';
import { loadPreferences } from '../preferences';

export const QUESTIONNAIRE_AUDIT_TYPES = { completed: 'questionnaire.completed' } as const;

/** Only the approved profile counts: suggestions and the home location come from reviewed data. */
async function loadApprovedProfile(db: Db, userId: string): Promise<ProfileData | null> {
  const [row] = await db
    .select({ data: profileRevisions.data })
    .from(profileRevisions)
    .where(and(eq(profileRevisions.userId, userId), eq(profileRevisions.status, 'approved')))
    .limit(1);
  return row?.data ?? null;
}

/** The questionnaire status of one user, read on the given handle (root or transaction). */
export async function computeQuestionnaireStatus(
  ctx: Pick<AppContext, 'clock'>,
  db: Db,
  userId: string,
): Promise<QuestionnaireStatus> {
  const profile = await loadApprovedProfile(db, userId);
  const preferences = await loadPreferences(db, userId);
  const answers = await loadActiveAnswers(db, userId);
  return questionnaireStatus(profile, preferences, answers, ctx.clock.now());
}

/** `questionnaireGet` */
export async function getQuestionnaire(ctx: AppContext, userId: string): Promise<QuestionnaireStatus> {
  return computeQuestionnaireStatus(ctx, ctx.db, userId);
}

/**
 * `questionnaireComplete`: records the completion time when every required item is satisfied, else
 * `onboarding_incomplete` with the ids of the missing items. Completing again keeps the first time.
 */
export async function completeQuestionnaire(
  ctx: AppContext,
  userId: string,
  meta: { requestId?: string | null } = {},
): Promise<QuestionnaireStatus> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    const status = await computeQuestionnaireStatus(ctx, tx, userId);
    if (!status.complete) {
      throw new AppError('onboarding_incomplete', 'Some questionnaire items still need an answer.', {
        details: { missing: missingQuestionnaireItems(status) },
      });
    }
    await tx
      .insert(candidateProfiles)
      .values({ userId, questionnaireCompletedAt: now, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: candidateProfiles.userId,
        set: {
          questionnaireCompletedAt: sql`coalesce(${candidateProfiles.questionnaireCompletedAt}, ${now.toISOString()}::timestamptz)`,
          updatedAt: now,
        },
      });
    await writeAudit(tx, {
      userId,
      type: QUESTIONNAIRE_AUDIT_TYPES.completed,
      requestId: meta.requestId ?? null,
      at: now,
    });
    return status;
  });
}

/** The onboarding steps that are still open, in the order the panel walks them. */
export type OnboardingStep = 'cv' | 'active_cv' | 'profile' | 'questionnaire';

/**
 * The gate in front of search, drafts and runs: throws `onboarding_incomplete` (with the open steps in
 * `details.missing`) unless the user has a processed CV, an active CV, an approved profile and a
 * completed questionnaire. `db` may be a transaction handle.
 */
export async function assertOnboardingComplete(
  _ctx: Pick<AppContext, 'clock'>,
  db: Db,
  userId: string,
): Promise<void> {
  const onboarding = await getOnboarding(db, userId);
  if (onboarding.complete) return;
  const missing: OnboardingStep[] = [];
  if (!onboarding.hasParsedCv) missing.push('cv');
  if (onboarding.activeCvId === null) missing.push('active_cv');
  if (!onboarding.hasApprovedProfile) missing.push('profile');
  if (!onboarding.questionnaireComplete) missing.push('questionnaire');
  throw new AppError('onboarding_incomplete', 'Finish setting up your profile before doing this.', {
    details: { missing },
  });
}
