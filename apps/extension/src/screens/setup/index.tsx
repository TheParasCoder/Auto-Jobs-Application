// The Profile tab: a three-step setup wizard ("1 Upload CV  2 Check your details  3 Your job
// wishes") with a progress bar. After setup it stays the place to change any of the three.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon, ProgressSteps, ScreenTitle } from '../../components';
import { announce } from '../../state/announce';
import { useShell, type ScreenId } from '../../state/shell';
import { firstOpenStep, setupHint, setupSteps, SETUP_STEP_LABELS, type SetupStepId } from '../home';
import { WishesStep } from '../preferences';
import { CheckStep, FILE_INPUT_ID, focusDetails, UploadStep, useCvProgress } from '../review-cv';
import './setup.css';

/**
 * Home is a place of the shell but not (yet) a screen id; the shell's `navigate` accepts it at run
 * time. Remove the cast once 'home' is part of SCREEN_IDS (requested from the shell owner).
 */
export const HOME_PLACE = 'home' as unknown as ScreenId;

const STEP_INTRO: Readonly<Record<SetupStepId, string>> = {
  upload: 'We read it and fill in your details for you.',
  check: 'This is what we found. Tap Edit to fix anything.',
  wishes: 'Tell us what you are looking for.',
};

const STEP_ICON = { upload: 'upload', check: 'user', wishes: 'star' } as const;

/** Zero props: everything comes from the shell and the API. */
export function SetupScreen(): ReactNode {
  const { me, screen, navigate } = useShell();
  const onboarding = me.onboarding;
  useCvProgress();

  // Steps 1 and 2 are both the shell's "review-cv" place; which of them is open is kept here. Once
  // the CV is in, the details are what is worth seeing first.
  const [cvStep, setCvStep] = useState<'upload' | 'check'>(() =>
    firstOpenStep(onboarding) === 'upload' ? 'upload' : 'check',
  );
  const [manual, setManual] = useState(false);
  // Set by "Save and finish"; Home opens once the server reports setup as complete.
  const finishing = useRef(false);
  const active: SetupStepId = screen === 'preferences' ? 'wishes' : cvStep;
  const steps = setupSteps(onboarding);
  const done = steps.filter((step) => step.state === 'done').length;
  const complete = onboarding.complete;

  const open = (id: SetupStepId): void => {
    if (id === 'wishes') {
      navigate('preferences');
    } else {
      setCvStep(id);
      if (screen !== 'review-cv') navigate('review-cv');
    }
    // The new step starts at the top.
    setTimeout(() => {
      const heading = document.getElementById('jaa-su-step-title');
      heading?.scrollIntoView?.({ block: 'start' });
      heading?.focus();
    }, 0);
  };

  // Step 1 is done once a readable CV is chosen: go on to step 2 by itself.
  const cvReady = onboarding.hasParsedCv && onboarding.activeCvId !== null;
  const wasReady = useRef(cvReady);
  useEffect(() => {
    if (cvReady && !wasReady.current && active === 'upload') {
      setCvStep('check');
      announce('Step 2: check your details.');
    }
    wasReady.current = cvReady;
  }, [cvReady, active]);

  // "Save and finish" on step 3: land on Home once the server says setup is complete.
  useEffect(() => {
    if (finishing.current && complete) {
      finishing.current = false;
      announce('You are all set! Now you can find jobs.');
      navigate(HOME_PLACE);
    }
  }, [complete, navigate]);

  const startManual = (): void => {
    setManual(true);
    setCvStep('check');
    if (screen !== 'review-cv') navigate('review-cv');
    announce('Fill in your details by hand.');
    focusDetails();
  };

  return (
    <div className="jaa-stack jaa-setup">
      <ScreenTitle
        icon="user"
        title={complete ? 'Your profile' : 'Set up your profile'}
        subtitle={
          complete
            ? 'All set. You can change things any time.'
            : `Step ${Math.min(done + 1, 3)} of 3. ${setupHint(onboarding) ?? ''}`
        }
      />
      <ProgressSteps steps={steps} label="Setup progress" activeId={active} onSelect={open} />

      <section className="jaa-setup__step" aria-labelledby="jaa-su-step-title">
        <div className="jaa-setup__head">
          <span className={`jaa-setup__badge jaa-setup__badge--${active}`}>
            <Icon name={STEP_ICON[active]} size={24} />
          </span>
          <div>
            <h3 id="jaa-su-step-title" className="jaa-setup__title" tabIndex={-1}>
              {active === 'upload' ? 'Upload your CV' : SETUP_STEP_LABELS[active]}
            </h3>
            <p className="jaa-setup__intro">{STEP_INTRO[active]}</p>
          </div>
        </div>

        {active === 'upload' ? (
          <UploadStep onManual={startManual} onContinue={() => open('check')} />
        ) : active === 'check' ? (
          <CheckStep
            manual={manual}
            onStartManual={startManual}
            onApproved={() => {
              if (!onboarding.questionnaireComplete) open('wishes');
            }}
            onNext={() => open('wishes')}
            onOpenUpload={() => {
              open('upload');
              setTimeout(() => document.getElementById(FILE_INPUT_ID)?.focus(), 0);
            }}
          />
        ) : (
          <WishesStep
            onFinished={() => {
              finishing.current = true;
            }}
          />
        )}
      </section>
    </div>
  );
}
