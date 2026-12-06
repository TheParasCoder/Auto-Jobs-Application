import { useId, type ReactNode } from 'react';
import type { RouteFilter } from '@jaa/contracts';
import { ROUTE_FILTER_OPTIONS } from './labels';

export interface RouteFilterControlProps {
  value: RouteFilter;
  onChange: (value: RouteFilter) => void;
  disabled?: boolean;
}

/** Easy / on-site only | All application types: native radio buttons (arrow keys move the choice). */
export function RouteFilterControl({
  value,
  onChange,
  disabled = false,
}: RouteFilterControlProps): ReactNode {
  const name = useId();
  const explanationId = useId();
  return (
    <fieldset className="jaa-fj-fieldset" aria-describedby={explanationId} disabled={disabled}>
      <legend className="jaa-label">Application types</legend>
      {ROUTE_FILTER_OPTIONS.map((option) => {
        const id = `${name}-${option.value}`;
        return (
          <div key={option.value} className="jaa-checkbox">
            <input
              type="radio"
              id={id}
              name={name}
              value={option.value}
              checked={value === option.value}
              aria-describedby={`${id}-hint`}
              onChange={() => onChange(option.value)}
            />
            <div>
              <label htmlFor={id}>{option.label}</label>
              <p className="jaa-hint" id={`${id}-hint`}>
                {option.hint}
              </p>
            </div>
          </div>
        );
      })}
      <p className="jaa-hint" id={explanationId}>
        “Easy / on-site” means the application stays on the site where the job is listed. Each job shows a
        badge with its application type and where that information comes from. It only filters the list: it
        never means the assistant may apply for you.
      </p>
    </fieldset>
  );
}
