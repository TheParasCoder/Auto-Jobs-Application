// Total experience as one friendly question: "About 7 years 9 months – is that right?" Yes / Change.
// The figure is saved together with "Looks good" (profile approval).
import { useId, type ReactNode } from 'react';
import { Button, Field } from '../../components';
import { formatMonths } from '../../lib/format';
import { durationDraft, parseDuration, type DurationDraft } from '../preferences/answers';
import { CardHead } from './card-head';
import './review-cv.css';

export interface TotalChoice {
  /** The candidate opened the years/months boxes. */
  changing: boolean;
  /** The candidate pressed "Yes" on the suggestion. */
  agreed: boolean;
  draft: DurationDraft;
}

export function initialTotalChoice(suggested: number | null, confirmed: number | null): TotalChoice {
  // With nothing to suggest and nothing saved, the boxes are open right away.
  return {
    changing: suggested === null && confirmed === null,
    agreed: false,
    draft: durationDraft(confirmed ?? suggested),
  };
}

/**
 * `confirmedTotalMonths` of the approval: the typed figure when the candidate changed it, the
 * suggestion when nothing is saved yet, null to keep a figure that is already saved (or when there is
 * nothing at all). An error when the typed figure is not valid.
 */
export function totalForApproval(
  choice: TotalChoice,
  suggested: number | null,
  confirmed: number | null,
): { months: number | null } | { error: string } {
  if (choice.changing) {
    if (choice.draft.years.trim() === '' && choice.draft.months.trim() === '') {
      return suggested === null && confirmed === null
        ? { months: null }
        : { error: 'Enter years, months, or both.' };
    }
    const parsed = parseDuration(choice.draft);
    return 'error' in parsed ? parsed : { months: parsed.months };
  }
  if (confirmed !== null) return { months: null };
  return { months: suggested };
}

export interface ExperienceQuestionProps {
  suggested: number | null;
  confirmed: number | null;
  value: TotalChoice;
  onChange: (value: TotalChoice) => void;
  error: string | undefined;
  disabled: boolean;
}

export function ExperienceQuestion({
  suggested,
  confirmed,
  value,
  onChange,
  error,
  disabled,
}: ExperienceQuestionProps): ReactNode {
  const id = useId();
  const headingId = `${id}-title`;
  const shown = confirmed ?? suggested;

  return (
    <section className="jaa-card jaa-rc-card" aria-labelledby={headingId}>
      <CardHead id={headingId} icon="clock" tone="amber" title="Your work experience" />
      {value.changing ? (
        <>
          <p>How long have you worked in total?</p>
          <div className="jaa-rc-duration">
            <Field
              label="Years"
              type="number"
              inputMode="numeric"
              min={0}
              max={80}
              step={1}
              value={value.draft.years}
              onValueChange={(years) => onChange({ ...value, draft: { ...value.draft, years } })}
              disabled={disabled}
            />
            <Field
              label="Months"
              type="number"
              inputMode="numeric"
              min={0}
              max={11}
              step={1}
              value={value.draft.months}
              onValueChange={(months) => onChange({ ...value, draft: { ...value.draft, months } })}
              error={error}
              disabled={disabled}
            />
          </div>
          {shown === null ? null : (
            <div>
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled}
                onClick={() => onChange({ changing: false, agreed: false, draft: durationDraft(shown) })}
              >
                Keep {formatMonths(shown)}
              </Button>
            </div>
          )}
        </>
      ) : confirmed !== null ? (
        <>
          <p className="jaa-rc-total">{formatMonths(confirmed)}</p>
          <div>
            <Button
              size="sm"
              variant="soft"
              disabled={disabled}
              onClick={() => onChange({ ...value, changing: true })}
            >
              Change <span className="jaa-visually-hidden">total experience</span>
            </Button>
          </div>
        </>
      ) : suggested !== null ? (
        <>
          <p className="jaa-rc-total">About {formatMonths(suggested)} – is that right?</p>
          <div className="jaa-row">
            <Button
              size="sm"
              variant={value.agreed ? 'primary' : 'soft'}
              icon={value.agreed ? 'check' : undefined}
              aria-pressed={value.agreed}
              disabled={disabled}
              onClick={() => onChange({ ...value, agreed: true })}
            >
              Yes
            </Button>
            <Button
              size="sm"
              variant="soft"
              disabled={disabled}
              onClick={() => onChange({ ...value, changing: true, agreed: false })}
            >
              Change <span className="jaa-visually-hidden">total experience</span>
            </Button>
          </div>
          <p className="jaa-hint">We added up the dates of your jobs.</p>
        </>
      ) : null}
    </section>
  );
}
