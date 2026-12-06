// The input for one application question, by question type. It answers "for this application only";
// a non-sensitive answer may also be saved for reuse when the candidate asks for it.
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { FormQuestion, QuestionValue, ReusePermission } from '@jaa/contracts';
import { Banner, Button, Checkbox, errorMessage, Field, Select } from '../../components';
import { unitText } from './labels';

export type EditorKind = 'text' | 'textarea' | 'number' | 'boolean' | 'single' | 'multi' | 'date' | 'file';

export function editorKind(question: FormQuestion): EditorKind {
  const hasOptions = (question.options?.length ?? 0) > 0;
  switch (question.type) {
    case 'single_select':
      return hasOptions ? 'single' : 'text';
    case 'multi_select':
      return hasOptions ? 'multi' : 'text';
    case 'text':
    case 'textarea':
    case 'number':
    case 'boolean':
    case 'date':
    case 'file':
      return question.type;
  }
}

export type ParsedAnswer = { ok: true; value: QuestionValue } | { ok: false; message: string };

export interface EditorDraft {
  text: string;
  choice: 'yes' | 'no' | '';
  picked: readonly string[];
}

/** Turns what was typed into the value the API expects, or says what is wrong in plain words. */
export function parseAnswer(question: FormQuestion, draft: EditorDraft): ParsedAnswer {
  const kind = editorKind(question);
  if (kind === 'boolean') {
    return draft.choice === ''
      ? { ok: false, message: 'Choose Yes or No.' }
      : { ok: true, value: draft.choice === 'yes' };
  }
  if (kind === 'multi') {
    return draft.picked.length === 0
      ? { ok: false, message: 'Choose at least one option.' }
      : { ok: true, value: [...draft.picked] };
  }
  if (kind === 'file') return { ok: false, message: 'A file cannot be entered here.' };

  const text = kind === 'textarea' ? draft.text : draft.text.trim();
  if (text.trim() === '') {
    return { ok: false, message: kind === 'single' ? 'Choose one of the options.' : 'Enter an answer.' };
  }
  if (kind === 'single') {
    return question.options?.some((option) => option.value === text) === true
      ? { ok: true, value: text }
      : { ok: false, message: 'Choose one of the options.' };
  }
  if (kind === 'number') {
    const number = Number(text);
    return Number.isFinite(number)
      ? { ok: true, value: number }
      : { ok: false, message: 'Enter a number, using digits only.' };
  }
  if (kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return { ok: false, message: 'Enter a full date.' };
  }
  if (question.maxLength !== undefined && text.length > question.maxLength) {
    return {
      ok: false,
      message: `This answer is ${text.length} characters long. The form allows ${question.maxLength}.`,
    };
  }
  return { ok: true, value: text };
}

function initialDraft(question: FormQuestion, value: QuestionValue | null): EditorDraft {
  const kind = editorKind(question);
  if (value === null) return { text: '', choice: '', picked: [] };
  if (kind === 'boolean') {
    return { text: '', choice: typeof value === 'boolean' ? (value ? 'yes' : 'no') : '', picked: [] };
  }
  if (kind === 'multi') return { text: '', choice: '', picked: Array.isArray(value) ? value : [] };
  return {
    text: Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? '' : String(value),
    choice: '',
    picked: [],
  };
}

/** Fits a suggested text into the editor of this question, where that is unambiguous. */
function draftFromSuggestion(question: FormQuestion, suggestion: string): EditorDraft | null {
  const kind = editorKind(question);
  const lower = suggestion.trim().toLowerCase();
  if (kind === 'boolean') {
    if (lower === 'yes' || lower === 'true') return { text: '', choice: 'yes', picked: [] };
    if (lower === 'no' || lower === 'false') return { text: '', choice: 'no', picked: [] };
    return null;
  }
  if (kind === 'single') {
    const option = question.options?.find(
      (candidate) => candidate.value.toLowerCase() === lower || candidate.label.toLowerCase() === lower,
    );
    return option === undefined ? null : { text: option.value, choice: '', picked: [] };
  }
  if (kind === 'multi' || kind === 'file') return null;
  if (kind === 'number' && !Number.isFinite(Number(suggestion.trim()))) return null;
  return { text: suggestion, choice: '', picked: [] };
}

export interface AnswerEditorProps {
  question: FormQuestion;
  initialValue: QuestionValue | null;
  suggestion: string | null;
  /** Offer "save for reuse". Never true for a sensitive question. */
  allowReuse: boolean;
  disabled: boolean;
  pending: boolean;
  /** The error of the last save (an ApiError carries the server's message). */
  error: unknown;
  onSubmit: (value: QuestionValue, reusePermission: ReusePermission | null) => void;
  onCancel?: (() => void) | undefined;
}

