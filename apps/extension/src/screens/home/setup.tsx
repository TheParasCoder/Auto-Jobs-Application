// The three setup steps as the candidate sees them, derived from the server's onboarding flags.
// The server's `complete` flag stays the authority (see onboardingGaps in state/shell.tsx).
import type { ReactNode } from 'react';
import type { Me } from '@jaa/contracts';
import { BigButton, Card, ProgressSteps, type ProgressStep } from '../../components';
import { firstIncompleteStep, onboardingGaps, useShell, type OnboardingGap } from '../../state/shell';

export type SetupStepId = 'upload' | 'check' | 'wishes';

export const SETUP_STEP_LABELS: Readonly<Record<SetupStepId, string>> = {
  upload: 'Upload CV',
  check: 'Check your details',
  wishes: 'Your job wishes',
};

/** One short sentence per missing part, in plain words. */
export const SETUP_HINT: Readonly<Record<OnboardingGap, string>> = {
  'cv-file': 'Upload your CV as a PDF or Word file.',
  'active-cv': 'Press "Use this CV" to choose the CV we send.',
  profile: 'Check what we read from your CV, then approve it.',
  preferences: 'Tell us what kind of job you want.',
  other: 'A few details are still missing. Check your profile.',
};

const isDone = (onboarding: Me['onboarding'], id: SetupStepId): boolean => {
  switch (id) {
    case 'upload':
      return onboarding.hasParsedCv && onboarding.activeCvId !== null;
    case 'check':
      return onboarding.hasApprovedProfile;
    case 'wishes':
      return onboarding.questionnaireComplete;
  }
};

/** The three steps with done / current / todo. The first unfinished step is "current". */
export function setupSteps(onboarding: Me['onboarding']): ProgressStep<SetupStepId>[] {
  let currentGiven = false;
  return (['upload', 'check', 'wishes'] as const).map((id) => {
    if (isDone(onboarding, id)) return { id, label: SETUP_STEP_LABELS[id], state: 'done' };
    const state = currentGiven ? 'todo' : 'current';
    currentGiven = true;
    return { id, label: SETUP_STEP_LABELS[id], state };
  });
}

/** The step to open first: the first unfinished one, else the last. */
export function firstOpenStep(onboarding: Me['onboarding']): SetupStepId {
  return setupSteps(onboarding).find((step) => step.state !== 'done')?.id ?? 'wishes';
}

/**
 * The first thing setup still needs, in one sentence and in the order of the steps (upload, check,
 * wishes); null when setup is complete.
 */
export function setupHint(onboarding: Me['onboarding']): string | null {
  const gaps = onboardingGaps(onboarding);
  if (gaps.length === 0) return null;
  const open = setupSteps(onboarding).find((step) => step.state !== 'done')?.id;
  const gap: OnboardingGap =
    open === 'upload'
      ? onboarding.hasParsedCv
        ? 'active-cv'
        : 'cv-file'
      : open === 'check'
        ? 'profile'
        : open === 'wishes'
          ? 'preferences'
          : (gaps[0] ?? 'other');
  return SETUP_HINT[gap];
}

export interface SetupCardProps {
  title: string;
  /** Text under the title; default: what is missing first. */
  text?: string;
}

/** "Finish your setup" with the progress and one big button to the next step. */
export function SetupCard({ title, text }: SetupCardProps): ReactNode {
  const { me, navigate } = useShell();
  const next = firstIncompleteStep(me.onboarding) ?? 'review-cv';
  return (
    <Card tone="primary" icon="sparkle" title={title}>
      <p>{text ?? setupHint(me.onboarding)}</p>
      <ProgressSteps steps={setupSteps(me.onboarding)} label="Setup progress" />
      <BigButton iconEnd="arrow" onClick={() => navigate(next)}>
        Continue setup
      </BigButton>
    </Card>
  );
}
