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

/** The first onboarding step that still needs the user, or null when onboarding is complete. */
export function firstIncompleteStep(onboarding: Me['onboarding']): ScreenId | null {
  if (onboarding.complete) return null;
  if (!onboarding.hasApprovedProfile) return 'review-cv';
  if (!onboarding.questionnaireComplete) return 'preferences';
  return null;
}
