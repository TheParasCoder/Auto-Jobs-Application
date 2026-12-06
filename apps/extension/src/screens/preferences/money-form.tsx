import type { ReactNode } from 'react';
import {
  PAY_BASES,
  PAY_COMPONENTS,
  PAY_PERIODS,
  type PayBasis,
  type PayComponent,
  type PayPeriod,
} from '@jaa/contracts/enums';
import { Checkbox, Field, Select } from '../../components';
import type { MoneyDraft, MoneyErrors } from './answers';
import { RadioGroup } from './choice';
import { currencyName } from './countries';
import { PAY_BASIS_LABELS, PAY_COMPONENT_LABELS, PAY_PERIOD_LABELS, unitSummary } from './labels';

const PERIOD_OPTIONS = PAY_PERIODS.map((value) => ({ value, label: PAY_PERIOD_LABELS[value] }));
const BASIS_OPTIONS = PAY_BASES.map((value) => ({ value, label: PAY_BASIS_LABELS[value] }));
const COMPONENT_OPTIONS = PAY_COMPONENTS.map((value) => ({ value, label: PAY_COMPONENT_LABELS[value] }));
const TYPE_OPTIONS = [
  { value: 'amount' as const, label: 'One amount' },
  { value: 'range' as const, label: 'A range (lowest to highest)' },
];

export interface MoneyFormProps {
  /** "Expected pay" / "Current pay": the prefix of every label. */
  subject: string;
  draft: MoneyDraft;
  onChange: (draft: MoneyDraft) => void;
  errors: MoneyErrors;
  disabled?: boolean;
}

/**
 * An amount or a range with all of its units. The units are repeated next to every amount box, so
 * a number is never shown without its currency code, period, gross/net and base/total.
 */
export function MoneyForm({ subject, draft, onChange, errors, disabled = false }: MoneyFormProps): ReactNode {
  const set = (patch: Partial<MoneyDraft>): void => onChange({ ...draft, ...patch });
  const units = unitSummary(draft);
  const knownCurrency = currencyName(draft.currency);
  const amountField = (key: 'amount' | 'min' | 'max', label: string): ReactNode => (
    <Field
      label={`${subject}: ${label}`}
      type="number"
      inputMode="decimal"
      min={0}
      step="any"
      value={draft[key]}
      onValueChange={(value) => set({ [key]: value })}
      suffix={units}
      error={errors[key]}
      disabled={disabled}
      required
    />
  );

  return (
    <div className="jaa-stack jaa-stack--tight">
      <RadioGroup
        legend={`${subject}: one amount or a range`}
        value={draft.type}
        options={TYPE_OPTIONS}
        onChange={(type) => set({ type })}
        disabled={disabled}
      />
      {draft.type === 'amount' ? (
        amountField('amount', 'amount')
      ) : (
        <>
          {amountField('min', 'lowest amount')}
          {amountField('max', 'highest amount')}
        </>
      )}
      <Field
        label={`${subject}: currency code`}
        value={draft.currency}
        onValueChange={(value) =>
          set({
            currency: value
              .toUpperCase()
              .replace(/[^A-Z]/g, '')
              .slice(0, 3),
          })
        }
        maxLength={3}
        autoComplete="off"
        hint={
          knownCurrency === null
            ? 'Three letters, for example AED, INR or USD. Amounts are never converted between currencies.'
            : `${draft.currency}: ${knownCurrency}. Amounts are never converted between currencies.`
        }
        error={errors.currency}
        disabled={disabled}
        required
      />
      <Select
        label={`${subject}: pay period`}
        value={draft.period}
        onValueChange={(value) => set({ period: value as PayPeriod | '' })}
        options={PERIOD_OPTIONS}
        placeholder="Choose…"
        error={errors.period}
        disabled={disabled}
        required
      />
      <Select
        label={`${subject}: gross or net`}
        value={draft.basis}
        onValueChange={(value) => set({ basis: value as PayBasis | '' })}
        options={BASIS_OPTIONS}
        placeholder="Choose…"
        error={errors.basis}
        disabled={disabled}
        required
      />
      <Select
        label={`${subject}: base or total`}
        value={draft.component}
        onValueChange={(value) => set({ component: value as PayComponent | '' })}
        options={COMPONENT_OPTIONS}
        placeholder="Choose…"
        error={errors.component}
        disabled={disabled}
        required
      />
      <Checkbox
        label={`${subject}: allow converting between monthly and yearly figures`}
        checked={draft.allowPeriodConversion}
        onCheckedChange={(allowPeriodConversion) => set({ allowPeriodConversion })}
        hint="Only month × 12 and year ÷ 12, in the same currency. Without this, a form that asks for the other period goes to your review instead."
        disabled={disabled}
      />
      <p className="jaa-pf-units">Units: {units}</p>
    </div>
  );
}
