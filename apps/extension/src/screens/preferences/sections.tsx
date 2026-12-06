// The parts of the questionnaire that are stored in the preferences document (saved together with
// "Save preferences"), as opposed to the answer records, which save one by one.
import { useState, type ReactNode } from 'react';
import type { Preferences, SuggestedTitles } from '@jaa/contracts';
import {
  EMPLOYMENT_TYPES,
  RANKING_SIGNALS,
  ROUTE_FILTERS,
  WORK_MODES,
  type RankingSignal,
} from '@jaa/contracts/enums';
import { Button, Checkbox, Field, Select } from '../../components';
import { announce } from '../../state/announce';
import { ChipsInput } from './chips';
import { CheckboxGroup, FiveStateChoice, RadioGroup } from './choice';
import { countryOptions, currencyName, placeName } from './countries';
import { EMPLOYMENT_TYPE_LABELS, ROUTE_FILTER_LABELS, WORK_MODE_LABELS } from './labels';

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

const WORK_MODE_OPTIONS = WORK_MODES.map((value) => ({ value, label: WORK_MODE_LABELS[value] }));
const EMPLOYMENT_OPTIONS = EMPLOYMENT_TYPES.map((value) => ({ value, label: EMPLOYMENT_TYPE_LABELS[value] }));

// --- titles ----------------------------------------------------------------------------------

