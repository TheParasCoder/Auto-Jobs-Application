import { useState, type ReactNode } from 'react';
import type {
  AnswerRecord,
  Preferences,
  PreferencesDocument,
  ProfileState,
  QuestionnaireStatus,
  SuggestedTitles,
} from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  ErrorState,
  errorMessage,
  Field,
  Select,
  Skeleton,
  TabPanel,
  Tabs,
} from '../../components';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { setQueryData, type QueryResult } from '../../state/query';
import { useShell } from '../../state/shell';
import {
  CompensationSection,
  destinationKey,
  EarliestStartCard,
  NoticePeriodCard,
  RelocationCard,
  SkillExperienceSection,
  SponsorshipCard,
  TotalExperienceCard,
  WorkAuthorizationCard,
  type Destination,
  type SkillChoice,
} from './answer-editors';
import { findRecord, recordsOf } from './answers';
import { countryName, countryOptions, placeName } from './countries';
import { questionnaireItemText, TAB_LABELS, type QuestionnaireTab } from './labels';
import {
  LocationsSection,
  MarketSection,
  RelocationWillingness,
  RulesSection,
  TitlesSection,
  validatePreferences,
  WorkSection,
} from './sections';
import './preferences.css';

const TAB_PREFIX = 'jaa-pf';
const TABS = (['targets', 'answers', 'rights', 'rules'] as const).map((id) => ({
  id,
  label: TAB_LABELS[id],
}));

/**
 * Preferences and answers: the questionnaire that must be complete before any search or application
 * work. The app shell (src/sidepanel/App.tsx) imports `PreferencesScreen` from this path.
 */
export function PreferencesScreen(): ReactNode {
  const { online } = useShell();
  const preferences = useApiQuery('preferencesGet');
  const answers = useApiQuery('answersList');
  const questionnaire = useApiQuery('questionnaireGet');
  const profile = useApiQuery('profileGet');
  const suggestions = useApiQuery('profileSuggestedTitles');

  let body: ReactNode;
  if (preferences.data === undefined || answers.data === undefined) {
    const failed = preferences.status === 'error' ? preferences : answers.status === 'error' ? answers : null;
    body =
      failed === null ? (
        <Skeleton lines={6} label="Loading your preferences and answers" />
      ) : (
        <ErrorState
          error={failed.error}
          title="Your preferences could not be loaded"
          onRetry={() => {
            preferences.refetch();
            answers.refetch();
          }}
          retryDisabled={!online}
        />
      );
  } else {
    body = (
      <Questionnaire
        stored={preferences.data}
        answers={answers.data.items}
        questionnaire={questionnaire}
        profile={profile.data ?? null}
        suggestions={suggestions.data?.titles ?? null}
      />
    );
  }

  return (
    <div className="jaa-stack">
      <h2>Preferences and answers</h2>
      <p className="jaa-hint">
        Tell us what you are looking for and answer the common application questions once. Nothing is guessed:
        anything you leave open stays open.
      </p>
      {body}
    </div>
  );
}

interface QuestionnaireProps {
  stored: PreferencesDocument;
  answers: readonly AnswerRecord[];
  questionnaire: QueryResult<QuestionnaireStatus>;
  profile: ProfileState | null;
  suggestions: SuggestedTitles['titles'] | null;
}

