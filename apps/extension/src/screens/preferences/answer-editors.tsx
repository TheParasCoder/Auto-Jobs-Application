// One editor per verified answer of the questionnaire. Each holds its own form state, validates on
// Save and hands the `answerPut` body to the shared AnswerCard.
import { useState, type ReactNode } from 'react';
import type { AnswerInput, AnswerRecord, AnswerRecordOf } from '@jaa/contracts';
import { ANSWER_STATES, type AnswerState, type TriState } from '@jaa/contracts/enums';
import { Button, Field, Select } from '../../components';
import { formatMonths } from '../../lib/format';
import { AnswerCard } from './answer-card';
import {
  describeAnswer,
  durationDraft,
  findRecord,
  MAX_NOTICE_DAYS,
  moneyDraft,
  parseDuration,
  parseMoneyDraft,
  recordsOf,
  stateOfTriChoice,
  triChoiceOf,
  type AnswerCommon,
  type DurationDraft,
  type MoneyErrors,
} from './answers';
import { FiveStateChoice, RadioGroup } from './choice';
import { countryName, countryOptions, placeName } from './countries';
import { ANSWER_STATE_LABELS } from './labels';
import { MoneyForm } from './money-form';

const STATE_OPTIONS = ANSWER_STATES.map((value) => ({ value, label: ANSWER_STATE_LABELS[value] }));

function StateChoice({
  subject,
  value,
  onChange,
  disabled,
}: {
  subject: string;
  value: AnswerState;
  onChange: (value: AnswerState) => void;
  disabled: boolean;
}): ReactNode {
  return (
    <RadioGroup
      legend={`${subject}: your answer`}
      value={value}
      options={STATE_OPTIONS}
      onChange={onChange}
      disabled={disabled}
    />
  );
}

function DurationFields({
  subject,
  draft,
  onChange,
  error,
  disabled,
}: {
  subject: string;
  draft: DurationDraft;
  onChange: (draft: DurationDraft) => void;
  error: string | undefined;
  disabled: boolean;
}): ReactNode {
  return (
    <div className="jaa-pf-duration">
      <Field
        label={`${subject}: years`}
        type="number"
        inputMode="numeric"
        min={0}
        max={80}
        step={1}
        value={draft.years}
        onValueChange={(years) => onChange({ ...draft, years })}
        suffix="years"
        disabled={disabled}
      />
      <Field
        label={`${subject}: months`}
        type="number"
        inputMode="numeric"
        min={0}
        max={11}
        step={1}
        value={draft.months}
        onValueChange={(months) => onChange({ ...draft, months })}
        suffix="months"
        error={error}
        disabled={disabled}
      />
    </div>
  );
}

interface EditorBase {
  disabled: boolean;
}

// --- total experience ------------------------------------------------------------------------

export function TotalExperienceCard({
  record,
  suggestedMonths,
  disabled,
}: EditorBase & {
  record: AnswerRecordOf<'experience.total'> | null;
  /** The suggestion computed from the CV; never used unless the candidate takes it. */
  suggestedMonths: number | null;
}): ReactNode {
  const [state, setState] = useState<AnswerState>(record?.state ?? 'answered');
  const [draft, setDraft] = useState(() => durationDraft(record?.value?.months));
  const [error, setError] = useState<string | undefined>();

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (state !== 'answered') {
      return { key: 'experience.total', scope: {}, state, value: null, ...common };
    }
    const parsed = parseDuration(draft);
    if ('error' in parsed) {
      setError(parsed.error);
      return null;
    }
    setError(undefined);
    return { key: 'experience.total', scope: {}, state, value: { months: parsed.months }, ...common };
  };

  return (
    <AnswerCard
      title="Total experience"
      subject="total experience"
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <p className="jaa-hint">Used for matching and for forms that ask about your experience.</p>
      <StateChoice subject="Total experience" value={state} onChange={setState} disabled={disabled} />
      {state === 'answered' ? (
        <>
          <DurationFields
            subject="Total experience"
            draft={draft}
            onChange={setDraft}
            error={error}
            disabled={disabled}
          />
          {suggestedMonths === null ? null : (
            <div className="jaa-row">
              <span className="jaa-hint">Suggested from your CV: {formatMonths(suggestedMonths)}.</span>
              <Button size="sm" disabled={disabled} onClick={() => setDraft(durationDraft(suggestedMonths))}>
                Use the CV suggestion
              </Button>
            </div>
          )}
        </>
      ) : null}
    </AnswerCard>
  );
}

