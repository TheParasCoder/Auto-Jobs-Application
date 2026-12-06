// Step 3 of setup, "Your job wishes": a few friendly cards for what the search needs, everything else
// under "More options", and one big "Save and finish" that completes the questionnaire.
import { useState, type ReactNode } from 'react';
import type {
  AnswerRecord,
  Preferences,
  PreferencesDocument,
  ProfileData,
  ProfileState,
  QuestionnaireStatus,
  SuggestedTitles,
} from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Card,
  Checkbox,
  Disclosure,
  ErrorState,
  errorMessage,
  Skeleton,
} from '../../components';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries, setQueryData, type QueryResult } from '../../state/query';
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
import { countryName } from './countries';
import { questionnaireItemText, type WishSection } from './labels';
import { MarketSection, RelocationWillingness, RulesSection, validatePreferences } from './sections';
import {
  MoveCard,
  NoticeCard,
  PlacesCard,
  RightsCard,
  SalaryCard,
  sectionId,
  TitlesCard,
  WorkTypeCard,
  type Place,
} from './wishes';
import './preferences.css';

const MORE_ID = 'jaa-pf-more';

export interface WishesStepProps {
  /** Called once the questionnaire was completed by "Save and finish". */
  onFinished?: () => void;
}

/** Zero-prop version for places that mount the step on its own. */
export function PreferencesScreen(): ReactNode {
  return <WishesStep />;
}

export function WishesStep({ onFinished }: WishesStepProps): ReactNode {
  const { online } = useShell();
  const preferences = useApiQuery('preferencesGet');
  const answers = useApiQuery('answersList');
  const questionnaire = useApiQuery('questionnaireGet');
  const profile = useApiQuery('profileGet');
  const suggestions = useApiQuery('profileSuggestedTitles');

  if (preferences.data === undefined || answers.data === undefined) {
    const failed = preferences.status === 'error' ? preferences : answers.status === 'error' ? answers : null;
    return failed === null ? (
      <Skeleton lines={6} label="Loading your job wishes" />
    ) : (
      <ErrorState
        error={failed.error}
        title="Your job wishes could not be loaded"
        onRetry={() => {
          preferences.refetch();
          answers.refetch();
        }}
        retryDisabled={!online}
      />
    );
  }
  return (
    <Wishes
      stored={preferences.data}
      answers={answers.data.items}
      questionnaire={questionnaire}
      profile={profile.data ?? null}
      suggestions={suggestions.data?.titles ?? null}
      onFinished={onFinished}
    />
  );
}

interface WishesProps {
  stored: PreferencesDocument;
  answers: readonly AnswerRecord[];
  questionnaire: QueryResult<QuestionnaireStatus>;
  profile: ProfileState | null;
  suggestions: SuggestedTitles['titles'] | null;
  onFinished: (() => void) | undefined;
}

/** Opens "More options" (when the target is inside it) and moves the focus to a part of the step. */
function jumpTo(section: WishSection): void {
  if (section.startsWith('more-')) {
    const details = document.querySelector<HTMLDetailsElement>(`#${MORE_ID} details`);
    if (details !== null) details.open = true;
  }
  const target =
    document.getElementById(`${sectionId(section)}-title`) ?? document.getElementById(sectionId(section));
  target?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  target?.focus();
}