function Questionnaire({
  stored,
  answers,
  questionnaire,
  profile,
  suggestions,
}: QuestionnaireProps): ReactNode {
  const { me, online, refreshMe, navigate } = useShell();
  const [tab, setTab] = useState<QuestionnaireTab>('targets');
  // null: showing what the server has. Any edit makes a working copy that "Save preferences" sends.
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const working = draft ?? stored.data;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(stored.data);
  const problems = validatePreferences(working);
  const disabled = !online;

  const save = useApiMutation('preferencesPut', {
    invalidate: [queryKey('questionnaireGet')],
    onSuccess: (saved) => {
      setQueryData(queryKey('preferencesGet', {}), saved);
      setDraft(null);
      setShowProblems(false);
      announce('Preferences saved');
    },
  });
  const complete = useApiMutation('questionnaireComplete', {
    onSuccess: (status) => {
      setQueryData(queryKey('questionnaireGet', {}), status);
      refreshMe();
      announce('Questionnaire complete');
    },
  });

  const change = (patch: Partial<Preferences>): void => {
    setDraft({ ...working, ...patch });
    save.reset();
  };

  const savePreferences = async (): Promise<void> => {
    if (problems.length > 0) {
      setShowProblems(true);
      announce('Preferences were not saved. Check the messages next to the Save button.');
      return;
    }
    const result = await save.run({
      body: { data: working, expectedVersion: stored.version === 0 ? null : stored.version },
    });
    if (!result.ok) announce('Preferences could not be saved');
  };

  const section = { value: working, onChange: change, disabled };
  const profileData = profile?.approved?.data ?? profile?.draft?.data ?? null;
  const skills: SkillChoice[] = (profileData?.skills ?? []).map(({ skillId, label }) => ({ skillId, label }));
  const home = profileData?.contact.location.value ?? null;

  return (
    <>
      <RequiredList
        status={questionnaire}
        dirty={dirty}
        done={me.onboarding.questionnaireComplete}
        onOpenTab={(next) => {
          setTab(next);
          // Every tab is always in the page, so the focus can follow the jump at once.
          document.getElementById(`${TAB_PREFIX}-tab-${next}`)?.focus();
        }}
      />

      <div className="jaa-pf-tabs">
        <Tabs
          label="Questionnaire sections"
          tabs={TABS}
          activeId={tab}
          onChange={setTab}
          idPrefix={TAB_PREFIX}
        />
      </div>
      <TabPanel idPrefix={TAB_PREFIX} tabId={tab}>
        <div className="jaa-stack">
          {tab === 'targets' ? (
            <>
              <TitlesSection {...section} suggestions={suggestions} />
              <LocationsSection {...section} />
              <WorkSection {...section} />
              <RelocationSection {...section} answers={answers} home={home} />
            </>
          ) : null}
          {tab === 'answers' ? (
            <>
              <TotalExperienceCard
                record={findRecord(answers, 'experience.total')}
                suggestedMonths={profileData?.experience.suggestedTotalMonths ?? null}
                disabled={disabled}
              />
              <SkillExperienceSection answers={answers} skills={skills} disabled={disabled} />
              <MarketSection {...section} />
              <CompensationSection
                answerKey="compensation.expected"
                title="Expected pay"
                description="The pay you expect, as one amount or a range, with every unit stated. A form is only answered from it when the currency, gross/net and base/total match."
                answers={answers}
                market={working.market}
                disabled={disabled}
              />
              <CompensationSection
                answerKey="compensation.current"
                title="Current pay"
                description="Optional. Leave it unanswered, or choose “Prefer not to say” to have it withheld. It is never estimated."
                answers={answers}
                market={working.market}
                optional
                disabled={disabled}
              />
              <NoticePeriodCard record={findRecord(answers, 'notice_period')} disabled={disabled} />
              <EarliestStartCard record={findRecord(answers, 'earliest_start')} disabled={disabled} />
            </>
          ) : null}
          {tab === 'rights' ? (
            <WorkRightsSection working={working} answers={answers} disabled={disabled} />
          ) : null}
          {tab === 'rules' ? <RulesSection {...section} /> : null}
        </div>
      </TabPanel>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-save">
        <h3 id="jaa-pf-save">Save preferences</h3>
        <p className="jaa-hint">
          Job targets, default market and search rules are saved together here. Each answer card has its own
          Save button.
        </p>
        {showProblems && problems.length > 0 ? (
          <ul className="jaa-pf-list jaa-field-error" role="alert">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        ) : null}
        {save.error === undefined ? null : (
          <Banner tone="danger" title="Preferences were not saved">
            {errorMessage(save.error)}
          </Banner>
        )}
        <div className="jaa-row">
          <Button
            variant="primary"
            busy={save.isPending}
            disabled={disabled || !dirty}
            onClick={() => void savePreferences()}
          >
            Save preferences
          </Button>
          <span className="jaa-hint" role="status">
            {disabled
              ? 'You are offline. Changes can be saved when you are back online.'
              : dirty
                ? 'You have unsaved changes.'
                : 'No unsaved changes.'}
          </span>
        </div>
      </section>

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-complete">
        <h3 id="jaa-pf-complete">Finish the questionnaire</h3>
        {me.onboarding.questionnaireComplete ? (
          <>
            <p>
              <Badge tone="success">Questionnaire complete</Badge>
            </p>
            <p className="jaa-hint">
              You can change any answer at any time; saved changes apply to new work.
            </p>
            <div>
              <Button onClick={() => navigate('find-jobs')}>Go to Find Jobs</Button>
            </div>
          </>
        ) : (
          <>
            <p className="jaa-hint">
              When nothing is left in the list at the top, confirm that the questionnaire is complete. Search
              and applications stay locked until then.
            </p>
            {complete.error === undefined ? null : (
              <Banner tone="danger" title="The questionnaire is not complete yet">
                {errorMessage(complete.error)}
              </Banner>
            )}
            <div>
              <Button
                variant="primary"
                busy={complete.isPending}
                disabled={disabled || dirty || questionnaire.data?.complete === false}
                onClick={() => void complete.run({})}
              >
                Complete questionnaire
              </Button>
            </div>
            {dirty ? <p className="jaa-hint">Save your preferences first.</p> : null}
          </>
        )}
      </section>
    </>
  );
}

