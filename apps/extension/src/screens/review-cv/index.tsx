// Steps 1 and 2 of setup (upload the CV, check the details). The setup wizard in src/screens/setup
// arranges them; `ReviewCvScreen` shows the right one on its own, for places that mount it directly.
import { useState, type ReactNode } from 'react';
import { useShell } from '../../state/shell';
import { CheckStep, PROFILE_HEADING_ID } from './check-step';
import { useCvProgress } from './progress';
import { FILE_INPUT_ID, UploadStep } from './upload';
import './review-cv.css';

export { CheckStep, PROFILE_HEADING_ID, type CheckStepProps } from './check-step';
export { autoPickCandidate, latestResume, useCvProgress, useResumeList } from './progress';
export { FILE_INPUT_ID, UploadStep, type UploadStepProps } from './upload';

/** Moves the focus to the top of the details once they are on screen. */
export function focusDetails(): void {
  setTimeout(() => document.getElementById(PROFILE_HEADING_ID)?.focus(), 0);
}

/**
 * Upload, then check: step 1 while no readable CV is chosen, step 2 after that (or on the
 * hand-filled path). Zero props; the setup wizard uses the two steps directly.
 */
export function ReviewCvScreen(): ReactNode {
  const { me, navigate } = useShell();
  useCvProgress();
  const [manual, setManual] = useState(false);
  const [step, setStep] = useState<'upload' | 'check'>(() =>
    me.onboarding.hasParsedCv && me.onboarding.activeCvId !== null ? 'check' : 'upload',
  );
  const startManual = (): void => {
    setManual(true);
    setStep('check');
    focusDetails();
  };
  return step === 'upload' ? (
    <UploadStep onManual={startManual} onContinue={() => setStep('check')} />
  ) : (
    <CheckStep
      manual={manual}
      onStartManual={startManual}
      onApproved={() => {
        if (!me.onboarding.questionnaireComplete) navigate('preferences');
      }}
      onNext={() => navigate('preferences')}
      onOpenUpload={() => {
        setStep('upload');
        setTimeout(() => document.getElementById(FILE_INPUT_ID)?.focus(), 0);
      }}
    />
  );
}
