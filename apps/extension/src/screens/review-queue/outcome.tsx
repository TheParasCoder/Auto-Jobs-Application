// "What happened next?": one tap records the outcome of an application that was sent or applied
// (Heard back, Interview, Offer, Rejected, No reply, Withdrew), with an optional short note. This
// is the candidate's own report; it never changes the application's status.
import { useId, useState, type ReactNode } from 'react';
import type { Application, ApplicationOutcome, ApplicationStatus } from '@jaa/contracts';
import { Banner, Button, errorMessage, Field } from '../../components';
import { announce } from '../../state/announce';
import { useApiMutation } from '../../state/api';
import { refreshApplicationViews } from './cache';
import './outcome.css';

/** Same limit as the server (MAX_OUTCOME_NOTE); a type-only import keeps the enum tables out of the bundle. */
export const MAX_NOTE = 500;

export const OUTCOME_LABEL: Readonly<Record<ApplicationOutcome, string>> = {
  heard_back: 'Heard back',
  interview: 'Interview',
  offer: 'Offer',
  rejected: 'Rejected',
  no_reply: 'No reply',
  withdrew: 'Withdrew',
};

/** In the order the buttons are shown. */
export const OUTCOMES = Object.keys(OUTCOME_LABEL) as ApplicationOutcome[];

/** Statuses in which an outcome can be recorded (OUTCOME_STATUSES on the server). */
export const OUTCOME_STATUSES: readonly ApplicationStatus[] = ['submitted', 'submitted_manual'];

export const canRecordOutcome = (status: ApplicationStatus): boolean => OUTCOME_STATUSES.includes(status);

const COUNT_WORDS: Readonly<Record<ApplicationOutcome, readonly [one: string, many: string]>> = {
  heard_back: ['heard back', 'heard back'],
  interview: ['interview', 'interviews'],
  offer: ['offer', 'offers'],
  rejected: ['rejected', 'rejected'],
  no_reply: ['no reply', 'no reply'],
  withdrew: ['withdrawn', 'withdrawn'],
};

/** "3 interviews", "1 offer", "2 heard back". */
export function outcomeCountText(outcome: ApplicationOutcome, count: number): string {
  const [one, many] = COUNT_WORDS[outcome];
  return `${count} ${count === 1 ? one : many}`;
}

export interface OutcomeButtonsProps {
  applicationId: string;
  /** Job title, for the accessible names ("Interview: IT Technician"). */
  jobTitle: string;
  current: ApplicationOutcome | null;
  note?: string | null;
  /** Offer "Add a note" once an outcome is chosen. */
  allowNote?: boolean;
  online: boolean;
  /** The question above the buttons. */
  question?: string;
  onSaved?: (application: Application) => void;
}

export function OutcomeButtons({
  applicationId,
  jobTitle,
  current,
  note = null,
  allowNote = false,
  online,
  question = 'What happened next?',
  onSaved,
}: OutcomeButtonsProps): ReactNode {
  const questionId = useId();
  const save = useApiMutation('applicationOutcome');
  const [pendingChoice, setPendingChoice] = useState<ApplicationOutcome | 'note' | 'clear' | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [draft, setDraft] = useState(note ?? '');

  const send = (
    outcome: ApplicationOutcome | null,
    choice: typeof pendingChoice,
    withNote?: string,
  ): void => {
    if (save.isPending) return;
    setPendingChoice(choice);
    const body =
      withNote === undefined ? { outcome } : { outcome, note: withNote.trim() === '' ? null : withNote };
    void save.run({ params: { applicationId }, body }).then((result) => {
      setPendingChoice(null);
      if (!result.ok) return;
      refreshApplicationViews(applicationId);
      if (withNote !== undefined) {
        setNoteOpen(false);
        announce(`Note saved for ${jobTitle}.`);
      } else {
        announce(outcome === null ? `Cleared for ${jobTitle}.` : `${jobTitle}: ${OUTCOME_LABEL[outcome]}.`);
      }
      onSaved?.(result.data);
    });
  };

  const tooLong = draft.length > MAX_NOTE;

  return (
    <div className="jaa-outcome">
      <p className="jaa-outcome__question" id={questionId}>
        {question}
      </p>
      <div className="jaa-outcome__choices" role="group" aria-labelledby={questionId}>
        {OUTCOMES.map((outcome) => (
          <button
            key={outcome}
            type="button"
            className={`jaa-chip jaa-outcome__chip jaa-outcome__chip--${outcome}`}
            aria-pressed={current === outcome}
            disabled={!online || save.isPending}
            aria-busy={pendingChoice === outcome ? true : undefined}
            onClick={() => {
              if (current !== outcome) send(outcome, outcome);
            }}
          >
            {current === outcome ? <span aria-hidden="true">✓ </span> : null}
            {OUTCOME_LABEL[outcome]}
            <span className="jaa-visually-hidden">: {jobTitle}</span>
          </button>
        ))}
      </div>
      {current === null || !allowNote ? null : (
        <div className="jaa-stack jaa-stack--tight">
          {note === null || noteOpen ? null : <p className="jaa-outcome__note">“{note}”</p>}
          {noteOpen ? (
            <form
              className="jaa-stack jaa-stack--tight"
              onSubmit={(event) => {
                event.preventDefault();
                if (!tooLong) send(current, 'note', draft);
              }}
            >
              <Field
                label="Your note"
                value={draft}
                onValueChange={setDraft}
                multiline
                rows={2}
                hint={`Only you see it. Up to ${MAX_NOTE} letters.`}
                {...(tooLong ? { error: `Make it shorter: ${draft.length} of ${MAX_NOTE} letters.` } : {})}
                disabled={!online || save.isPending}
              />
              <div className="jaa-row">
                <Button
                  type="submit"
                  size="sm"
                  variant="soft"
                  busy={pendingChoice === 'note'}
                  disabled={!online || tooLong}
                >
                  Save note
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={save.isPending}
                  onClick={() => {
                    setDraft(note ?? '');
                    setNoteOpen(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <div className="jaa-row">
              <Button
                size="sm"
                variant="ghost"
                disabled={!online}
                onClick={() => {
                  setDraft(note ?? '');
                  setNoteOpen(true);
                }}
              >
                {note === null ? 'Add a note' : 'Edit note'}
                <span className="jaa-visually-hidden">: {jobTitle}</span>
              </Button>
              <Button
                size="sm"
                variant="ghost"
                busy={pendingChoice === 'clear'}
                disabled={!online}
                onClick={() => send(null, 'clear')}
              >
                Clear
                <span className="jaa-visually-hidden">: {jobTitle}</span>
              </Button>
            </div>
          )}
        </div>
      )}
      {save.error === undefined ? null : (
        <Banner tone="danger" title="It was not saved">
          {errorMessage(save.error)} Try again in a moment.
        </Banner>
      )}
    </div>
  );
}