// --- what is still required ------------------------------------------------------------------

function RequiredList({
  status,
  dirty,
  done,
  onOpenTab,
}: {
  status: QueryResult<QuestionnaireStatus>;
  dirty: boolean;
  done: boolean;
  onOpenTab: (tab: QuestionnaireTab) => void;
}): ReactNode {
  const { online } = useShell();
  let content: ReactNode;
  if (status.data === undefined) {
    content =
      status.status === 'error' ? (
        <ErrorState
          error={status.error}
          title="The list of open items could not be loaded"
          onRetry={status.refetch}
          retryDisabled={!online}
        />
      ) : (
        <Skeleton lines={3} label="Checking what is still required" />
      );
  } else {
    const missing = status.data.items.filter((item) => item.required && !item.satisfied);
    const optional = status.data.items.filter((item) => !item.required && !item.satisfied);
    content = (
      <>
        {missing.length === 0 ? (
          <p>
            <Badge tone="success">Nothing is missing</Badge>{' '}
            {done ? null : <span className="jaa-hint">Confirm at the bottom of this page.</span>}
          </p>
        ) : (
          <>
            <p>
              <Badge tone="warning">
                {missing.length} {missing.length === 1 ? 'item' : 'items'} still required
              </Badge>
            </p>
            <ul className="jaa-pf-list" aria-label="Still required">
              {missing.map((item) => {
                const text = questionnaireItemText(item.id);
                return (
                  <li key={item.id}>
                    <button type="button" className="jaa-pf-linkbutton" onClick={() => onOpenTab(text.tab)}>
                      {text.label}
                      <span className="jaa-hint"> · in {TAB_LABELS[text.tab]}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {optional.length === 0 ? null : (
          <p className="jaa-hint">
            Optional and open: {optional.map((item) => questionnaireItemText(item.id).label).join(', ')}.
          </p>
        )}
        {dirty ? <p className="jaa-hint">Save your preferences to bring this list up to date.</p> : null}
      </>
    );
  }
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-required">
      <h3 id="jaa-pf-required">What is still required</h3>
      {content}
    </section>
  );
}

// --- relocation ------------------------------------------------------------------------------

function RelocationSection({
  value,
  onChange,
  disabled,
  answers,
  home,
}: {
  value: Preferences;
  onChange: (patch: Partial<Preferences>) => void;
  disabled: boolean;
  answers: readonly AnswerRecord[];
  home: { city: string | null; country: string | null } | null;
}): ReactNode {
  const [extra, setExtra] = useState<Destination[]>([]);
  const [country, setCountry] = useState('');
  const [city, setCity] = useState('');
  const records = recordsOf(answers, 'relocation');
  const willing = value.relocation.willing;
  const open = willing === 'yes' || willing === 'conditional';

  const isHome = (destination: Destination): boolean =>
    home !== null &&
    home.country === destination.country &&
    (destination.city === null || (home.city ?? '').toLowerCase() === destination.city.toLowerCase());

  // Saved destinations always show; target locations (other than where you live) and destinations
  // added here show while you are open to relocating.
  const destinations = new Map<string, Destination>();
  for (const record of records) {
    const destination = { country: record.scope.country, city: record.scope.city ?? null };
    destinations.set(destinationKey(destination), destination);
  }
  if (open) {
    for (const destination of [...value.locations.filter((location) => !isHome(location)), ...extra]) {
      if (!destinations.has(destinationKey(destination))) {
        destinations.set(destinationKey(destination), destination);
      }
    }
  }

  const add = (): void => {
    if (country === '') return;
    const destination = { country, city: city.trim() === '' ? null : city.trim() };
    setExtra([
      ...extra.filter((other) => destinationKey(other) !== destinationKey(destination)),
      destination,
    ]);
    announce(`Added ${placeName(destination)}. Answer and save it below.`);
    setCity('');
  };

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-relocation">
      <h3 id="jaa-pf-relocation">Relocation</h3>
      <RelocationWillingness value={value} onChange={onChange} disabled={disabled} />
      {open || destinations.size > 0 ? (
        <>
          <h4>Destinations</h4>
          <p className="jaa-hint">
            One answer per destination. A form that asks about a place is only answered when that exact place
            is approved here.
          </p>
          {[...destinations.values()].map((destination) => (
            <RelocationCard
              key={destinationKey(destination)}
              destination={destination}
              record={findRecord(answers, 'relocation', {
                country: destination.country,
                city: destination.city ?? undefined,
              })}
              disabled={disabled}
            />
          ))}
        </>
      ) : (
        <p className="jaa-hint">Destinations are asked for when you answer “Yes” or “It depends” above.</p>
      )}
      {open ? (
        <div className="jaa-pf-add">
          <Select
            label="Destination country"
            value={country}
            onValueChange={setCountry}
            options={countryOptions()}
            placeholder="Choose a country…"
            disabled={disabled}
          />
          <Field
            label="Destination city (optional)"
            value={city}
            onValueChange={setCity}
            maxLength={120}
            disabled={disabled}
          />
          <Button size="sm" disabled={disabled || country === ''} onClick={add}>
            Add destination
          </Button>
        </div>
      ) : null}
    </section>
  );
}

// --- work authorization and sponsorship ------------------------------------------------------

function WorkRightsSection({
  working,
  answers,
  disabled,
}: {
  working: Preferences;
  answers: readonly AnswerRecord[];
  disabled: boolean;
}): ReactNode {
  const countries = [
    ...new Set([
      ...working.locations.map((location) => location.country),
      ...recordsOf(answers, 'work_authorization').map((record) => record.scope.country),
      ...recordsOf(answers, 'sponsorship_required').map((record) => record.scope.country),
    ]),
  ].sort((a, b) => countryName(a).localeCompare(countryName(b)));

  return (
    <section className="jaa-stack" aria-labelledby="jaa-pf-rights">
      <div>
        <h3 id="jaa-pf-rights">Work authorization and sponsorship</h3>
        <p className="jaa-hint">
          One pair of answers per target country. They are used for search and ranking only: any declaration
          on an application form is confirmed by you for that application.
        </p>
      </div>
      {countries.length === 0 ? (
        <p>Add a target location in “{TAB_LABELS.targets}” first. Its country then appears here.</p>
      ) : (
        countries.map((country) => (
          <div key={country} className="jaa-stack jaa-stack--tight">
            <WorkAuthorizationCard
              country={country}
              record={findRecord(answers, 'work_authorization', { country })}
              disabled={disabled}
            />
            <SponsorshipCard
              country={country}
              record={findRecord(answers, 'sponsorship_required', { country })}
              disabled={disabled}
            />
          </div>
        ))
      )}
    </section>
  );
}
