// The advanced parts of the preferences document shown under "More options" (moving in detail, the
// main country and currency, search rules), and the checks the server would make before saving.
import type { ReactNode } from 'react';
import type { Preferences } from '@jaa/contracts';
import { RANKING_SIGNALS, ROUTE_FILTERS, type RankingSignal } from '@jaa/contracts/enums';
import { Checkbox, Field, Select } from '../../components';
import { ChipsInput } from './chips';
import { FiveStateChoice, RadioGroup } from './choice';
import { countryOptions, currencyName } from './countries';
import { ROUTE_FILTER_LABELS } from './labels';

export const MAX_TARGET_TITLES = 20;
export const MAX_TARGET_LOCATIONS = 20;
export const MAX_EXCLUDE_ENTRIES = 100;
export const MAX_PER_RUN_CAP = 50;
export const MAX_PER_DAY_CAP = 200;
export const RANKING_WEIGHT_TOTAL = 100;

export interface SectionProps {
  value: Preferences;
  onChange: (patch: Partial<Preferences>) => void;
  disabled: boolean;
}

export function RelocationWillingness({ value, onChange, disabled }: SectionProps): ReactNode {
  return (
    <FiveStateChoice
      legend="Would you move for a job?"
      value={value.relocation.willing}
      onChange={(willing) => onChange({ relocation: { willing } })}
      hint="Your general answer. Each place below has its own answer."
      disabled={disabled}
    />
  );
}

// --- main country and currency ---------------------------------------------------------------

export function MarketSection({ value, onChange, disabled }: SectionProps): ReactNode {
  const currency = value.market.currency ?? '';
  const name = currencyName(currency);
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-market">
      <h4 id="jaa-pf-market">Main country and currency</h4>
      <p className="jaa-hint">Your salary answers are about this country and currency.</p>
      <Select
        label="Main country"
        value={value.market.country ?? ''}
        onValueChange={(country) =>
          onChange({ market: { ...value.market, country: country === '' ? null : country } })
        }
        options={countryOptions()}
        placeholder="None"
        disabled={disabled}
      />
      <Field
        label="Main currency (3 letters)"
        value={currency}
        onValueChange={(text) => {
          const code = text
            .toUpperCase()
            .replace(/[^A-Z]/g, '')
            .slice(0, 3);
          onChange({ market: { ...value.market, currency: code === '' ? null : code } });
        }}
        maxLength={3}
        autoComplete="off"
        hint={name === null ? 'For example AED, INR or USD.' : `${currency}: ${name}`}
        disabled={disabled}
      />
    </section>
  );
}

// --- search rules ----------------------------------------------------------------------------

const SIGNAL_LABELS: Readonly<Record<RankingSignal, string>> = {
  skills: 'Skills',
  title: 'Job title',
  location: 'Place',
  experience: 'Experience',
  compensation: 'Salary',
};

const ROUTE_OPTIONS = ROUTE_FILTERS.map((value) => ({ value, ...ROUTE_FILTER_LABELS[value] }));

const numberText = (value: number): string => (Number.isFinite(value) ? String(value) : '');
const toWhole = (text: string): number => (/^\d{1,4}$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

export function weightTotal(weights: Preferences['rankingWeights']): number {
  return RANKING_SIGNALS.reduce((sum, signal) => sum + weights[signal], 0);
}

/** Messages for everything in the preferences document that the server would refuse. */
export function validatePreferences(value: Preferences): string[] {
  const problems: string[] = [];
  const weights = RANKING_SIGNALS.map((signal) => value.rankingWeights[signal]);
  if (weights.some((weight) => !Number.isInteger(weight) || weight < 0 || weight > RANKING_WEIGHT_TOTAL)) {
    problems.push('Each number under "What matters most" must be a whole number from 0 to 100.');
  } else if (weightTotal(value.rankingWeights) !== RANKING_WEIGHT_TOTAL) {
    problems.push(`"What matters most" must add up to 100. Now it is ${weightTotal(value.rankingWeights)}.`);
  }
  const { perRunCap, perDayCap } = value.autoApply;
  if (!Number.isInteger(perRunCap) || perRunCap < 1 || perRunCap > MAX_PER_RUN_CAP) {
    problems.push(`"Most in one go" must be a whole number from 1 to ${MAX_PER_RUN_CAP}.`);
  }
  if (!Number.isInteger(perDayCap) || perDayCap < 1 || perDayCap > MAX_PER_DAY_CAP) {
    problems.push(`"Most per day" must be a whole number from 1 to ${MAX_PER_DAY_CAP}.`);
  }
  const currency = value.market.currency;
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) {
    problems.push('The main currency must be three letters, like AED.');
  }
  return problems;
}

