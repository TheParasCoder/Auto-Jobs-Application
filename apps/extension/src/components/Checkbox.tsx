import { useId, type ReactNode } from 'react';

export interface CheckboxProps {
  label: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  hint?: ReactNode;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  id?: string;
}

export function Checkbox({
  label,
  checked,
  onCheckedChange,
  hint,
  disabled = false,
  required = false,
  name,
  id,
}: CheckboxProps): ReactNode {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const hintId = hint === undefined ? undefined : `${controlId}-hint`;
  return (
    <div className="jaa-checkbox">
      <input
        id={controlId}
        type="checkbox"
        name={name}
        checked={checked}
        disabled={disabled}
        required={required}
        aria-describedby={hintId}
        onChange={(event) => onCheckedChange(event.target.checked)}
      />
      <div>
        <label htmlFor={controlId}>{label}</label>
        {hint === undefined ? null : (
          <p className="jaa-hint" id={hintId}>
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}