export function AnswerEditor({
  question,
  initialValue,
  suggestion,
  allowReuse,
  disabled,
  pending,
  error,
  onSubmit,
  onCancel,
}: AnswerEditorProps): ReactNode {
  const kind = editorKind(question);
  const groupId = useId();
  const [draft, setDraft] = useState<EditorDraft>(() => initialDraft(question, initialValue));
  const [problem, setProblem] = useState<string | null>(null);
  const [reuse, setReuse] = useState(false);
  const [permission, setPermission] = useState<ReusePermission>('ask_each_time');

  const label = `Your answer: ${question.label}`;
  const unit = unitText(question.unit);
  const suggested = suggestion === null ? null : draftFromSuggestion(question, suggestion);
  const problemId = `${groupId}-problem`;

  const update = (patch: Partial<EditorDraft>): void => {
    setDraft((current) => ({ ...current, ...patch }));
    setProblem(null);
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (disabled || pending) return;
    const parsed = parseAnswer(question, draft);
    if (!parsed.ok) {
      setProblem(parsed.message);
      return;
    }
    setProblem(null);
    onSubmit(parsed.value, allowReuse && reuse ? permission : null);
  };

  if (kind === 'file') {
    return (
      <p className="jaa-hint">
        This asks for a file. Choose the CV under “CV for this application”, then upload it yourself on the
        application page.
      </p>
    );
  }

  let control: ReactNode;
  if (kind === 'boolean') {
    control = (
      <fieldset className="jaa-rq-fieldset" aria-describedby={problem === null ? undefined : problemId}>
        <legend className="jaa-label">
          {label}
          {question.required ? <span className="jaa-required"> (required)</span> : null}
        </legend>
        {(['yes', 'no'] as const).map((option) => (
          <label key={option} className="jaa-rq-radio">
            <input
              type="radio"
              name={`${groupId}-choice`}
              value={option}
              checked={draft.choice === option}
              disabled={disabled}
              onChange={() => update({ choice: option })}
            />
            {option === 'yes' ? 'Yes' : 'No'}
          </label>
        ))}
        {problem === null ? null : (
          <p className="jaa-field-error" id={problemId}>
            <span aria-hidden="true">! </span>
            {problem}
          </p>
        )}
      </fieldset>
    );
  } else if (kind === 'multi') {
    control = (
      <fieldset className="jaa-rq-fieldset" aria-describedby={problem === null ? undefined : problemId}>
        <legend className="jaa-label">
          {label}
          {question.required ? <span className="jaa-required"> (required)</span> : null}
        </legend>
        {(question.options ?? []).map((option) => (
          <Checkbox
            key={option.value}
            label={option.label}
            checked={draft.picked.includes(option.value)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              update({
                picked: checked
                  ? [...draft.picked, option.value]
                  : draft.picked.filter((value) => value !== option.value),
              })
            }
          />
        ))}
        {problem === null ? null : (
          <p className="jaa-field-error" id={problemId}>
            <span aria-hidden="true">! </span>
            {problem}
          </p>
        )}
      </fieldset>
    );
  } else if (kind === 'single') {
    control = (
      <Select
        label={label}
        value={draft.text}
        onValueChange={(text) => update({ text })}
        options={(question.options ?? []).map((option) => ({ value: option.value, label: option.label }))}
        placeholder="Choose…"
        required={question.required}
        disabled={disabled}
        {...(problem === null ? {} : { error: problem })}
      />
    );
  } else {
    control = (
      <Field
        label={label}
        value={draft.text}
        onValueChange={(text) => update({ text })}
        type={kind === 'number' ? 'text' : kind === 'date' ? 'date' : 'text'}
        multiline={kind === 'textarea'}
        rows={5}
        required={question.required}
        disabled={disabled}
        {...(kind === 'number' ? { inputMode: 'decimal' as const } : {})}
        {...(question.maxLength === undefined ? {} : { hint: `At most ${question.maxLength} characters.` })}
        {...(unit === null ? {} : { suffix: unit })}
        {...(problem === null ? {} : { error: problem })}
      />
    );
  }

  return (
    <form className="jaa-stack jaa-stack--tight" noValidate onSubmit={submit}>
      {suggestion === null ? null : (
        <div className="jaa-rq-suggestion">
          <p className="jaa-hint">Suggestion from your saved details (not sent unless you save it):</p>
          <p className="jaa-rq-pre">{suggestion}</p>
          {suggested === null ? null : (
            <Button size="sm" disabled={disabled} onClick={() => update(suggested)}>
              Use this suggestion
              <span className="jaa-visually-hidden"> for {question.label}</span>
            </Button>
          )}
        </div>
      )}
      {control}
      {(kind === 'boolean' || kind === 'multi' || kind === 'single') && unit !== null ? (
        <p className="jaa-hint">Unit asked for: {unit}</p>
      ) : null}
      {allowReuse ? (
        <>
          <Checkbox
            label={
              <>
                Also save this answer for future applications
                <span className="jaa-visually-hidden"> ({question.label})</span>
              </>
            }
            checked={reuse}
            disabled={disabled}
            onCheckedChange={setReuse}
            hint="Without this, the answer is used for this application only."
          />
          {reuse ? (
            <Select
              label={`When may the saved answer be reused? (${question.label})`}
              value={permission}
              onValueChange={(value) => setPermission(value === 'always' ? 'always' : 'ask_each_time')}
              options={[
                { value: 'ask_each_time', label: 'Ask me each time' },
                { value: 'always', label: 'Use it automatically' },
              ]}
              disabled={disabled}
            />
          ) : null}
        </>
      ) : (
        <p className="jaa-hint">
          This answer is used for this application only. Sensitive answers are never saved for reuse.
        </p>
      )}
      {error === undefined ? null : (
        <Banner tone="danger" title="The answer was not saved">
          {errorMessage(error)}
        </Banner>
      )}
      <div className="jaa-row">
        <Button type="submit" variant="primary" size="sm" busy={pending} disabled={disabled}>
          Save answer
          <span className="jaa-visually-hidden"> to {question.label}</span>
        </Button>
        {onCancel === undefined ? null : (
          <Button size="sm" onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
