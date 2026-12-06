// One question of the employer's form: an answer row (value + Copy + Change) or, when the question
// waits for the candidate, a simple input. Answers are copied as the text to paste, never as a code.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  DraftConfirmation,
  FormQuestion,
  QuestionValue,
  ResolvedAnswer,
  ReusePermission,
} from '@jaa/contracts';
import { Badge, Button, CopyButton, EvidenceList } from '../../components';
import { announce } from '../../state/announce';
import { useApiMutation } from '../../state/api';
import { AnswerEditor } from './AnswerEditor';
import { storeApplicationDetail } from './cache';
import { REVIEW_REASON_TEXT, SENSITIVITY_LABEL } from './labels';

type Resolved = Extract<ResolvedAnswer, { status: 'resolved' }>;

/** What "Copy" puts on the clipboard: the text to paste into the employer's form, not an internal code. */
export function copyTextFor(question: FormQuestion, answer: Resolved): string {
  const labelOf = (value: string): string =>
    question.options?.find((option) => option.value === value)?.label ?? value;
  const { value } = answer;
  if (Array.isArray(value)) return value.map(labelOf).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  return labelOf(value);
}

function sourceText(answer: Resolved, confirmed: boolean): string {
  if (answer.source.cvAssetId !== undefined) return 'From your CV';
  if (answer.source.answerId !== undefined) return 'From your saved answers';
  if (answer.source.profileField !== undefined) return 'From your profile';
  return confirmed ? 'You answered this for this job' : 'Answered for this job';
}

export interface QuestionItemProps {
  applicationId: string;
  question: FormQuestion;
  answer: ResolvedAnswer | undefined;
  confirmation: DraftConfirmation | undefined;
  /** False when the application is past the point where answers can change. */
  editable: boolean;
  online: boolean;
  /**
   * Put the keyboard on this question when it appears. Saving an answer moves a question from the
   * waiting list to the answers list, which mounts it anew: focus follows it there.
   */
  focusOnMount?: boolean;
  /** Called after an answer was saved, before the new detail is stored. */
  onSaved?: (questionId: string) => void;
}

export function QuestionItem({
  applicationId,
  question,
  answer,
  confirmation,
  editable,
  online,
  focusOnMount = false,
  onSaved,
}: QuestionItemProps): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusFirst = useRef(focusOnMount);
  useEffect(() => {
    if (focusFirst.current) headingRef.current?.focus();
  }, []);
  const [editing, setEditing] = useState(false);
  const save = useApiMutation('applicationAnswer');
  const sensitivity = SENSITIVITY_LABEL[question.sensitivity];
  const sensitive = question.sensitivity !== 'none';
  const isFile = question.type === 'file';
  const waiting = answer?.status === 'needs_review';

  const submit = (value: QuestionValue, reusePermission: ReusePermission | null): void => {
    void save
      .run({
        params: { applicationId, questionId: question.id },
        // A sensitive answer is never sent with a reuse request, whatever the form state says.
        body:
          reusePermission === null || sensitive ? { value } : { value, saveForReuse: { reusePermission } },
      })
      .then((result) => {
        if (!result.ok) return;
        onSaved?.(question.id);
        storeApplicationDetail(result.data);
        setEditing(false);
        const ready = result.data.draft?.status === 'ready';
        announce(
          ready
            ? `Answer saved for ${question.label}. All questions are answered now.`
            : `Answer saved for ${question.label}.`,
        );
        headingRef.current?.focus();
      });
  };

  const editor = (initialValue: QuestionValue | null, suggestion: string | null, cancellable: boolean) => (
    <AnswerEditor
      question={question}
      initialValue={initialValue}
      suggestion={suggestion}
      allowReuse={!sensitive}
      disabled={!online}
      pending={save.isPending}
      error={save.error}
      onSubmit={submit}
      onCancel={
        cancellable
          ? () => {
              setEditing(false);
              save.reset();
              headingRef.current?.focus();
            }
          : undefined
      }
    />
  );

  let body: ReactNode;
  let actions: ReactNode = null;
  if (answer === undefined) {
    body = <p className="jaa-hint">We have no answer for this yet. Get the application ready again.</p>;
  } else if (answer.status === 'resolved') {
    if (editing) body = editor(answer.value, null, true);
    else {
      body = (
        <>
          <p className="jaa-rq-answer">{answer.display}</p>
          {answer.conversion === null ? null : (
            <p className="jaa-hint">Changed to fit: {answer.conversion.description}</p>
          )}
          <p className="jaa-hint">{sourceText(answer, confirmation !== undefined)}</p>
          {answer.evidence.length === 0 ? null : (
            <details className="jaa-rq-where">
              <summary>
                Where we found it<span className="jaa-visually-hidden">: {question.label}</span>
              </summary>
              <EvidenceList
                label={`Found in your CV: ${question.label}`}
                items={answer.evidence.map((item) => ({
                  text: item.text,
                  source: item.page === null ? 'Your CV' : `Your CV, page ${item.page}`,
                }))}
              />
            </details>
          )}
          {isFile ? <p className="jaa-hint">Upload this file yourself on the job page.</p> : null}
        </>
      );
      actions = isFile ? null : (
        <div className="jaa-rq-q__actions">
          <CopyButton value={copyTextFor(question, answer)} subject={`answer to ${question.label}`} />
          {editable ? (
            <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
              Change<span className="jaa-visually-hidden">: {question.label}</span>
            </Button>
          ) : null}
        </div>
      );
    }
  } else if (answer.status === 'omitted') {
    body = editing ? (
      editor(null, null, true)
    ) : (
      <>
        <p className="jaa-hint">Optional. We leave it empty.</p>
        {editable && !isFile ? (
          <div className="jaa-row">
            <Button size="sm" variant="ghost" icon="sparkle" onClick={() => setEditing(true)}>
              Add an answer <span className="jaa-visually-hidden">to {question.label}</span>
            </Button>
          </div>
        ) : null}
      </>
    );
  } else {
    body = (
      <>
        <p className="jaa-rq-why">{REVIEW_REASON_TEXT[answer.reason]}</p>
        {answer.detail === '' ? null : <p className="jaa-hint">{answer.detail}</p>}
        {editable ? (
          editor(null, answer.suggestion, false)
        ) : (
          <>
            {answer.suggestion === null ? null : <p className="jaa-rq-pre">{answer.suggestion}</p>}
            <p className="jaa-hint">This cannot be changed any more.</p>
          </>
        )}
      </>
    );
  }

  return (
    <li className={`jaa-rq-q${waiting ? ' jaa-rq-q--waiting' : ''}`}>
      <div className="jaa-rq-q__head">
        <h4 className="jaa-rq-q__title" tabIndex={-1} ref={headingRef}>
          {question.label}
        </h4>
        {actions}
      </div>
      {sensitivity !== null || (waiting && !question.required) ? (
        <p className="jaa-row">
          {sensitivity === null ? null : <Badge tone="warning">Personal: {sensitivity}</Badge>}
          {waiting && !question.required ? <Badge>Optional</Badge> : null}
        </p>
      ) : null}
      {body}
    </li>
  );
}