// --- per-skill experience --------------------------------------------------------------------

export interface SkillChoice {
  skillId: string;
  label: string;
}

function SkillExperienceCard({
  skill,
  record,
  disabled,
}: EditorBase & { skill: SkillChoice; record: AnswerRecordOf<'experience.skill'> | null }): ReactNode {
  const [draft, setDraft] = useState(() => durationDraft(record?.value?.months));
  const [error, setError] = useState<string | undefined>();
  const subject = `${skill.label} experience`;

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    const parsed = parseDuration(draft);
    if ('error' in parsed) {
      setError(parsed.error);
      return null;
    }
    setError(undefined);
    return {
      key: 'experience.skill',
      scope: { skillId: skill.skillId },
      state: 'answered',
      value: { months: parsed.months },
      ...common,
    };
  };

  return (
    <AnswerCard
      title={subject}
      subject={subject}
      record={record}
      optional
      disabled={disabled}
      buildInput={buildInput}
    >
      <DurationFields subject={subject} draft={draft} onChange={setDraft} error={error} disabled={disabled} />
    </AnswerCard>
  );
}

export function SkillExperienceSection({
  answers,
  skills,
  disabled,
}: EditorBase & { answers: readonly AnswerRecord[]; skills: readonly SkillChoice[] }): ReactNode {
  const [added, setAdded] = useState<string[]>([]);
  const [choice, setChoice] = useState('');
  const records = recordsOf(answers, 'experience.skill');
  const labelOf = (skillId: string): string =>
    skills.find((skill) => skill.skillId === skillId)?.label ?? skillId.replace(/^custom:/, '');
  const shownIds = [
    ...records.map((record) => record.scope.skillId),
    ...added.filter((skillId) => !records.some((record) => record.scope.skillId === skillId)),
  ];
  const available = skills.filter((skill) => !shownIds.includes(skill.skillId));

  return (
    <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-skill-experience">
      <h4 id="jaa-pf-skill-experience">Experience per skill (optional)</h4>
      <p className="jaa-hint">For forms that ask &quot;years with X&quot;. We never guess this.</p>
      {shownIds.map((skillId) => (
        <SkillExperienceCard
          key={skillId}
          skill={{ skillId, label: labelOf(skillId) }}
          record={records.find((record) => record.scope.skillId === skillId) ?? null}
          disabled={disabled}
        />
      ))}
      {skills.length === 0 ? (
        <p className="jaa-hint">Your skills from step 2 show up here.</p>
      ) : available.length === 0 ? (
        <p className="jaa-hint">All your skills are listed above.</p>
      ) : (
        <div className="jaa-pf-add">
          <Select
            label="Skill"
            value={choice}
            onValueChange={setChoice}
            options={available.map((skill) => ({ value: skill.skillId, label: skill.label }))}
            placeholder="Choose a skill…"
            disabled={disabled}
          />
          <Button
            size="sm"
            disabled={disabled || choice === ''}
            onClick={() => {
              setAdded([...added, choice]);
              setChoice('');
            }}
          >
            Add
          </Button>
        </div>
      )}
    </section>
  );
}

// --- compensation ----------------------------------------------------------------------------

type CompensationKey = 'compensation.expected' | 'compensation.current';