export function TitlesSection({
  value,
  onChange,
  disabled,
  suggestions,
}: SectionProps & { suggestions: SuggestedTitles['titles'] | null }): ReactNode {
  const has = (title: string): boolean =>
    value.targetTitles.some((existing) => existing.toLowerCase() === title.toLowerCase());
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-titles">
      <h3 id="jaa-pf-titles">Target job titles</h3>
      <ChipsInput
        label="Job titles to search for"
        values={value.targetTitles}
        onChange={(targetTitles) => onChange({ targetTitles })}
        hint="Type a title and press Enter. Titles you list here always override the suggestions."
        placeholder="e.g. IT Support Engineer"
        maxLength={300}
        maxItems={MAX_TARGET_TITLES}
        disabled={disabled}
      />
      <Checkbox
        label="Use the titles suggested from my CV when I list none"
        checked={value.useSuggestedTitles}
        onCheckedChange={(useSuggestedTitles) => onChange({ useSuggestedTitles })}
        disabled={disabled}
      />
      {suggestions === null ? (
        <p className="jaa-hint">Suggestions appear once your profile is approved.</p>
      ) : suggestions.length === 0 ? (
        <p className="jaa-hint">Your CV gave no title suggestions. List the titles you want above.</p>
      ) : (
        <div>
          <p className="jaa-hint" id="jaa-pf-suggested">
            Suggested from your CV
            {value.targetTitles.length === 0 && value.useSuggestedTitles
              ? ' (used for searches now, because you list no titles)'
              : ' (not used while you list your own titles or the box above is off)'}
            :
          </p>
          <ul className="jaa-pf-list" aria-labelledby="jaa-pf-suggested">
            {suggestions.map((suggestion) => (
              <li key={suggestion.title} className="jaa-pf-suggestion">
                <span>
                  <strong>{suggestion.title}</strong>
                  <span className="jaa-hint"> · {suggestion.reason}</span>
                </span>
                {has(suggestion.title) ? (
                  <span className="jaa-hint">In your list</span>
                ) : (
                  <Button
                    size="sm"
                    disabled={disabled || value.targetTitles.length >= MAX_TARGET_TITLES}
                    onClick={() => {
                      onChange({ targetTitles: [...value.targetTitles, suggestion.title] });
                      announce(`Added ${suggestion.title}`);
                    }}
                  >
                    Add <span className="jaa-visually-hidden">{suggestion.title} to my titles</span>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// --- locations, work modes, employment types -------------------------------------------------

const COUNTRY_SELECT_ID = 'jaa-pf-location-country';

export function LocationsSection({ value, onChange, disabled }: SectionProps): ReactNode {
  const [country, setCountry] = useState('');
  const [city, setCity] = useState('');
  const [problem, setProblem] = useState<string | undefined>();

  const add = (): void => {
    if (country === '') {
      setProblem('Choose the country first.');
      return;
    }
    const cityName = city.trim() === '' ? null : city.trim();
    const exists = value.locations.some(
      (location) =>
        location.country === country &&
        (location.city ?? '').toLowerCase() === (cityName ?? '').toLowerCase(),
    );
    if (exists) {
      setProblem('That location is already in your list.');
      return;
    }
    if (value.locations.length >= MAX_TARGET_LOCATIONS) {
      setProblem(`You can list up to ${MAX_TARGET_LOCATIONS} locations.`);
      return;
    }
    onChange({ locations: [...value.locations, { city: cityName, country }] });
    announce(`Added ${placeName({ country, city: cityName })}`);
    setCity('');
    setProblem(undefined);
  };

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-locations">
      <h3 id="jaa-pf-locations">Target locations</h3>
      {value.locations.length === 0 ? (
        <p className="jaa-hint">No location yet. Add at least one country, optionally with a city.</p>
      ) : (
        <ul className="jaa-pf-chips" aria-label="Target locations: current entries">
          {value.locations.map((location) => {
            const name = placeName(location);
            return (
              <li key={`${location.country}:${location.city ?? ''}`} className="jaa-pf-chip">
                <span>{name}</span>
                <button
                  type="button"
                  className="jaa-pf-chip__remove"
                  disabled={disabled}
                  onClick={() => {
                    onChange({ locations: value.locations.filter((other) => other !== location) });
                    announce(`Removed ${name}`);
                    // The removed chip took the focus with it: continue at the add form.
                    document.getElementById(COUNTRY_SELECT_ID)?.focus();
                  }}
                >
                  <span aria-hidden="true">×</span>
                  <span className="jaa-visually-hidden">Remove {name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <Select
        id={COUNTRY_SELECT_ID}
        label="Country to add"
        value={country}
        onValueChange={(next) => {
          setCountry(next);
          setProblem(undefined);
        }}
        options={countryOptions()}
        placeholder="Choose a country…"
        error={problem}
        disabled={disabled}
      />
      <Field
        label="City to add (optional)"
        value={city}
        onValueChange={setCity}
        maxLength={120}
        hint="Leave empty to target the whole country."
        disabled={disabled}
      />
      <div>
        <Button size="sm" disabled={disabled} onClick={add}>
          Add location
        </Button>
      </div>
    </section>
  );
}

export function WorkSection({ value, onChange, disabled }: SectionProps): ReactNode {
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-work">
      <h3 id="jaa-pf-work">Kind of work</h3>
      <CheckboxGroup
        legend="Work modes"
        values={value.workModes}
        options={WORK_MODE_OPTIONS}
        onChange={(workModes) => onChange({ workModes })}
        hint="Choose every mode you would accept."
        disabled={disabled}
      />
      <CheckboxGroup
        legend="Employment types"
        values={value.employmentTypes}
        options={EMPLOYMENT_OPTIONS}
        onChange={(employmentTypes) => onChange({ employmentTypes })}
        hint="Choose every type you would accept."
        disabled={disabled}
      />
    </section>
  );
}

export function RelocationWillingness({ value, onChange, disabled }: SectionProps): ReactNode {
  return (
    <FiveStateChoice
      legend="Would you relocate for a job?"
      value={value.relocation.willing}
      onChange={(willing) => onChange({ relocation: { willing } })}
      hint="Your general position. Each destination below is approved (or not) on its own. “Not sure yet” keeps this open in the list of what is still required."
      disabled={disabled}
    />
  );
}

// --- default market --------------------------------------------------------------------------

export function MarketSection({ value, onChange, disabled }: SectionProps): ReactNode {
  const currency = value.market.currency ?? '';
  const name = currencyName(currency);
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-market">
      <h3 id="jaa-pf-market">Default market</h3>
      <p className="jaa-hint">
        The country and currency your pay answers are about by default. Saved with your preferences.
      </p>
      <Select
        label="Default market country"
        value={value.market.country ?? ''}
        onValueChange={(country) =>
          onChange({ market: { ...value.market, country: country === '' ? null : country } })
        }
        options={countryOptions()}
        placeholder="No default market"
        disabled={disabled}
      />
      <Field
        label="Default market currency code"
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
        hint={name === null ? 'Three letters, for example AED, INR or USD.' : `${currency}: ${name}`}
        disabled={disabled}
      />
    </section>
  );
}

// --- search rules ----------------------------------------------------------------------------

const SIGNAL_LABELS: Readonly<Record<RankingSignal, string>> = {
  skills: 'Skills',
  title: 'Job title',
  location: 'Location',
  experience: 'Experience',
  compensation: 'Pay',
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
    problems.push('Every ranking weight must be a whole number from 0 to 100.');
  } else if (weightTotal(value.rankingWeights) !== RANKING_WEIGHT_TOTAL) {
    problems.push(
      `Ranking weights must add up to 100. They add up to ${weightTotal(value.rankingWeights)} now.`,
    );
  }
  const { perRunCap, perDayCap } = value.autoApply;
  if (!Number.isInteger(perRunCap) || perRunCap < 1 || perRunCap > MAX_PER_RUN_CAP) {
    problems.push(`Applications per run must be a whole number from 1 to ${MAX_PER_RUN_CAP}.`);
  }
  if (!Number.isInteger(perDayCap) || perDayCap < 1 || perDayCap > MAX_PER_DAY_CAP) {
    problems.push(`Applications per day must be a whole number from 1 to ${MAX_PER_DAY_CAP}.`);
  }
  const currency = value.market.currency;
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) {
    problems.push('The default market currency must be a three-letter code, for example AED.');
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
        <h3 id="jaa-pf-route">Application route</h3>
        <RadioGroup
          legend="Which jobs should searches show?"
          value={value.routeFilter}
          options={ROUTE_OPTIONS}
          onChange={(routeFilter) => onChange({ routeFilter })}
          disabled={disabled}
        />
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-weights">
        <h3 id="jaa-pf-weights">Ranking weights</h3>
        <p className="jaa-hint">
          How much each signal counts towards a job&apos;s score. Whole numbers that add up to 100.
        </p>
        <div className="jaa-pf-grid">
          {RANKING_SIGNALS.map((signal) => (
            <Field
              key={signal}
              label={`${SIGNAL_LABELS[signal]} weight`}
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
              Total: {Number.isFinite(total) ? total : 'not a number'} of 100. Adjust the weights so they add
              up to 100.
            </>
          )}
        </p>
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-hard">
        <h3 id="jaa-pf-hard">Hard rules</h3>
        <p className="jaa-hint">A job that breaks a hard rule is excluded, not just ranked lower.</p>
        <Checkbox
          label="My expected pay is a minimum"
          checked={rules.compensationMinimum}
          onCheckedChange={(compensationMinimum) => setRule({ compensationMinimum })}
          hint="Jobs that pay less are excluded; jobs that do not state pay go to your review."
          disabled={disabled}
        />
        <Checkbox
          label="Location must match"
          checked={rules.locationRequired}
          onCheckedChange={(locationRequired) => setRule({ locationRequired })}
          hint="Excludes jobs outside your target locations and approved relocation destinations, unless remote is acceptable."
          disabled={disabled}
        />
        <Checkbox
          label="Work mode must match"
          checked={rules.workModeRequired}
          onCheckedChange={(workModeRequired) => setRule({ workModeRequired })}
          disabled={disabled}
        />
        <Checkbox
          label="No sponsorship is a deal breaker"
          checked={rules.sponsorshipUnavailableIsDealBreaker}
          onCheckedChange={(sponsorshipUnavailableIsDealBreaker) =>
            setRule({ sponsorshipUnavailableIsDealBreaker })
          }
          hint="Excludes jobs that say they do not sponsor, in countries where you said you need sponsorship."
          disabled={disabled}
        />
        <ChipsInput
          label="Companies to exclude"
          values={rules.excludeCompanies}
          onChange={(excludeCompanies) => setRule({ excludeCompanies })}
          maxLength={200}
          maxItems={MAX_EXCLUDE_ENTRIES}
          disabled={disabled}
        />
        <ChipsInput
          label="Keywords to exclude"
          values={rules.excludeKeywords}
          onChange={(excludeKeywords) => setRule({ excludeKeywords })}
          hint="A job whose title or description contains one of these is excluded."
          maxLength={120}
          maxItems={MAX_EXCLUDE_ENTRIES}
          disabled={disabled}
        />
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-caps">
        <h3 id="jaa-pf-caps">Auto Apply limits</h3>
        <p className="jaa-hint">
          Upper limits for a run you start and approve yourself. The server may lower them; nothing is ever
          sent without your consent screen.
        </p>
        <div className="jaa-pf-grid">
          <Field
            label="Applications per run"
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
            label="Applications per day"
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