function Wishes({
  stored,
  answers,
  questionnaire,
  profile,
  suggestions,
  onFinished,
}: WishesProps): ReactNode {
  const { me, online, refreshMe, navigate } = useShell();
  // null: showing what the server has. Any edit makes a working copy that "Save and finish" sends.
  const [draft, setDraft] = useState<Preferences | null>(null);
  const [showProblems, setShowProblems] = useState(false);
  const [tried, setTried] = useState(false);
  const working = draft ?? stored.data;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(stored.data);
  const problems = validatePreferences(working);
  const disabled = !online;
  const done = me.onboarding.questionnaireComplete;

  const save = useApiMutation('preferencesPut', {
    invalidate: [queryKey('questionnaireGet')],
    onSuccess: (saved) => {
      setQueryData(queryKey('preferencesGet', {}), saved);
      setDraft(null);
      setShowProblems(false);
      announce('Your job wishes are saved');
    },
  });
  const complete = useApiMutation('questionnaireComplete', {
    onSuccess: (status) => {
      setQueryData(queryKey('questionnaireGet', {}), status);
      refreshMe();
      announce('All done! Your profile is ready.');
      onFinished?.();
    },
  });

  const change = (patch: Partial<Preferences>): void => {
    setDraft({ ...working, ...patch });
    save.reset();
  };

  const savePreferences = async (): Promise<boolean> => {
    if (problems.length > 0) {
      setShowProblems(true);
      jumpTo('more-pay');
      announce('Not saved yet. Check the messages under More options.');
      return false;
    }
    if (!dirty) return true;
    const result = await save.run({
      body: { data: working, expectedVersion: stored.version === 0 ? null : stored.version },
    });
    if (!result.ok) announce('Your job wishes could not be saved');
    return result.ok;
  };

  const finish = async (): Promise<void> => {
    complete.reset();
    if (!(await savePreferences())) return;
    if (done) return;
    setTried(true);
    const result = await complete.run({});
    if (!result.ok) {
      // The list below says what is still missing.
      invalidateQueries(queryKey('questionnaireGet'));
      announce('Almost there. A few answers are still missing.');
    }
  };

  const section = { value: working, onChange: change, disabled };
  const profileData = profile?.approved?.data ?? profile?.draft?.data ?? null;
  const skills: SkillChoice[] = (profileData?.skills ?? []).map(({ skillId, label }) => ({ skillId, label }));
  const home = profileData?.contact.location.value ?? null;
  const isHome = (place: Place): boolean =>
    home !== null &&
    home.country === place.country &&
    (place.city === null || (home.city ?? '').toLowerCase() === place.city.toLowerCase());
  const destinations = working.locations.filter((place) => !isHome(place));
  const countries = [...new Set(working.locations.map((location) => location.country))].sort((a, b) =>
    countryName(a).localeCompare(countryName(b)),
  );
  const missing = questionnaire.data?.items.filter((item) => item.required && !item.satisfied) ?? [];

  return (
    <div className="jaa-stack jaa-pf">
      {online ? null : (
        <p className="jaa-hint" role="status">
          You are offline. You can look, but saving is off.
        </p>
      )}
      <TitlesCard {...section} suggestions={suggestions} />
      <PlacesCard {...section} />
      <WorkTypeCard {...section} />
      <SalaryCard {...section} answers={answers} />
      <NoticeCard answers={answers} disabled={disabled} />
      <MoveCard {...section} answers={answers} destinations={destinations} />
      <RightsCard countries={countries} answers={answers} disabled={disabled} />

      <div id={MORE_ID}>
        <Disclosure summary="More options" hint="Current salary, start date, work permits, ranking and rules">
          <MoreOptions
            working={working}
            change={change}
            disabled={disabled}
            answers={answers}
            profileData={profileData}
            skills={skills}
            destinations={destinations}
            countries={countries}
          />
        </Disclosure>
      </div>

      {showProblems && problems.length > 0 ? (
        <Banner tone="danger" title="Please fix this first">
          <ul className="jaa-pf-list">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </Banner>
      ) : null}
      {save.error === undefined ? null : (
        <Banner tone="danger" title="Your job wishes were not saved">
          {errorMessage(save.error)}
        </Banner>
      )}

      {!done && tried && complete.error !== undefined ? (
        missing.length > 0 ? (
          <Card tone="warning" icon="clock" level={3} title="Almost there! Still needed:">
            <ul className="jaa-pf-needed">
              {missing.map((item) => {
                const text = questionnaireItemText(item.id);
                return (
                  <li key={item.id}>
                    <button type="button" className="jaa-pf-linkbutton" onClick={() => jumpTo(text.section)}>
                      {text.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          </Card>
        ) : (
          <Banner tone="danger" title="Not finished yet">
            {errorMessage(complete.error)}
          </Banner>
        )
      ) : null}

      {done ? (
        <div className="jaa-stack jaa-stack--tight">
          <p className="jaa-pf-done" role="status">
            <span aria-hidden="true">✓ </span>
            Your job wishes are saved.
          </p>
          {dirty ? (
            <BigButton icon="check" busy={save.isPending} disabled={disabled} onClick={() => void finish()}>
              Save changes
            </BigButton>
          ) : (
            <BigButton icon="search" onClick={() => navigate('find-jobs')}>
              Find jobs
            </BigButton>
          )}
        </div>
      ) : (
        <div className="jaa-stack jaa-stack--tight">
          <BigButton
            icon="check"
            busy={save.isPending || complete.isPending}
            disabled={disabled}
            onClick={() => void finish()}
          >
            Save and finish
          </BigButton>
          <p className="jaa-hint jaa-pf-center">
            {dirty ? 'You have changes that are not saved yet.' : 'You can change this any time.'}
          </p>
        </div>
      )}
    </div>
  );
}

// --- more options ----------------------------------------------------------------------------

/** Remounts an answer card when its record changes elsewhere (a quick choice saved it). */
const cardKey = (record: AnswerRecord | null): string =>
  record === null ? 'none' : `${record.id}:${record.approvedAt}`;

function MoreOptions({
  working,
  change,
  disabled,
  answers,
  profileData,
  skills,
  destinations,
  countries,
}: {
  working: Preferences;
  change: (patch: Partial<Preferences>) => void;
  disabled: boolean;
  answers: readonly AnswerRecord[];
  profileData: ProfileData | null;
  skills: SkillChoice[];
  destinations: readonly Place[];
  countries: readonly string[];
}): ReactNode {
  const section = { value: working, onChange: change, disabled };
  const total = findRecord(answers, 'experience.total');
  const notice = findRecord(answers, 'notice_period');
  const start = findRecord(answers, 'earliest_start');
  // Saved places stay listed even when they are no longer in the list of places.
  const places = new Map<string, Destination>();
  for (const record of recordsOf(answers, 'relocation')) {
    const place = { country: record.scope.country, city: record.scope.city ?? null };
    places.set(destinationKey(place), place);
  }
  if (working.relocation.willing === 'yes' || working.relocation.willing === 'conditional') {
    for (const place of destinations) places.set(destinationKey(place), place);
  }

  return (
    <div className="jaa-stack jaa-pf-more">
      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-more-titles">
        <h4 id="jaa-pf-more-titles">Job titles</h4>
        <Checkbox
          label="Use the job titles from my CV when I list none"
          checked={working.useSuggestedTitles}
          onCheckedChange={(useSuggestedTitles) => change({ useSuggestedTitles })}
          disabled={disabled}
        />
      </section>

      <div id={sectionId('more-experience')} className="jaa-stack jaa-stack--tight">
        <TotalExperienceCard
          key={cardKey(total)}
          record={total}
          suggestedMonths={profileData?.experience.suggestedTotalMonths ?? null}
          disabled={disabled}
        />
        <SkillExperienceSection answers={answers} skills={skills} disabled={disabled} />
      </div>

      <div id={sectionId('more-pay')} className="jaa-stack jaa-stack--tight">
        <MarketSection {...section} />
        <CompensationSection
          key={cardKey(findRecord(answers, 'compensation.expected'))}
          answerKey="compensation.expected"
          title="Expected salary in detail"
          description="One amount or a range, before or after tax."
          answers={answers}
          market={working.market}
          disabled={disabled}
        />
        <CompensationSection
          answerKey="compensation.current"
          title="Current salary"
          description="Optional. You can also say you prefer not to tell. We never guess it."
          answers={answers}
          market={working.market}
          optional
          disabled={disabled}
        />
      </div>

      <div id={sectionId('more-start')} className="jaa-stack jaa-stack--tight">
        <NoticePeriodCard key={`notice:${cardKey(notice)}`} record={notice} disabled={disabled} />
        <EarliestStartCard key={`start:${cardKey(start)}`} record={start} disabled={disabled} />
      </div>

      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-more-move">
        <h4 id="jaa-pf-more-move">Moving in detail</h4>
        <RelocationWillingness {...section} />
        {[...places.values()].map((place) => {
          const record = findRecord(answers, 'relocation', {
            country: place.country,
            city: place.city ?? undefined,
          });
          return (
            <RelocationCard
              key={`${destinationKey(place)}:${cardKey(record)}`}
              destination={place}
              record={record}
              disabled={disabled}
            />
          );
        })}
      </section>

      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-rights">
        <h4 id="jaa-pf-rights">Work permits in detail</h4>
        {countries.length === 0 ? (
          <p className="jaa-hint">Add a place first. Its country then shows up here.</p>
        ) : (
          countries.map((country) => {
            const authorization = findRecord(answers, 'work_authorization', { country });
            const sponsorship = findRecord(answers, 'sponsorship_required', { country });
            return (
              <div key={country} className="jaa-stack jaa-stack--tight">
                <WorkAuthorizationCard
                  key={`auth:${cardKey(authorization)}`}
                  country={country}
                  record={authorization}
                  disabled={disabled}
                />
                <SponsorshipCard
                  key={`sponsor:${cardKey(sponsorship)}`}
                  country={country}
                  record={sponsorship}
                  disabled={disabled}
                />
              </div>
            );
          })
        )}
      </section>

      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-pf-more-rules">
        <h4 id="jaa-pf-more-rules">Search rules</h4>
        <RulesSection {...section} />
      </section>
    </div>
  );
}
