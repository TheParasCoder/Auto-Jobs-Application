// The simple cards of "Your job wishes": what job, where, how, salary, notice, moving and the right
// to work. Choices that are answers (salary, notice, moving to a place, work permits) save at once;
// the rest belongs to the preferences document and is saved with "Save and finish".
import { useId, useState, type ReactNode } from 'react';
import type { AnswerInput, AnswerRecord, SuggestedTitles } from '@jaa/contracts';
import { EMPLOYMENT_TYPES, WORK_MODES, type PayPeriod, type TriState } from '@jaa/contracts/enums';
import { Button, errorMessage, Field, Select, type IconName } from '../../components';
import { formatMoney } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation } from '../../state/api';
import { CardHead, type HeadTone } from '../review-cv/card-head';
import { AFTER_ANSWER_CHANGE } from './answer-card';
import { describeAnswer, findRecord, isExpired, type AnswerCommon } from './answers';
import { ChipsInput } from './chips';
import {
  COMMON_CURRENCIES,
  countryName,
  countryOptionsCommonFirst,
  CURRENCY_OF_COUNTRY,
  CURRENCY_CODE,
  placeName,
} from './countries';
import {
  EMPLOYMENT_TYPE_LABELS,
  PAY_BASIS_LABELS,
  PAY_COMPONENT_LABELS,
  WORK_MODE_LABELS,
  type WishSection,
} from './labels';
import { MAX_TARGET_LOCATIONS, MAX_TARGET_TITLES, type SectionProps } from './sections';
import './preferences.css';

/** Element id of each part of the step, so "Still needed" can jump to it. */
export const sectionId = (section: WishSection): string => `jaa-pf-sec-${section}`;

function WishCard({
  section,
  icon,
  tone,
  title,
  children,
}: {
  section: WishSection;
  icon: IconName;
  tone: HeadTone;
  title: string;
  children: ReactNode;
}): ReactNode {
  const headingId = `${sectionId(section)}-title`;
  return (
    <section
      id={sectionId(section)}
      className={`jaa-card jaa-pf-card jaa-pf-card--${tone}`}
      aria-labelledby={headingId}
    >
      <CardHead id={headingId} icon={icon} tone={tone} title={title} />
      {children}
    </section>
  );
}

