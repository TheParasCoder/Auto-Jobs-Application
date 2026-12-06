// Grouped choices built from native radio buttons and checkboxes, so arrow keys, Space and focus
// rings work exactly as the browser defines them.
import { useId, type ReactNode } from 'react';
import { REUSE_PERMISSIONS, TRI_STATES, type ReusePermission, type TriState } from '@jaa/contracts/enums';
import { Checkbox, Field, Select } from '../../components';
import { REUSE_LABELS, TRI_STATE_LABELS } from './labels';
import './preferences.css';

export interface ChoiceOption<V extends string> {
  value: V;
  label: string;
  hint?: string;
}

export interface RadioGroupProps<V extends string> {
  legend: string;
  /** null: nothing chosen yet (no option is pre-selected). */
  value: V | null;
  options: readonly ChoiceOption<V>[];
  onChange: (value: V) => void;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
  required?: boolean;
}

export function RadioGroup<V extends string>({
  legend,
  value,
  options,
  onChange,
  hint,
  error,
  disabled = false,
  required = false,
}: RadioGroupProps<V>): ReactNode {
  const name = useId();
  const hintId = `${name}-hint`;
  const errorId = `${name}-error`;
  const describedBy = [hint === undefined ? null : hintId, error === undefined ? null : errorId]
    .filter((part) => part !== null)
    .join(' ');
  return (
    <fieldset
      className="jaa-pf-group"
      disabled={disabled}
      aria-describedby={describedBy === '' ? undefined : describedBy}
      aria-invalid={error === undefined ? undefined : true}
    >
      <legend className="jaa-label">
        {legend}
        {required ? <span className="jaa-required"> (required)</span> : null}
      </legend>
      {hint === undefined ? null : (
        <p className="jaa-hint" id={hintId}>
          {hint}
        </p>
      )}
      <div className="jaa-pf-options">
        {options.map((option) => {
          const optionId = `${name}-${option.value}`;
          return (
            <div key={option.value} className="jaa-checkbox">
              <input
                type="radio"
                id={optionId}
                name={name}
                value={option.value}
                checked={value === option.value}
                aria-describedby={option.hint === undefined ? undefined : `${optionId}-hint`}
                onChange={() => onChange(option.value)}
              />
              <div>
                <label htmlFor={optionId}>{option.label}</label>
                {option.hint === undefined ? null : (
                  <p className="jaa-hint" id={`${optionId}-hint`}>
                    {option.hint}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {error === undefined ? null : (
        <p className="jaa-field-error" id={errorId}>
          <span aria-hidden="true">! </span>
          {error}
        </p>
      )}
    </fieldset>
  );
}

export interface CheckboxGroupProps<V extends string> {
  legend: string;
  values: readonly V[];
  options: readonly ChoiceOption<V>[];
  onChange: (values: V[]) => void;
  hint?: ReactNode;
  disabled?: boolean;
}

export function CheckboxGroup<V extends string>({
  legend,
  values,
  options,
  onChange,
  hint,
  disabled = false,
}: CheckboxGroupProps<V>): ReactNode {
  return (
    <fieldset className="jaa-pf-group" disabled={disabled}>
      <legend className="jaa-label">{legend}</legend>
      {hint === undefined ? null : <p className="jaa-hint">{hint}</p>}
      <div className="jaa-pf-options">
        {options.map((option) => (
          <Checkbox
            key={option.value}
            label={option.label}
            checked={values.includes(option.value)}
            onCheckedChange={(checked) =>
              // Kept in the order of the option list, whatever the order of the clicks.
              onChange(
                options
                  .map((candidate) => candidate.value)
                  .filter((candidate) =>
                    candidate === option.value ? checked : values.includes(candidate),
                  ),
              )
            }
          />
        ))}
      </div>
    </fieldset>
  );
}

const TRI_STATE_OPTIONS: readonly ChoiceOption<TriState>[] = TRI_STATES.map((value) => ({
  value,
  label: TRI_STATE_LABELS[value],
}));

export interface FiveStateChoiceProps {
  legend: string;
  value: TriState | null;
  onChange: (value: TriState) => void;
  hint?: ReactNode;
  error?: ReactNode;
  disabled?: boolean;
}

/** Yes / No / It depends / Prefer not to say / Not sure yet. Nothing is selected until the user chooses. */
export function FiveStateChoice(props: FiveStateChoiceProps): ReactNode {
  return <RadioGroup<TriState> {...props} options={TRI_STATE_OPTIONS} />;
}

export interface ReuseSettings {
  reusePermission: ReusePermission;
  /** `YYYY-MM-DD`, or '' for "does not expire". */
  expiresOn: string;
}

const REUSE_OPTIONS = REUSE_PERMISSIONS.map((value) => ({ value, label: REUSE_LABELS[value] }));
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The answer stays valid until the end of the chosen day (UTC). */
export function expiresAtFromDate(expiresOn: string): string | null {
  if (!ISO_DATE.test(expiresOn)) return null;
  const date = new Date(`${expiresOn}T23:59:59.000Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function dateFromExpiresAt(expiresAt: string | null): string {
  return expiresAt === null ? '' : expiresAt.slice(0, 10);
}

export interface ReuseControlsProps {
  /** What the answer is about, for the accessible names: "expected pay". */
  subject: string;
  value: ReuseSettings;
  onChange: (value: ReuseSettings) => void;
  disabled?: boolean;
}

/** Reuse permission and optional expiry of one saved answer. */
export function ReuseControls({ subject, value, onChange, disabled = false }: ReuseControlsProps): ReactNode {
  return (
    <div className="jaa-pf-reuse">
      <Select
        label={`Reuse of ${subject}`}
        value={value.reusePermission}
        onValueChange={(next) => onChange({ ...value, reusePermission: next as ReusePermission })}
        options={REUSE_OPTIONS}
        disabled={disabled}
        hint="Legal declarations and attestations are always confirmed per application, whatever you choose."
      />
      <Field
        label={`${subject}: expires on (optional)`}
        type="date"
        value={value.expiresOn}
        onValueChange={(expiresOn) => onChange({ ...value, expiresOn })}
        disabled={disabled}
        hint="After this date the answer is no longer used and you are asked again."
      />
    </div>
  );
}
