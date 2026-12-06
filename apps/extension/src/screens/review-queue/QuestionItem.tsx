import { useRef, useState, type ReactNode } from 'react';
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
import { REVIEW_REASON_TEXT, SENSITIVITY_LABEL, unitText } from './labels';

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
  if (answer.source.cvAssetId !== undefined) return 'Source: the CV selected for this application.';
  if (answer.source.answerId !== undefined) return 'Source: your saved answers.';
  if (answer.source.profileField !== undefined) return 'Source: your approved profile.';
  return confirmed
    ? 'Source: you entered this for this application.'
    : 'Source: entered for this application.';
}

export interface QuestionItemProps {
  applicationId: string;
  question: FormQuestion;
  answer: ResolvedAnswer | undefined;
  confirmation: DraftConfirmation | undefined;
  /** False when the application is past the point where answers can change. */
  editable: boolean;
  online: boolean;
}

export function QuestionItem({
  applicationId,
  question,
  answer,
  confirmation,
  editable,
  online,
}: QuestionItemProps): ReactNode {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState(false);
  const save = useApiMutation('applicationAnswer');
  const sensitivity = SENSITIVITY_LABEL[question.sensitivity];
  const sensitive = question.sensitivity !== 'none';
  const unit = unitText(question.unit);
  const isFile = question.type === 'file';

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
        storeApplicationDetail(result.data);
        setEditing(false);
        const ready = result.data.draft?.status === 'ready';
        announce(
          ready
            ? `Answer saved for ${question.label}. Every required answer is now done.`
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
  if (answer === undefined) {
    body = (
      <p className="jaa-hint">No answer has been worked out for this yet. Prepare the application again.</p>
    );
  } else if (answer.status === 'resolved') {
    body = editing ? (
      editor(answer.value, null, true)
    ) : (
      <>
        <p className="jaa-rq-answer">{answer.display}</p>
        {answer.conversion === null ? null : (
          <p className="jaa-hint">Converted: {answer.conversion.description}</p>
        )}
        <p className="jaa-hint">{sourceText(answer, confirmation !== undefined)}</p>
        {answer.evidence.length === 0 ? null : (
          <EvidenceList
            label={`Evidence for ${question.label}`}
            items={answer.evidence.map((item) => ({
              text: item.text,
              source: item.page === null ? 'Your CV' : `Your CV, page ${item.page}`,
            }))}
          />
        )}
        <div className="jaa-row">
          {isFile ? (
            <span className="jaa-hint">Upload this file yourself on the application page.</span>
          ) : (
            <CopyButton value={copyTextFor(question, answer)} subject={`answer to ${question.label}`} />
          )}
          {editable && !isFile ? (
            <Button size="sm" onClick={() => setEditing(true)}>
              Change for this application
              <span className="jaa-visually-hidden">: {question.label}</span>
            </Button>
          ) : null}
        </div>
      </>
    );
  } else if (answer.status === 'omitted') {
    body = editing ? (
      editor(null, null, true)
    ) : (
      <>
        <p className="jaa-hint">Optional. Nothing will be given for this question.</p>
        {editable && !isFile ? (
          <div className="jaa-row">
            <Button size="sm" onClick={() => setEditing(true)}>
              Add an answer
              <span className="jaa-visually-hidden"> to {question.label}</span>
            </Button>
          </div>
        ) : null}
      </>
    );
  } else {
    body = (
      <>
        <p className="jaa-row">
          <Badge tone="warning">Needs your answer</Badge>
        </p>
        <p className="jaa-rq-reason">{REVIEW_REASON_TEXT[answer.reason]}</p>
        {answer.detail === '' ? null : <p className="jaa-hint">{answer.detail}</p>}
        {editable ? (
          editor(null, answer.suggestion, false)
        ) : (
          <>
            {answer.suggestion === null ? null : <p className="jaa-rq-pre">{answer.suggestion}</p>}
            <p className="jaa-hint">This application cannot be changed in its current status.</p>
          </>
        )}
      </>
    );
  }

  return (
    <li className="jaa-rq-question">
      <h4 className="jaa-rq-question__title" tabIndex={-1} ref={headingRef}>
        {question.label}
      </h4>
      <p className="jaa-row">
        <Badge>{question.required ? 'Required' : 'Optional'}</Badge>
        {sensitivity === null ? null : <Badge tone="warning">Sensitive: {sensitivity}</Badge>}
        {unit === null ? null : <span className="jaa-muted">Asked in: {unit}</span>}
      </p>
      {body}
    </li>
  );
}
