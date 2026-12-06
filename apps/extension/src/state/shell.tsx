// What the app shell offers every screen: who is signed in, where onboarding stands, navigation.
import { createContext, useContext } from 'react';
import type { Me } from '@jaa/contracts';

export const SCREEN_IDS = [
  'review-cv',
  'preferences',
  'find-jobs',
  'review-queue',
  'history',
  'account',
] as const;
export type ScreenId = (typeof SCREEN_IDS)[number];

export function isScreenId(value: unknown): value is ScreenId {
  return typeof value === 'string' && (SCREEN_IDS as readonly string[]).includes(value);
}

export interface Shell {
  /** The answer of the `me` route (user, onboarding state, server environment, feature flags). */
  me: Me;
  /** Reload `me`, e.g. after a step that changes onboarding (profile approved, questionnaire completed). */
  refreshMe: () => void;
  screen: ScreenId;
  navigate: (screen: ScreenId) => void;
  /** false: keep showing loaded data, disable anything that writes. */
  online: boolean;
}

export const ShellContext = createContext<Shell | null>(null);

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (shell === null) throw new Error('useShell must be used inside the signed-in app shell');
  return shell;
}

/**
 * One thing onboarding still needs. The server's `complete` flag is the authority; these name the
 * parts of it the panel can explain. `other`: not complete for a reason this build does not know.
 */
export type OnboardingGap = 'profile' | 'cv-file' | 'active-cv' | 'preferences' | 'other';

/** Everything onboarding still needs, in the order to do it. Empty exactly when onboarding is complete. */
export function onboardingGaps(onboarding: Me['onboarding']): OnboardingGap[] {
  if (onboarding.complete) return [];
  const gaps: OnboardingGap[] = [];
  if (!onboarding.hasApprovedProfile) gaps.push('profile');
  // Uploading a file never selects it: "Use this CV" is a separate, explicit step.
  if (!onboarding.hasParsedCv) gaps.push('cv-file');
  else if (onboarding.activeCvId === null) gaps.push('active-cv');
  if (!onboarding.questionnaireComplete) gaps.push('preferences');
  return gaps.length === 0 ? ['other'] : gaps;
}

const GAP_SCREEN: Readonly<Record<OnboardingGap, ScreenId>> = {
  profile: 'review-cv',
  'cv-file': 'review-cv',
  'active-cv': 'review-cv',
  preferences: 'preferences',
  other: 'review-cv',
};

/**
 * The first onboarding step that still needs the user, or null when onboarding is complete.
 * Never null while the server says onboarding is incomplete, so the panel always has an open screen
 * to send the user to.
 */
export function firstIncompleteStep(onboarding: Me['onboarding']): ScreenId | null {
  const first = onboardingGaps(onboarding)[0];
  return first === undefined ? null : GAP_SCREEN[first];
}