/** A row of toggle chips (`aria-pressed`), with a visible group name. */
function ToggleGroup<V extends string>({
  label,
  options,
  isOn,
  onToggle,
  disabled,
  hideLabel = false,
}: {
  label: string;
  options: readonly { value: V; label: string }[];
  isOn: (value: V) => boolean;
  onToggle: (value: V) => void;
  disabled: boolean;
  hideLabel?: boolean;
}): ReactNode {
  const id = useId();
  return (
    <div className="jaa-pf-toggles-wrap">
      <p id={id} className={hideLabel ? 'jaa-visually-hidden' : 'jaa-label'}>
        {label}
      </p>
      <div className="jaa-pf-toggles" role="group" aria-labelledby={id}>
        {options.map((option) => {
          const on = isOn(option.value);
          return (
            <button
              key={option.value}
              type="button"
              className="jaa-chip jaa-pf-toggle"
              aria-pressed={on}
              disabled={disabled}
              onClick={() => onToggle(option.value)}
            >
              {on ? (
                <span className="jaa-pf-toggle__tick" aria-hidden="true">
                  ✓
                </span>
              ) : null}
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The reuse part of a quick answer: what the saved record had, else "use without asking". */
function commonOf(record: AnswerRecord | null): AnswerCommon {
  const now = Date.now();
  return {
    reusePermission: record?.reusePermission ?? 'always',
    expiresAt: record === null || isExpired(record, now) ? null : record.expiresAt,
  };
}

/** Saves quick answers; every save reloads the answers and the "still needed" list. */
function useQuickAnswers(): {
  save: (inputs: AnswerInput[], announcement: string) => Promise<boolean>;
  busy: boolean;
  error: unknown;
} {
  const put = useApiMutation('answerPut', { invalidate: AFTER_ANSWER_CHANGE });
  const save = async (inputs: AnswerInput[], announcement: string): Promise<boolean> => {
    for (const input of inputs) {
      const result = await put.run({ body: input });
      if (!result.ok) {
        announce('That was not saved.');
        return false;
      }
    }
    announce(announcement);
    return true;
  };
  return { save, busy: put.isPending, error: put.error };
}

function SaveProblem({ error }: { error: unknown }): ReactNode {
  return error === undefined ? null : (
    <p className="jaa-field-error" role="alert">
      <span aria-hidden="true">! </span>
      {errorMessage(error)}
    </p>
  );
}

// --- what job --------------------------------------------------------------------------------

export function TitlesCard({
  value,
  onChange,
  disabled,
  suggestions,
}: SectionProps & { suggestions: SuggestedTitles['titles'] | null }): ReactNode {
  const has = (title: string): boolean =>
    value.targetTitles.some((existing) => existing.toLowerCase() === title.toLowerCase());
  const ideas = (suggestions ?? []).filter((suggestion) => !has(suggestion.title));
  return (
    <WishCard section="titles" icon="briefcase" tone="violet" title="What job do you want?">
      <ChipsInput
        label="Job titles"
        values={value.targetTitles}
        onChange={(targetTitles) => onChange({ targetTitles })}
        placeholder="e.g. IT Support Engineer"
        maxLength={300}
        maxItems={MAX_TARGET_TITLES}
        disabled={disabled}
      />
      {ideas.length === 0 ? null : (
        <div className="jaa-pf-ideas-wrap">
          <p className="jaa-hint" id="jaa-pf-ideas">
            Ideas from your CV. Tap to add:
          </p>
          <ul className="jaa-pf-ideas" aria-labelledby="jaa-pf-ideas">
            {ideas.map((suggestion) => (
              <li key={suggestion.title}>
                <button
                  type="button"
                  className="jaa-chip jaa-pf-idea"
                  title={suggestion.reason}
                  disabled={disabled || value.targetTitles.length >= MAX_TARGET_TITLES}
                  onClick={() => {
                    onChange({ targetTitles: [...value.targetTitles, suggestion.title] });
                    announce(`Added ${suggestion.title}`);
                  }}
                >
                  <span aria-hidden="true">+</span>
                  <span className="jaa-visually-hidden">Add</span> {suggestion.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </WishCard>
  );
}

// --- where -----------------------------------------------------------------------------------

const COUNTRY_SELECT_ID = 'jaa-pf-place-country';

export function PlacesCard({ value, onChange, disabled }: SectionProps): ReactNode {
  const [country, setCountry] = useState('');
  const [city, setCity] = useState('');
  const [problem, setProblem] = useState<string | undefined>();

  const add = (): void => {
    if (country === '' || country === '-') {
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
      setProblem('That place is already in your list.');
      return;
    }
    if (value.locations.length >= MAX_TARGET_LOCATIONS) {
      setProblem(`You can add up to ${MAX_TARGET_LOCATIONS} places.`);
      return;
    }
    onChange({ locations: [...value.locations, { city: cityName, country }] });
    announce(`Added ${placeName({ country, city: cityName })}`);
    setCity('');
    setCountry('');
    setProblem(undefined);
  };

  return (
    <WishCard section="places" icon="home" tone="teal" title="Where do you want to work?">
      {value.locations.length === 0 ? (
        <p className="jaa-hint">Add at least one country. A city is optional.</p>
      ) : (
        <ul className="jaa-pf-chips" aria-label="Places you chose">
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
      <div className="jaa-pf-place-row">
        <Select
          id={COUNTRY_SELECT_ID}
          label="Country"
          value={country}
          onValueChange={(next) => {
            setCountry(next);
            setProblem(undefined);
          }}
          options={countryOptionsCommonFirst()}
          placeholder="Choose…"
          error={problem}
          disabled={disabled}
        />
        <Field
          label="City (optional)"
          value={city}
          onValueChange={setCity}
          maxLength={120}
          placeholder="e.g. Dubai"
          disabled={disabled}
        />
      </div>
      <div>
        <Button size="sm" variant="soft" icon="sparkle" disabled={disabled} onClick={add}>
          Add place
        </Button>
      </div>
    </WishCard>
  );
}

// --- how -------------------------------------------------------------------------------------

const MODE_OPTIONS = WORK_MODES.map((value) => ({ value, label: WORK_MODE_LABELS[value] }));
const TYPE_OPTIONS = EMPLOYMENT_TYPES.map((value) => ({ value, label: EMPLOYMENT_TYPE_LABELS[value] }));

function toggled<V extends string>(order: readonly V[], current: readonly V[], value: V): V[] {
  // Kept in the order of the option list, whatever the order of the taps.
  const on = !current.includes(value);
  return order.filter((candidate) => (candidate === value ? on : current.includes(candidate)));
}

export function WorkTypeCard({ value, onChange, disabled }: SectionProps): ReactNode {
  return (
    <WishCard section="worktype" icon="clock" tone="sky" title="How do you want to work?">
      <ToggleGroup
        label="Work style"
        options={MODE_OPTIONS}
        isOn={(mode) => value.workModes.includes(mode)}
        onToggle={(mode) => onChange({ workModes: toggled(WORK_MODES, value.workModes, mode) })}
        disabled={disabled}
      />
      <ToggleGroup
        label="Job type"
        options={TYPE_OPTIONS}
        isOn={(type) => value.employmentTypes.includes(type)}
        onToggle={(type) =>
          onChange({ employmentTypes: toggled(EMPLOYMENT_TYPES, value.employmentTypes, type) })
        }
        disabled={disabled}
      />
      <p className="jaa-hint">Pick all that are fine for you.</p>
    </WishCard>
  );
}

// --- salary ----------------------------------------------------------------------------------

const PERIOD_CHOICES: readonly { value: Extract<PayPeriod, 'month' | 'year'>; label: string }[] = [
  { value: 'month', label: 'Per month' },
  { value: 'year', label: 'Per year' },
];

export function SalaryCard({
  value,
  onChange,
  disabled,
  answers,
}: SectionProps & { answers: readonly AnswerRecord[] }): ReactNode {
  const market = value.market;
  const record =
    (market.country === null
      ? null
      : findRecord(answers, 'compensation.expected', { country: market.country })) ??
    findRecord(answers, 'compensation.expected', {});
  const money = record?.state === 'answered' ? (record.value?.money ?? null) : null;
  const guess =
    market.currency ??
    CURRENCY_OF_COUNTRY[value.locations[0]?.country ?? ''] ??
    COMMON_CURRENCIES[0] ??
    'USD';
  const [amount, setAmount] = useState(
    money === null ? '' : String(money.type === 'amount' ? money.amount : money.min),
  );
  const [currency, setCurrency] = useState(money?.currency ?? guess);
  const [period, setPeriod] = useState<PayPeriod>(money?.period ?? 'month');
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);
  const quick = useQuickAnswers();
  const basis = money?.basis ?? 'gross';
  const component = money?.component ?? 'total';
  const currencies = COMMON_CURRENCIES.includes(currency)
    ? COMMON_CURRENCIES
    : [currency, ...COMMON_CURRENCIES];

  const save = async (): Promise<void> => {
    const number = Number(amount.trim());
    if (amount.trim() === '' || !Number.isFinite(number) || number <= 0) {
      setError('Enter the amount as a number, like 15000.');
      return;
    }
    if (!CURRENCY_CODE.test(currency)) {
      setError('Choose the currency.');
      return;
    }
    setError(undefined);
    const ok = await quick.save(
      [
        {
          key: 'compensation.expected',
          scope: record?.scope ?? {},
          state: 'answered',
          value: {
            money: { type: 'amount', amount: number, currency, period, basis, component },
            allowPeriodConversion: record?.value?.allowPeriodConversion ?? false,
          },
          ...commonOf(record),
        },
      ],
      'Expected salary saved',
    );
    setSaved(ok);
    // A figure in another currency than the default one would not count; the default follows it.
    if (ok && market.currency !== null && market.currency !== currency) {
      onChange({ market: { ...market, currency } });
    }
  };

  return (
    <WishCard section="pay" icon="star" tone="amber" title="Expected salary">
      <div className="jaa-pf-pay-row">
        <Field
          label="Amount"
          type="number"
          inputMode="decimal"
          min={0}
          step="any"
          value={amount}
          onValueChange={(next) => {
            setAmount(next);
            setSaved(false);
          }}
          placeholder="e.g. 15000"
          error={error}
          disabled={disabled}
        />
        <Select
          label="Currency"
          value={currency}
          onValueChange={(next) => {
            setCurrency(next);
            setSaved(false);
          }}
          options={currencies.map((code) => ({ value: code, label: code }))}
          disabled={disabled}
        />
      </div>
      <ToggleGroup
        label="How often"
        hideLabel
        options={PERIOD_CHOICES}
        isOn={(choice) => period === choice}
        onToggle={(choice) => {
          setPeriod(choice);
          setSaved(false);
        }}
        disabled={disabled}
      />
      <p className="jaa-hint">
        Counted as {PAY_BASIS_LABELS[basis]}, {PAY_COMPONENT_LABELS[component]}. You can change this in More
        options.
      </p>
      {record !== null && !saved ? <p className="jaa-hint">Saved: {describeAnswer(record)}</p> : null}
      <SaveProblem error={quick.error} />
      <div className="jaa-row">
        <Button size="sm" variant="primary" busy={quick.busy} disabled={disabled} onClick={() => void save()}>
          Save salary
        </Button>
        {saved ? (
          <span className="jaa-pf-saved" role="status">
            <span aria-hidden="true">✓ </span>
            Saved {amount.trim() === '' ? '' : formatMoney(Number(amount), currency)}
          </span>
        ) : null}
      </div>
    </WishCard>
  );
}

// --- notice period ---------------------------------------------------------------------------

const NOTICE_CHOICES: readonly { value: string; days: number; label: string }[] = [
  { value: '0', days: 0, label: 'Immediate' },
  { value: '15', days: 15, label: '15 days' },
  { value: '30', days: 30, label: '1 month' },
  { value: '60', days: 60, label: '2 months' },
  { value: '90', days: 90, label: '3 months' },
];

export function NoticeCard({
  answers,
  disabled,
}: {
  answers: readonly AnswerRecord[];
  disabled: boolean;
}): ReactNode {
  const record = findRecord(answers, 'notice_period');
  const start = findRecord(answers, 'earliest_start');
  const days = record?.state === 'answered' ? (record.value?.days ?? null) : null;
  const quick = useQuickAnswers();
  const custom = record !== null && !NOTICE_CHOICES.some((choice) => choice.days === days);

  const choose = async (choice: (typeof NOTICE_CHOICES)[number]): Promise<void> => {
    const inputs: AnswerInput[] = [
      {
        key: 'notice_period',
        scope: {},
        state: 'answered',
        value: { days: choice.days },
        ...commonOf(record),
      },
    ];
    // "When can you start?" follows the notice period unless it was answered already.
    if (start === null) {
      inputs.push({
        key: 'earliest_start',
        scope: {},
        state: 'answered',
        value: { afterNoticePeriod: true },
        ...commonOf(null),
      });
    }
    await quick.save(inputs, `Notice period: ${choice.label}`);
  };

  return (
    <WishCard section="notice" icon="clock" tone="violet" title="When can you start?">
      <ToggleGroup
        label="Notice period"
        options={NOTICE_CHOICES}
        isOn={(choice) => days !== null && String(days) === choice}
        onToggle={(choice) => {
          const picked = NOTICE_CHOICES.find((option) => option.value === choice);
          if (picked !== undefined) void choose(picked);
        }}
        disabled={disabled || quick.busy}
      />
      {custom ? <p className="jaa-hint">Saved: {describeAnswer(record)}</p> : null}
      {start !== null &&
      start.state === 'answered' &&
      start.value !== null &&
      'afterNoticePeriod' in start.value ? (
        <p className="jaa-hint">You can start when your notice ends. Change this under More options.</p>
      ) : null}
      <SaveProblem error={quick.error} />
    </WishCard>
  );
}

// --- moving ----------------------------------------------------------------------------------

const MOVE_CHOICES: readonly { value: Extract<TriState, 'yes' | 'no' | 'conditional'>; label: string }[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
  { value: 'conditional', label: 'Maybe' },
];

const YES_NO: readonly { value: 'yes' | 'no'; label: string }[] = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

export interface Place {
  country: string;
  city: string | null;
}

export function MoveCard({
  value,
  onChange,
  disabled,
  answers,
  destinations,
}: SectionProps & { answers: readonly AnswerRecord[]; destinations: readonly Place[] }): ReactNode {
  const willing = value.relocation.willing;
  const open = willing === 'yes' || willing === 'conditional';
  const quick = useQuickAnswers();
  return (
    <WishCard section="move" icon="send" tone="teal" title="Would you move for a job?">
      <ToggleGroup
        label="Would you move to another city or country?"
        hideLabel
        options={MOVE_CHOICES}
        isOn={(choice) => willing === choice}
        onToggle={(choice) => onChange({ relocation: { willing: choice } })}
        disabled={disabled}
      />
      {willing === 'prefer_not_to_say' ? <p className="jaa-hint">Saved: prefer not to say.</p> : null}
      {open && destinations.length > 0 ? (
        <div className="jaa-pf-sub">
          {destinations.map((place) => {
            const name = placeName(place);
            const record = findRecord(answers, 'relocation', {
              country: place.country,
              city: place.city ?? undefined,
            });
            const answer = record?.state === 'answered' ? (record.value?.answer ?? null) : null;
            return (
              <ToggleGroup
                key={`${place.country}:${place.city ?? ''}`}
                label={`Move to ${name}?`}
                options={YES_NO}
                isOn={(choice) => answer === choice}
                onToggle={(choice) =>
                  void quick.save(
                    [
                      {
                        key: 'relocation',
                        scope:
                          place.city === null
                            ? { country: place.country }
                            : { country: place.country, city: place.city },
                        state: 'answered',
                        value: { answer: choice, conditions: null },
                        ...commonOf(record),
                      },
                    ],
                    `Moving to ${name}: ${choice === 'yes' ? 'yes' : 'no'}`,
                  )
                }
                disabled={disabled || quick.busy}
              />
            );
          })}
          <p className="jaa-hint">For “it depends”, use More options.</p>
        </div>
      ) : null}
      <SaveProblem error={quick.error} />
    </WishCard>
  );
}

// --- right to work ---------------------------------------------------------------------------

type RightsChoice = 'yes' | 'visa' | 'unsure';

const RIGHTS_CHOICES: readonly { value: RightsChoice; label: string }[] = [
  { value: 'yes', label: 'Yes, I can' },
  { value: 'visa', label: 'I need a visa' },
  { value: 'unsure', label: 'Not sure' },
];

/** The quick choice that the two saved answers stand for, or null when they say something else. */
export function rightsChoiceOf(
  authorization: AnswerRecord | null,
  sponsorship: AnswerRecord | null,
): RightsChoice | null {
  const answerOf = (record: AnswerRecord | null): string | null => {
    if (record === null) return null;
    if (record.state !== 'answered') return record.state;
    const value = record.value as { answer?: string } | null;
    return value?.answer ?? null;
  };
  const auth = answerOf(authorization);
  const sponsor = answerOf(sponsorship);
  if (auth === 'yes' && sponsor === 'no') return 'yes';
  if (auth === 'no' && sponsor === 'yes') return 'visa';
  if (auth === 'unknown' && sponsor === 'unknown') return 'unsure';
  return null;
}

/** The two answers ("allowed to work", "needs a sponsor") one quick choice saves. */
export function rightsInputs(
  country: string,
  choice: RightsChoice,
  authorization: AnswerRecord | null,
  sponsorship: AnswerRecord | null,
): AnswerInput[] {
  if (choice === 'unsure') {
    return [
      {
        key: 'work_authorization',
        scope: { country },
        state: 'unknown',
        value: null,
        ...commonOf(authorization),
      },
      {
        key: 'sponsorship_required',
        scope: { country },
        state: 'unknown',
        value: null,
        ...commonOf(sponsorship),
      },
    ];
  }
  const allowed = choice === 'yes';
  return [
    {
      key: 'work_authorization',
      scope: { country },
      state: 'answered',
      value: { answer: allowed ? 'yes' : 'no', detail: null },
      ...commonOf(authorization),
    },
    {
      key: 'sponsorship_required',
      scope: { country },
      state: 'answered',
      value: { answer: allowed ? 'no' : 'yes' },
      ...commonOf(sponsorship),
    },
  ];
}

export function RightsCard({
  countries,
  answers,
  disabled,
}: {
  countries: readonly string[];
  answers: readonly AnswerRecord[];
  disabled: boolean;
}): ReactNode {
  const quick = useQuickAnswers();
  return (
    <WishCard section="rights" icon="shield" tone="sky" title="Can you work there?">
      {countries.length === 0 ? (
        <p className="jaa-hint">Add a place above first. Then we ask about it here.</p>
      ) : (
        countries.map((country) => {
          const name = countryName(country);
          const authorization = findRecord(answers, 'work_authorization', { country });
          const sponsorship = findRecord(answers, 'sponsorship_required', { country });
          const current = rightsChoiceOf(authorization, sponsorship);
          const other = current === null && (authorization !== null || sponsorship !== null);
          return (
            <div key={country} className="jaa-pf-rights">
              <ToggleGroup
                label={`Can you work in ${name}?`}
                options={RIGHTS_CHOICES}
                isOn={(choice) => current === choice}
                onToggle={(choice) =>
                  void quick.save(
                    rightsInputs(country, choice, authorization, sponsorship),
                    `${name}: ${RIGHTS_CHOICES.find((option) => option.value === choice)?.label ?? ''}`,
                  )
                }
                disabled={disabled || quick.busy}
              />
              {other ? <p className="jaa-hint">Saved with details under More options.</p> : null}
            </div>
          );
        })
      )}
      <SaveProblem error={quick.error} />
    </WishCard>
  );
}
