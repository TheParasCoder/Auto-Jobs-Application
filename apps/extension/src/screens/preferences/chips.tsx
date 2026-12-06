import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../../components';
import { announce } from '../../state/announce';
import './preferences.css';

export interface ChipsInputProps {
  label: string;
  values: readonly string[];
  onChange: (values: string[]) => void;
  hint?: ReactNode;
  placeholder?: string;
  /** Longest entry accepted. */
  maxLength?: number;
  maxItems?: number;
  disabled?: boolean;
}

/**
 * A list of short text entries ("chips"). Keyboard: type and press Enter to add; every chip has its
 * own Remove button in the Tab order; Backspace in the empty box removes the last chip. After a
 * removal the focus returns to the text box, so it is never lost.
 */
export function ChipsInput({
  label,
  values,
  onChange,
  hint,
  placeholder,
  maxLength = 120,
  maxItems = 20,
  disabled = false,
}: ChipsInputProps): ReactNode {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const add = (): void => {
    const entry = text.trim().replace(/\s+/g, ' ');
    if (entry === '') return;
    if (values.some((value) => value.toLowerCase() === entry.toLowerCase())) {
      setProblem(`"${entry}" is already in the list.`);
      return;
    }
    if (values.length >= maxItems) {
      setProblem(`You can list up to ${maxItems} entries.`);
      return;
    }
    onChange([...values, entry]);
    setText('');
    setProblem(null);
    announce(`Added ${entry}`);
  };

  const remove = (entry: string): void => {
    onChange(values.filter((value) => value !== entry));
    setProblem(null);
    announce(`Removed ${entry}`);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      add();
    } else if (event.key === 'Backspace' && text === '') {
      const last = values.at(-1);
      if (last !== undefined) remove(last);
    }
  };

  const hintId = hint === undefined ? undefined : `${id}-hint`;
  const problemId = problem === null ? undefined : `${id}-problem`;
  const describedBy = [hintId, problemId].filter((part) => part !== undefined).join(' ');

  return (
    <div className="jaa-field">
      <label className="jaa-label" htmlFor={id}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p className="jaa-hint" id={hintId}>
          {hint}
        </p>
      )}
      <div className="jaa-control-row">
        <input
          ref={inputRef}
          id={id}
          className="jaa-input"
          type="text"
          value={text}
          placeholder={placeholder}
          maxLength={maxLength}
          disabled={disabled}
          aria-invalid={problem === null ? undefined : true}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          onChange={(event) => {
            setText(event.target.value);
            setProblem(null);
          }}
          onKeyDown={onKeyDown}
        />
        <Button size="sm" onClick={add} disabled={disabled || text.trim() === ''}>
          Add<span className="jaa-visually-hidden"> to {label}</span>
        </Button>
      </div>
      {problem === null ? null : (
        <p className="jaa-field-error" id={problemId}>
          <span aria-hidden="true">! </span>
          {problem}
        </p>
      )}
      {values.length === 0 ? null : (
        <ul className="jaa-pf-chips" aria-label={`${label}: current entries`}>
          {values.map((value) => (
            <li key={value} className="jaa-pf-chip">
              <span>{value}</span>
              <button
                type="button"
                className="jaa-pf-chip__remove"
                disabled={disabled}
                onClick={() => remove(value)}
              >
                <span aria-hidden="true">×</span>
                <span className="jaa-visually-hidden">Remove {value}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