export function RulesSection({ value, onChange, disabled }: SectionProps): ReactNode {
  const total = weightTotal(value.rankingWeights);
  const totalOk = total === RANKING_WEIGHT_TOTAL;
  const rules = value.hardRules;
  const setRule = (patch: Partial<Preferences['hardRules']>): void =>
    onChange({ hardRules: { ...rules, ...patch } });

  return (
    <>
      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-route">
        <h4 id="jaa-pf-route">Which jobs to show</h4>
        <RadioGroup
          legend="Which jobs should we show you?"
          value={value.routeFilter}
          options={ROUTE_OPTIONS}
          onChange={(routeFilter) => onChange({ routeFilter })}
          disabled={disabled}
        />
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-weights">
        <h4 id="jaa-pf-weights">What matters most</h4>
        <p className="jaa-hint">How much each part counts in a job&apos;s score. Together they make 100.</p>
        <div className="jaa-pf-grid">
          {RANKING_SIGNALS.map((signal) => (
            <Field
              key={signal}
              label={SIGNAL_LABELS[signal]}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              step={1}
              value={numberText(value.rankingWeights[signal])}
              onValueChange={(text) =>
                onChange({ rankingWeights: { ...value.rankingWeights, [signal]: toWhole(text) } })
              }
              suffix="of 100"
              disabled={disabled}
            />
          ))}
        </div>
        <p className={totalOk ? 'jaa-hint' : 'jaa-field-error'} role="status">
          {totalOk ? (
            'Total: 100 of 100.'
          ) : (
            <>
              <span aria-hidden="true">! </span>
              Total: {Number.isFinite(total) ? total : 'not a number'} of 100. Change the numbers to make 100.
            </>
          )}
        </p>
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-hard">
        <h4 id="jaa-pf-hard">Must-haves</h4>
        <p className="jaa-hint">Jobs that break one of these are hidden.</p>
        <Checkbox
          label="My expected salary is the minimum"
          checked={rules.compensationMinimum}
          onCheckedChange={(compensationMinimum) => setRule({ compensationMinimum })}
          hint="Jobs that pay less are hidden. Jobs without a salary are still shown."
          disabled={disabled}
        />
        <Checkbox
          label="The place must match"
          checked={rules.locationRequired}
          onCheckedChange={(locationRequired) => setRule({ locationRequired })}
          hint="Hides jobs in places you did not pick, unless they are remote."
          disabled={disabled}
        />
        <Checkbox
          label="The work style must match"
          checked={rules.workModeRequired}
          onCheckedChange={(workModeRequired) => setRule({ workModeRequired })}
          disabled={disabled}
        />
        <Checkbox
          label="Hide jobs that give no visa"
          checked={rules.sponsorshipUnavailableIsDealBreaker}
          onCheckedChange={(sponsorshipUnavailableIsDealBreaker) =>
            setRule({ sponsorshipUnavailableIsDealBreaker })
          }
          hint="Only in countries where you said you need a visa."
          disabled={disabled}
        />
        <ChipsInput
          label="Companies to hide"
          values={rules.excludeCompanies}
          onChange={(excludeCompanies) => setRule({ excludeCompanies })}
          maxLength={200}
          maxItems={MAX_EXCLUDE_ENTRIES}
          disabled={disabled}
        />
        <ChipsInput
          label="Words to hide"
          values={rules.excludeKeywords}
          onChange={(excludeKeywords) => setRule({ excludeKeywords })}
          hint="Jobs that mention one of these words are hidden."
          maxLength={120}
          maxItems={MAX_EXCLUDE_ENTRIES}
          disabled={disabled}
        />
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-caps">
        <h4 id="jaa-pf-caps">Automatic sending limits</h4>
        <p className="jaa-hint">The most we send in one go and per day. You always check first.</p>
        <div className="jaa-pf-grid">
          <Field
            label="Most in one go"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PER_RUN_CAP}
            step={1}
            value={numberText(value.autoApply.perRunCap)}
            onValueChange={(text) =>
              onChange({ autoApply: { ...value.autoApply, perRunCap: toWhole(text) } })
            }
            suffix={`1 to ${MAX_PER_RUN_CAP}`}
            disabled={disabled}
          />
          <Field
            label="Most per day"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PER_DAY_CAP}
            step={1}
            value={numberText(value.autoApply.perDayCap)}
            onValueChange={(text) =>
              onChange({ autoApply: { ...value.autoApply, perDayCap: toWhole(text) } })
            }
            suffix={`1 to ${MAX_PER_DAY_CAP}`}
            disabled={disabled}
          />
        </div>
      </section>
    </>
  );
}
