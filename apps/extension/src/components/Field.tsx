import { useId, type HTMLAttributes, type ReactNode } from 'react';

export interface FieldProps {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  type?: 'text' | 'email' | 'url' | 'tel' | 'number' | 'date' | 'search' | 'password';
  /** Help text under the label. */
  hint?: ReactNode;
  /** Validation message; also marks the control invalid. */
  error?: ReactNode;
  /** A unit shown next to the control, e.g. "AED per month, gross". */
  suffix?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  placeholder?: string;
  /** Renders a textarea. */
  multiline?: boolean;
  rows?: number;
  name?: string;
  autoComplete?: string;
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode'];
  maxLength?: number;
  min?: number | string;
  max?: number | string;
  step?: number | string;
  id?: string;
}

/** A labelled text control. The label is always visible and programmatically attached. */
export function Field({
  label,
  value,
  onValueChange,
  type = 'text',
  hint,
  error,
  suffix,
  required = false,
  multiline = false,
  rows = 3,
  id,
  ...control
}: FieldProps): ReactNode {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hintId = hint === undefined ? undefined : `${controlId}-hint`;
  const errorId = error === undefined ? undefined : `${controlId}-error`;
  const suffixId = suffix === undefined ? undefined : `${controlId}-suffix`;
  const describedBy = [hintId, suffixId, errorId].filter((part) => part !== undefined).join(' ');
  const shared = {
    id: controlId,
    className: 'jaa-input',
    value,
    required,
    'aria-invalid': error === undefined ? undefined : true,
    'aria-describedby': describedBy === '' ? undefined : describedBy,
    ...control,
  };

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
      <div className="jaa-control-row">
        {multiline ? (
          <textarea {...shared} rows={rows} onChange={(event) => onValueChange(event.target.value)} />
        ) : (
          <input {...shared} type={type} onChange={(event) => onValueChange(event.target.value)} />
        )}
        {suffix === undefined ? null : (
          <span className="jaa-suffix" id={suffixId}>
            {suffix}
          </span>
        )}
      </div>
      {error === undefined ? null : (
        <p className="jaa-field-error" id={errorId}>
          <span aria-hidden="true">! </span>
          {error}
        </p>
      )}
    </div>
  );
}