function CompensationEditor({
  answerKey,
  title,
  country,
  record,
  defaultCurrency,
  optional,
  disabled,
}: EditorBase & {
  answerKey: CompensationKey;
  title: string;
  /** '' = every country. */
  country: string;
  record: AnswerRecordOf<CompensationKey> | null;
  defaultCurrency: string | null;
  optional: boolean;
}): ReactNode {
  const [state, setState] = useState<AnswerState>(record?.state ?? 'answered');
  const [draft, setDraft] = useState(() => moneyDraft(record?.value ?? null, defaultCurrency));
  const [errors, setErrors] = useState<MoneyErrors>({});
  const scope = country === '' ? {} : { country };

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (state !== 'answered') return { key: answerKey, scope, state, value: null, ...common };
    const parsed = parseMoneyDraft(draft);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      return null;
    }
    setErrors({});
    return { key: answerKey, scope, state, value: parsed.value, ...common };
  };

  return (
    <AnswerCard
      title={country === '' ? title : `${title} for ${countryName(country)}`}
      subject={title.toLowerCase()}
      record={record}
      optional={optional}
      disabled={disabled}
      buildInput={buildInput}
    >
      <StateChoice subject={title} value={state} onChange={setState} disabled={disabled} />
      {state === 'answered' ? (
        <MoneyForm subject={title} draft={draft} onChange={setDraft} errors={errors} disabled={disabled} />
      ) : null}
    </AnswerCard>
  );
}

