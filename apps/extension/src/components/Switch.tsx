import { useId, type ReactNode } from 'react';

export interface SwitchProps {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** One short line under the label. */
  hint?: ReactNode;
  disabled?: boolean;
  /** A change is being saved: the switch shows it and ignores clicks. */
  busy?: boolean;
  id?: string;
}

/** An on/off switch (`role="switch"`). The state is also written out ("On" / "Off"), never colour alone. */
export function Switch({
  label,
  checked,
  onCheckedChange,
  hint,
  disabled = false,
  busy = false,
  id,
}: SwitchProps): ReactNode {
  const generated = useId();
  const controlId = id ?? generated;
  const labelId = `${controlId}-label`;
  const hintId = hint === undefined ? undefined : `${controlId}-hint`;
  return (
    <div className={`jaa-switch-row${checked ? ' jaa-switch-row--on' : ''}`}>
      <div className="jaa-switch-row__text">
        <span className="jaa-switch-row__label" id={labelId}>
          {label}
        </span>
        {hint === undefined ? null : (
          <span className="jaa-switch-row__hint" id={hintId}>
            {hint}
          </span>
        )}
      </div>
      <button
        type="button"
        role="switch"
        id={controlId}
        className="jaa-switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        aria-describedby={hintId}
        aria-busy={busy ? true : undefined}
        disabled={disabled}
        onClick={() => {
          if (!busy) onCheckedChange(!checked);
        }}
      >
        <span className="jaa-switch__word" aria-hidden="true">
          {checked ? 'On' : 'Off'}
        </span>
        <span className="jaa-switch__thumb" aria-hidden="true" />
      </button>
    </div>
  );
}
