import { useId, type ReactNode } from 'react';
import { Icon } from '../../components';

export interface DisclosureProps {
  /** Text of the toggle button. Keep it the same in both states: the state is exposed by aria-expanded. */
  label: string;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
  /** Added to the accessible name only, to tell apart the same toggle in a list (e.g. the job title). */
  context?: string;
}

/**
 * A show/hide section: a real button (Enter and Space work) with aria-expanded, and a region that is
 * only rendered while open.
 */
export function Disclosure({
  label,
  open,
  onToggle,
  children,
  disabled = false,
  context,
}: DisclosureProps): ReactNode {
  const regionId = useId();
  return (
    <div className="jaa-rq-disclosure">
      <button
        type="button"
        className="jaa-rq-disclosure__toggle"
        aria-expanded={open}
        aria-controls={open ? regionId : undefined}
        disabled={disabled}
        onClick={() => onToggle(!open)}
      >
        {label}
        {context === undefined ? null : <span className="jaa-visually-hidden">: {context}</span>}
        <Icon
          name="chevron"
          size={16}
          className={`jaa-rq-disclosure__chevron${open ? ' jaa-rq-disclosure__chevron--open' : ''}`}
        />
      </button>
      {open ? (
        <div
          id={regionId}
          role="group"
          aria-label={context === undefined ? label : `${label}: ${context}`}
          className="jaa-rq-disclosure__region"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
