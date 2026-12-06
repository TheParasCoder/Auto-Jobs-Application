import type { ReactNode } from 'react';
import { Icon } from './Icon';

export type StepState = 'done' | 'current' | 'todo';

export interface ProgressStep<Id extends string = string> {
  id: Id;
  /** Two or three words: "Upload CV". */
  label: string;
  /** done: finished. current: the next thing to do. todo: later. */
  state: StepState;
}

export interface ProgressStepsProps<Id extends string = string> {
  steps: readonly ProgressStep<Id>[];
  /** Accessible name of the bar, e.g. "Setup progress". */
  label: string;
  /** The step being shown (aria-current="step"). */
  activeId?: Id;
  /** Makes each step a button that opens it. */
  onSelect?: (id: Id) => void;
}

const STATE_WORDS: Record<StepState, string> = { done: 'done', current: 'to do next', todo: 'not started' };

/** A numbered row of steps with a progress bar: "1 Upload CV  2 Check your details  3 Your job wishes". */
export function ProgressSteps<Id extends string = string>({
  steps,
  label,
  activeId,
  onSelect,
}: ProgressStepsProps<Id>): ReactNode {
  const done = steps.filter((step) => step.state === 'done').length;
  const percent = steps.length === 0 ? 0 : Math.round((done / steps.length) * 100);
  return (
    <div className="jaa-steps">
      <div
        className="jaa-progress"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={steps.length}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${steps.length} steps done`}
      >
        <span className="jaa-progress__fill" style={{ width: `${percent}%` }} />
      </div>
      <ol className="jaa-steps__list">
        {steps.map((step, index) => {
          const active = step.id === activeId;
          const body = (
            <>
              <span className={`jaa-step__dot jaa-step__dot--${step.state}`} aria-hidden="true">
                {step.state === 'done' ? <Icon name="check" size={16} /> : index + 1}
              </span>
              <span className="jaa-step__label">
                {step.label}
                <span className="jaa-visually-hidden"> ({STATE_WORDS[step.state]})</span>
              </span>
            </>
          );
          return (
            <li
              key={step.id}
              className={`jaa-step jaa-step--${step.state}${active ? ' jaa-step--active' : ''}`}
            >
              {onSelect === undefined ? (
                <span className="jaa-step__body" aria-current={active ? 'step' : undefined}>
                  {body}
                </span>
              ) : (
                <button
                  type="button"
                  className="jaa-step__body jaa-step__button"
                  aria-current={active ? 'step' : undefined}
                  onClick={() => onSelect(step.id)}
                >
                  {body}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
