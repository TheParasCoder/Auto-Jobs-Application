import { AUTH_BROWSER_ROUTES } from '@jaa/contracts';
import type { AuthProviders, Me, Onboarding } from '@jaa/contracts';
import { candidateProfiles, cvAssets, profileRevisions, users } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import type { AppContext } from '../context';
import { devAuthAllowed, googleAuthAllowed } from './constants';

/** The sign-in options this server really offers, so the panel never shows a button that cannot work. */
export async function listAuthProviders(ctx: AppContext): Promise<AuthProviders> {
  const providers: AuthProviders['providers'] = [];
  if (googleAuthAllowed(ctx.config)) {
    providers.push({
      id: 'google',
      displayName: 'Google',
      startPath: AUTH_BROWSER_ROUTES.authGoogleStart.path,
    });
  }
  if (devAuthAllowed(ctx.config)) {
    providers.push({
      id: 'dev',
      displayName: 'Demo account',
      startPath: AUTH_BROWSER_ROUTES.authDevStart.path,
    });
  }
  return { providers };
}

/** CV states in which the upload has been processed and can be the active CV. */
const USABLE_CV_STATUSES = ['parsed', 'needs_manual'] as const;

/**
 * Where the candidate stands in onboarding, computed from the rows themselves (a user who has done
 * nothing yet simply has none). Search, drafts and runs need `complete`.
 */
export async function getOnboarding(db: Db, userId: string): Promise<Onboarding> {
  const [profile] = await db
    .select({
      activeCvAssetId: candidateProfiles.activeCvAssetId,
      questionnaireCompletedAt: candidateProfiles.questionnaireCompletedAt,
    })
    .from(candidateProfiles)
    .where(eq(candidateProfiles.userId, userId))
    .limit(1);

  const usable = await db
    .select({ id: cvAssets.id })
    .from(cvAssets)
    .where(
      and(
        eq(cvAssets.userId, userId),
        inArray(cvAssets.status, USABLE_CV_STATUSES),
        isNull(cvAssets.deletedAt),
      ),
    );
  const [approved] = await db
    .select({ id: profileRevisions.id })
    .from(profileRevisions)
    .where(and(eq(profileRevisions.userId, userId), eq(profileRevisions.status, 'approved')))
    .limit(1);

  const candidateCvId = profile?.activeCvAssetId ?? null;
  // The pointer only counts while it names a processed, undeleted CV of this user.
  const activeCvId =
    candidateCvId !== null && usable.some((asset) => asset.id === candidateCvId) ? candidateCvId : null;
  const hasParsedCv = usable.length > 0;
  const hasApprovedProfile = approved !== undefined;
  const questionnaireComplete = (profile?.questionnaireCompletedAt ?? null) !== null;
  return {
    hasParsedCv,
    activeCvId,
    hasApprovedProfile,
    questionnaireComplete,
    complete: hasParsedCv && activeCvId !== null && hasApprovedProfile && questionnaireComplete,
  };
}

/** `me`: the signed-in user, onboarding progress and the feature switches the panel adapts to. */
export async function getMe(ctx: AppContext, userId: string): Promise<Me> {
  const [user] = await ctx.db
    .select({ id: users.id, email: users.email, displayName: users.displayName, status: users.status })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (user === undefined || user.status !== 'active') throw new AppError('unauthenticated');
  return {
    user: { id: user.id, email: user.email, displayName: user.displayName },
    onboarding: await getOnboarding(ctx.db, userId),
    env: ctx.config.env,
    features: {
      submissionsEnabled: ctx.config.features.submissionsEnabled && !ctx.config.features.writesKillSwitch,
      devAuth: devAuthAllowed(ctx.config),
    },
  };
}
