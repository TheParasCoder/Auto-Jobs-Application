import { useId, type ReactNode } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  /** Text of an empty first option, e.g. "Choose…". */
  placeholder?: string;
  hint?: ReactNode;
  error?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  name?: string;
  id?: string;
}

export function Select({
  label,
  value,
  onValueChange,
  options,
  placeholder,
  hint,
  error,
  required = false,
  disabled = false,
  name,
  id,
}: SelectProps): ReactNode {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hintId = hint === undefined ? undefined : `${controlId}-hint`;
  const errorId = error === undefined ? undefined : `${controlId}-error`;
  const describedBy = [hintId, errorId].filter((part) => part !== undefined).join(' ');

  return (
    <div className="jaa-field">
      <label className="jaa-label" htmlFor={controlId}>
        {label}
        {required ? <span className="jaa-required"> (required)</span> : null}
      </label>
      {hint === undefined ? null : (
        <p className="jaa-hint" id={hintId}>
          {hint}
        </p>
      )}
      <select
        id={controlId}
        className="jaa-input jaa-select"
        name={name}
        value={value}
        required={required}
        disabled={disabled}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={describedBy === '' ? undefined : describedBy}
        onChange={(event) => onValueChange(event.target.value)}
      >
        {placeholder === undefined ? null : <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      {error === undefined ? null : (
        <p className="jaa-field-error" id={errorId}>
          <span aria-hidden="true">! </span>
          {error}
        </p>
      )}
    </div>
  );
}
