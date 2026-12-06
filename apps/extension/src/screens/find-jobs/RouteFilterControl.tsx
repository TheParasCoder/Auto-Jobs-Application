import { useId, type ReactNode } from 'react';
import type { RouteFilter } from '@jaa/contracts';
import { ROUTE_FILTER_OPTIONS } from './labels';

export interface RouteFilterControlProps {
  value: RouteFilter;
  onChange: (value: RouteFilter) => void;
  disabled?: boolean;
}

/**
 * All jobs | Easy apply only: native radio buttons (arrow keys move the choice), drawn as two pills.
 * Only the chosen option's hint is shown; every hint stays the description of its own radio.
 */
export function RouteFilterControl({
  value,
  onChange,
  disabled = false,
}: RouteFilterControlProps): ReactNode {
  const name = useId();
  const explanationId = useId();
  return (
    <fieldset className="jaa-fj-fieldset" aria-describedby={explanationId} disabled={disabled}>
      <legend className="jaa-label">Which jobs?</legend>
      <div className="jaa-fj-options">
        {ROUTE_FILTER_OPTIONS.map((option) => {
          const id = `${name}-${option.value}`;
          return (
            <div key={option.value} className="jaa-fj-option">
              <input
                type="radio"
                id={id}
                name={name}
                value={option.value}
                checked={value === option.value}
                aria-describedby={`${id}-hint`}
                onChange={() => onChange(option.value)}
              />
              {/* The label's ::after covers the whole pill, so the pill is one big click target. */}
              <label htmlFor={id} className="jaa-fj-option__label">
                {option.label}
              </label>
            </div>
          );
        })}
      </div>
      {ROUTE_FILTER_OPTIONS.map((option) => (
        <span
          key={option.value}
          id={`${name}-${option.value}-hint`}
          className={value === option.value ? 'jaa-hint' : 'jaa-visually-hidden'}
        >
          {option.hint}
        </span>
      ))}
      <p className="jaa-hint" id={explanationId}>
        This only filters the list. It never lets us apply for you.
      </p>
    </fieldset>
  );
}
