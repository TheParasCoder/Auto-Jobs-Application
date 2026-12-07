import { useId, type ReactNode } from 'react';
import type { JourneyStep } from '@jaa/contracts';
import { Icon } from './Icon';

/** The eight steps of the journey, in order (mirrors JOURNEY_STEPS; typed so a new step fails the build). */
export const JOURNEY: readonly { id: JourneyStep; label: string }[] = [
  { id: 'signin', label: 'Sign in' },
  { id: 'upload_cv', label: 'Upload CV' },
  { id: 'check_details', label: 'Check details' },
  { id: 'job_wishes', label: 'Job wishes' },
  { id: 'find_jobs', label: 'Find jobs' },
  { id: 'apply', label: 'Apply' },
  { id: 'track', label: 'Track' },
  { id: 'outcome', label: 'Outcome' },
];

export const JOURNEY_LABEL: Readonly<Record<JourneyStep, string>> = Object.fromEntries(
  JOURNEY.map((step) => [step.id, step.label]),
) as Record<JourneyStep, string>;

export interface JourneyProps {
  /** "You are here". */
  current: JourneyStep;
  /** Heading level of "Your journey". Default 2. */
  level?: 2 | 3;
}

/**
 * The whole journey in two rows of four: done steps get a tick, the current one is marked
 * "You are here" (words, not colour alone), later steps are muted.
 */
export function Journey({ current, level = 2 }: JourneyProps): ReactNode {
  const index = Math.max(
    0,
    JOURNEY.findIndex((step) => step.id === current),
  );
  const Heading = level === 2 ? 'h2' : 'h3';
  const titleId = useId();
  return (
    <section className="jaa-journey" aria-labelledby={titleId}>
      <div className="jaa-journey__head">
        <Heading className="jaa-journey__title" id={titleId}>
          Your journey
        </Heading>
        <span className="jaa-journey__count">
          Step {index + 1} of {JOURNEY.length}
        </span>
      </div>
      <ol className="jaa-journey__list">
        {JOURNEY.map((step, position) => {
          const state = position < index ? 'done' : position === index ? 'current' : 'todo';
          return (
            <li
              key={step.id}
              className={`jaa-journey__step jaa-journey__step--${state}`}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="jaa-journey__dot" aria-hidden="true">
                {state === 'done' ? <Icon name="check" size={14} /> : position + 1}
              </span>
              <span className="jaa-journey__label">
                {step.label}
                {state === 'done' ? <span className="jaa-visually-hidden"> (done)</span> : null}
              </span>
              {state === 'current' ? <span className="jaa-journey__here">You are here</span> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