export function CompensationSection({
  answerKey,
  title,
  description,
  answers,
  market,
  optional = false,
  disabled,
}: EditorBase & {
  answerKey: CompensationKey;
  title: string;
  description: string;
  answers: readonly AnswerRecord[];
  market: { country: string | null; currency: string | null };
  optional?: boolean;
}): ReactNode {
  const records = recordsOf(answers, answerKey);
  // Start on the record the questionnaire looks at: the default market first, then "every country".
  const [country, setCountry] = useState<string>(() => {
    if (market.country !== null && findRecord(answers, answerKey, { country: market.country }) !== null) {
      return market.country;
    }
    if (findRecord(answers, answerKey, {}) !== null) return '';
    return market.country ?? '';
  });
  const record = findRecord(answers, answerKey, country === '' ? {} : { country });
  const others = records.filter((other) => other.id !== record?.id);
  const headingId = `jaa-pf-${answerKey.replace('.', '-')}`;

  return (
    <section className="jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <h4 id={headingId}>
        {title}
        {optional ? ' (optional)' : ''}
      </h4>
      <p className="jaa-hint">{description}</p>
      <Select
        label={`${title} applies to`}
        value={country}
        onValueChange={setCountry}
        options={[{ value: '', label: 'Every country' }, ...countryOptions()]}
        hint="We never convert between currencies."
        disabled={disabled}
      />
      <CompensationEditor
        key={country}
        answerKey={answerKey}
        title={title}
        country={country}
        record={record}
        defaultCurrency={market.currency}
        optional={optional}
        disabled={disabled}
      />
      {others.length === 0 ? null : (
        <div>
          <p className="jaa-hint">Also saved (pick the country above to change it):</p>
          <ul className="jaa-pf-list">
            {others.map((other) => (
              <li key={other.id}>
                {other.scope.country === undefined ? 'Every country' : countryName(other.scope.country)}:{' '}
                {describeAnswer(other)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// --- notice period and earliest start --------------------------------------------------------

export function NoticePeriodCard({
  record,
  disabled,
}: EditorBase & { record: AnswerRecordOf<'notice_period'> | null }): ReactNode {
  const [state, setState] = useState<AnswerState>(record?.state ?? 'answered');
  const [days, setDays] = useState(
    record?.value === null || record === null ? '' : String(record.value.days),
  );
  const [error, setError] = useState<string | undefined>();

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (state !== 'answered') return { key: 'notice_period', scope: {}, state, value: null, ...common };
    const value = Number(days.trim());
    if (!/^\d{1,3}$/.test(days.trim()) || value > MAX_NOTICE_DAYS) {
      setError(`Enter the notice period in whole days (0 to ${MAX_NOTICE_DAYS}).`);
      return null;
    }
    setError(undefined);
    return { key: 'notice_period', scope: {}, state, value: { days: value }, ...common };
  };

  return (
    <AnswerCard
      title="Notice period"
      subject="notice period"
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <StateChoice subject="Notice period" value={state} onChange={setState} disabled={disabled} />
      {state === 'answered' ? (
        <Field
          label="Notice period"
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_NOTICE_DAYS}
          step={1}
          value={days}
          onValueChange={setDays}
          suffix="days"
          hint="Enter 0 if you can start immediately."
          error={error}
          disabled={disabled}
          required
        />
      ) : null}
    </AnswerCard>
  );
}

type StartMode = 'date' | 'after_notice';

const START_OPTIONS = [
  { value: 'date' as const, label: 'On a specific date' },
  { value: 'after_notice' as const, label: 'When my notice period ends' },
];

export function EarliestStartCard({
  record,
  disabled,
}: EditorBase & { record: AnswerRecordOf<'earliest_start'> | null }): ReactNode {
  const saved = record?.value ?? null;
  const [state, setState] = useState<AnswerState>(record?.state ?? 'answered');
  const [mode, setMode] = useState<StartMode | null>(
    saved === null ? null : 'date' in saved ? 'date' : 'after_notice',
  );
  const [date, setDate] = useState(saved !== null && 'date' in saved ? saved.date : '');
  const [error, setError] = useState<{ mode?: string; date?: string }>({});

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (state !== 'answered') return { key: 'earliest_start', scope: {}, state, value: null, ...common };
    if (mode === null) {
      setError({ mode: 'Choose one of the two options.' });
      return null;
    }
    if (mode === 'after_notice') {
      setError({});
      return { key: 'earliest_start', scope: {}, state, value: { afterNoticePeriod: true }, ...common };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setError({ date: 'Choose the date.' });
      return null;
    }
    setError({});
    return { key: 'earliest_start', scope: {}, state, value: { date }, ...common };
  };

  return (
    <AnswerCard
      title="Earliest start"
      subject="earliest start"
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <StateChoice subject="Earliest start" value={state} onChange={setState} disabled={disabled} />
      {state === 'answered' ? (
        <>
          <RadioGroup
            legend="When could you start?"
            value={mode}
            options={START_OPTIONS}
            onChange={setMode}
            error={error.mode}
            disabled={disabled}
            required
          />
          {mode === 'date' ? (
            <Field
              label="Earliest start date"
              type="date"
              value={date}
              onValueChange={setDate}
              error={error.date}
              disabled={disabled}
              required
            />
          ) : null}
        </>
      ) : null}
    </AnswerCard>
  );
}

// --- relocation ------------------------------------------------------------------------------

export interface Destination {
  country: string;
  city: string | null;
}

export const destinationKey = (destination: Destination): string =>
  `${destination.country}:${(destination.city ?? '').toLowerCase()}`;

export function RelocationCard({
  destination,
  record,
  disabled,
}: EditorBase & { destination: Destination; record: AnswerRecordOf<'relocation'> | null }): ReactNode {
  const place = placeName(destination);
  const [choice, setChoice] = useState<TriState | null>(triChoiceOf(record));
  const [conditions, setConditions] = useState(record?.value?.conditions ?? '');
  const [error, setError] = useState<{ choice?: string; conditions?: string }>({});

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (choice === null) {
      setError({ choice: 'Choose one of the options.' });
      return null;
    }
    const scope =
      destination.city === null
        ? { country: destination.country }
        : { country: destination.country, city: destination.city };
    const state = stateOfTriChoice(choice);
    if (state !== 'answered') {
      setError({});
      return { key: 'relocation', scope, state, value: null, ...common };
    }
    const text = conditions.trim();
    if (choice === 'conditional' && text === '') {
      setError({ conditions: 'Say what it depends on.' });
      return null;
    }
    setError({});
    return {
      key: 'relocation',
      scope,
      state,
      value: { answer: choice, conditions: choice === 'no' || text === '' ? null : text },
      ...common,
    };
  };

  return (
    <AnswerCard
      title={`Moving to ${place}`}
      subject={`moving to ${place}`}
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <FiveStateChoice
        legend={`Would you move to ${place}?`}
        value={choice}
        onChange={setChoice}
        error={error.choice}
        hint={
          destination.city === null
            ? 'This is for the whole country. Add a city as its own place.'
            : undefined
        }
        disabled={disabled}
      />
      {choice === 'yes' || choice === 'conditional' ? (
        <Field
          label={`What it depends on (${place})`}
          value={conditions}
          onValueChange={setConditions}
          multiline
          maxLength={500}
          hint={
            choice === 'conditional'
              ? 'Needed for "It depends". You check it for each job.'
              : 'Optional, like "with moving help".'
          }
          error={error.conditions}
          required={choice === 'conditional'}
          disabled={disabled}
        />
      ) : null}
    </AnswerCard>
  );
}

// --- work authorization and sponsorship ------------------------------------------------------

export function WorkAuthorizationCard({
  country,
  record,
  disabled,
}: EditorBase & { country: string; record: AnswerRecordOf<'work_authorization'> | null }): ReactNode {
  const name = countryName(country);
  const [choice, setChoice] = useState<TriState | null>(triChoiceOf(record));
  const [detail, setDetail] = useState(record?.value?.detail ?? '');
  const [error, setError] = useState<string | undefined>();

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (choice === null) {
      setError('Choose one of the options.');
      return null;
    }
    setError(undefined);
    const state = stateOfTriChoice(choice);
    const text = detail.trim();
    return {
      key: 'work_authorization',
      scope: { country },
      state,
      value: state === 'answered' ? { answer: choice, detail: text === '' ? null : text } : null,
      ...common,
    };
  };

  return (
    <AnswerCard
      title={`Allowed to work in ${name}`}
      subject={`right to work in ${name}`}
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <FiveStateChoice
        legend={`Are you authorized to work in ${name}?`}
        value={choice}
        onChange={setChoice}
        error={error}
        disabled={disabled}
      />
      {choice === 'yes' || choice === 'no' || choice === 'conditional' ? (
        <Field
          label={`Details for ${name} (optional)`}
          value={detail}
          onValueChange={setDetail}
          maxLength={500}
          hint="For example: citizen, resident, or your visa type."
          disabled={disabled}
        />
      ) : null}
    </AnswerCard>
  );
}

export function SponsorshipCard({
  country,
  record,
  disabled,
}: EditorBase & { country: string; record: AnswerRecordOf<'sponsorship_required'> | null }): ReactNode {
  const name = countryName(country);
  const [choice, setChoice] = useState<TriState | null>(triChoiceOf(record));
  const [error, setError] = useState<string | undefined>();

  const buildInput = (common: AnswerCommon): AnswerInput | null => {
    if (choice === null) {
      setError('Choose one of the options.');
      return null;
    }
    setError(undefined);
    const state = stateOfTriChoice(choice);
    return {
      key: 'sponsorship_required',
      scope: { country },
      state,
      value: state === 'answered' ? { answer: choice } : null,
      ...common,
    };
  };

  return (
    <AnswerCard
      title={`Visa sponsor for ${name}`}
      subject={`visa sponsor need for ${name}`}
      record={record}
      disabled={disabled}
      buildInput={buildInput}
    >
      <FiveStateChoice
        legend={`Do you need a visa sponsor to work in ${name}?`}
        value={choice}
        onChange={setChoice}
        error={error}
        disabled={disabled}
      />
    </AnswerCard>
  );
}
