// Home: where the candidate stands in the journey ("You are here") and ONE big button for the next
// step, both from the server's `homeSummary` (so they always agree). Below it, quietly: what came of
// the applications ("3 interviews") and a "Follow up?" list with one-tap answers.
import { useRef, type ReactNode, type RefObject } from 'react';
import type { Counters, FollowUp, HomeSummary, JourneyStep, Me, NextAction } from '@jaa/contracts';
import {
  BigButton,
  Button,
  ErrorState,
  Icon,
  Journey,
  Skeleton,
  type CardTone,
  type IconName,
} from '../../components';
import { isNetworkFailure } from '../../lib/api-client';
import { formatNumber } from '../../lib/format';
import { useApiQuery } from '../../state/api';
import { requestIntent, type Intent } from '../../state/intents';
import { useShell, type ScreenId } from '../../state/shell';
import { requestQueueFocus } from '../find-jobs/queue-handoff';
import { OUTCOMES, OutcomeButtons, outcomeCountText } from '../review-queue/outcome';
import { firstOpenStep, type SetupStepId } from './setup';
import './home.css';

export { SETUP_HINT, SETUP_STEP_LABELS, SetupCard, firstOpenStep, setupHint, setupSteps } from './setup';
export type { SetupCardProps, SetupStepId } from './setup';

/** The counters key the rest of the panel uses too, so the numbers are loaded once. */
export const COUNTERS_INPUT = { query: {} } as const;

/** How often Home asks again while something is on its way (a search, preparations, sending). */
export const HOME_POLL_MS = 5000;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The counters answer, or undefined when it does not have the shape this screen reads. */
export function readCounters(value: unknown): Counters | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { search, applications } = value as Record<string, unknown>;
  if (typeof applications !== 'object' || applications === null) return undefined;
  const apps = applications as Record<string, unknown>;
  const keys = ['ready', 'needsReview', 'inProgress', 'confirmedSubmitted', 'manuallyReported'] as const;
  if (!keys.every((key) => isCount(apps[key]))) return undefined;
  if (
    search !== null &&
    (typeof search !== 'object' || !isCount((search as Record<string, unknown>)['uniqueMatches']))
  ) {
    return undefined;
  }
  return value as Counters;
}

/** The Home answer, or undefined when it does not have the shape this screen reads. */
export function readHomeSummary(value: unknown): HomeSummary | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const action = record['nextAction'] as Record<string, unknown> | null | undefined;
  const followUps = record['followUps'] as Record<string, unknown> | null | undefined;
  const outcomes = record['outcomes'] as Record<string, unknown> | null | undefined;
  if (typeof record['journeyStep'] !== 'string') return undefined;
  if (typeof action !== 'object' || action === null || typeof action['kind'] !== 'string') return undefined;
  if (!isCount(action['count'])) return undefined;
  if (typeof followUps !== 'object' || followUps === null || !Array.isArray(followUps['items'])) {
    return undefined;
  }
  if (typeof outcomes !== 'object' || outcomes === null) return undefined;
  if (!OUTCOMES.every((outcome) => isCount(outcomes[outcome]))) return undefined;
  if (readCounters(record['counters']) === undefined) return undefined;
  return value as HomeSummary;
}

/** "Asha Verma" -> "Asha"; no name -> null. */
export function firstName(user: Me['user']): string | null {
  const first = (user.displayName ?? '').trim().split(/\s+/u)[0] ?? '';
  return first === '' ? null : first;
}

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** Where the big button leads. */
export type ActionTarget =
  { kind: 'screen'; screen: ScreenId; intent?: Intent; applicationId?: string } | { kind: 'follow-ups' };

export interface ActionView {
  tone: CardTone;
  icon: IconName;
  title: string;
  text: string;
  button: string;
  target: ActionTarget;
}

/** The big button and the two lines above it, for each next action of the server. */
export function describeNextAction(action: NextAction): ActionView {
  const n = action.count;
  const one = action.applicationId ?? undefined;
  const queue = (intent?: Intent): ActionTarget => ({
    kind: 'screen',
    screen: 'review-queue',
    ...(intent === undefined ? {} : { intent }),
    ...(one === undefined || intent !== undefined ? {} : { applicationId: one }),
  });
  switch (action.kind) {
    case 'upload_cv':
      return {
        tone: 'primary',
        icon: 'upload',
        title: 'Upload your CV',
        text: 'We read it once and fill in your details.',
        button: 'Upload CV',
        target: { kind: 'screen', screen: 'review-cv' },
      };
    case 'check_details':
      return {
        tone: 'primary',
        icon: 'user',
        title: 'Check your details',
        text: 'Make sure we read your CV right.',
        button: 'Check details',
        target: { kind: 'screen', screen: 'review-cv' },
      };
    case 'set_job_wishes':
      return {
        tone: 'primary',
        icon: 'star',
        title: 'Tell us your job wishes',
        text: 'Job titles, places and pay you want.',
        button: 'Set job wishes',
        target: { kind: 'screen', screen: 'preferences' },
      };
    case 'resolve_unknown':
      return {
        tone: 'warning',
        icon: 'alert',
        title: `${formatNumber(n)} ${plural(n, 'application', 'applications')} may not have arrived`,
        text: 'Tell us if the employer got it.',
        button: n === 1 ? 'Check it now' : `Check ${formatNumber(n)} now`,
        target: queue(),
      };
    case 'answer_questions':
      return {
        tone: 'warning',
        icon: 'clock',
        title: `${formatNumber(n)} ${plural(n, 'application needs', 'applications need')} your answer`,
        text: 'Answer a few questions. Then you can apply.',
        button: 'Answer now',
        target: queue(),
      };
    case 'submit_guided':
      return {
        tone: 'success',
        icon: 'send',
        title: `${formatNumber(n)} ${plural(n, 'job is', 'jobs are')} ready for you`,
        text: 'Press Submit on each job’s own site. We guide you.',
        button: 'Start applying',
        target: queue('guided'),
      };
    case 'record_outcome':
      return {
        tone: 'primary',
        icon: 'check-circle',
        title: `What happened with ${formatNumber(n)} ${plural(n, 'application', 'applications')}?`,
        text: 'One tap each. It keeps your list tidy.',
        button: 'Tell us what happened',
        target: { kind: 'follow-ups' },
      };
    case 'renew_auto_apply':
      return {
        tone: 'warning',
        icon: 'shield',
        title: 'Auto apply needs your OK again',
        text: 'Your permission ended. Check it and turn it on again.',
        button: 'Renew Auto apply',
        target: { kind: 'screen', screen: 'find-jobs', intent: 'auto-apply-consent' },
      };
    case 'wait_for_search':
      return {
        tone: 'info',
        icon: 'search',
        title: 'We are looking for jobs',
        text: 'This takes a minute. It updates by itself.',
        button: 'See the search',
        target: { kind: 'screen', screen: 'find-jobs', intent: 'show-latest-search' },
      };
    case 'wait_for_drafts':
      return {
        tone: 'info',
        icon: 'clock',
        title: `Working on ${formatNumber(n)} ${plural(n, 'application', 'applications')}`,
        text: 'Nothing to do now. We show you when they need you.',
        button: 'See progress',
        target: { kind: 'screen', screen: 'review-queue' },
      };
    case 'review_matches':
      return {
        tone: 'primary',
        icon: 'sparkle',
        title: `${formatNumber(n)} new ${plural(n, 'match', 'matches')} for you`,
        text: 'Look at them and pick the ones you like.',
        button: 'See matches',
        // Also after "Reset" cleared the list in Jobs: the matches counted here are shown again.
        target: { kind: 'screen', screen: 'find-jobs', intent: 'show-latest-search' },
      };
    case 'start_search':
      return {
        tone: 'primary',
        icon: 'search',
        title: 'Find new jobs',
        text: 'We look for jobs that fit your CV.',
        button: 'Find jobs',
        target: { kind: 'screen', screen: 'find-jobs' },
      };
  }
}

const SETUP_ACTION: Readonly<Record<SetupStepId, { kind: NextAction['kind']; step: JourneyStep }>> = {
  upload: { kind: 'upload_cv', step: 'upload_cv' },
  check: { kind: 'check_details', step: 'check_details' },
  wishes: { kind: 'set_job_wishes', step: 'job_wishes' },
};

/** Before the Home answer is in (or if it fails during setup): the setup step from `me`. */
export function setupPlan(onboarding: Me['onboarding']): { step: JourneyStep; action: NextAction } | null {
  if (onboarding.complete) return null;
  const setup = SETUP_ACTION[firstOpenStep(onboarding)];
  return {
    step: setup.step,
    action: { kind: setup.kind, count: 0, applicationId: null, searchRunId: null },
  };
}

const WAITING: readonly NextAction['kind'][] = ['wait_for_search', 'wait_for_drafts'];

function Greeting({ me }: { me: Me }): ReactNode {
  const name = firstName(me.user);
  return (
    <div className="jaa-home__hello">
      <h2 className="jaa-home__greeting">
        {name === null ? 'Hello' : `Hi ${name}`}{' '}
        <span className="jaa-home__wave" aria-hidden="true">
          👋
        </span>
      </h2>
      <p className="jaa-home__sub">
        {me.onboarding.complete ? "Let's find your next job." : "Let's get you ready to apply."}
      </p>
    </div>
  );
}

function SafetyNote(): ReactNode {
  return (
    <p className="jaa-home__note">
      <Icon name="shield" size={18} />
      <span>You always check the answers before anything is sent.</span>
    </p>
  );
}

function NextStep({ action, onFollowUps }: { action: NextAction; onFollowUps: () => void }): ReactNode {
  const { navigate } = useShell();
  const view = describeNextAction(action);
  const go = (): void => {
    const target = view.target;
    if (target.kind === 'follow-ups') {
      onFollowUps();
      return;
    }
    if (target.intent !== undefined) requestIntent(target.intent);
    if (target.applicationId !== undefined) requestQueueFocus(target.applicationId);
    navigate(target.screen);
  };
  return (
    <section className={`jaa-home-next jaa-home-next--${view.tone}`} aria-labelledby="jaa-home-next-title">
      <div className="jaa-home-next__text">
        <span className="jaa-home-next__icon">
          <Icon name={view.icon} size={22} />
        </span>
        <div>
          <p className="jaa-home-next__kicker">Next step</p>
          <h2 className="jaa-home-next__title" id="jaa-home-next-title">
            {view.title}
          </h2>
          <p className="jaa-home-next__sub">{view.text}</p>
        </div>
      </div>
      <BigButton iconEnd="arrow" onClick={go}>
        {view.button}
      </BigButton>
    </section>
  );
}

const OUTCOME_TONE: Readonly<Record<(typeof OUTCOMES)[number], string>> = {
  heard_back: 'sky',
  interview: 'teal',
  offer: 'violet',
  rejected: 'plain',
  no_reply: 'plain',
  withdrew: 'plain',
};

function Results({ summary }: { summary: HomeSummary }): ReactNode {
  const applied =
    summary.counters.applications.confirmedSubmitted + summary.counters.applications.manuallyReported;
  const outcomes = OUTCOMES.filter((outcome) => summary.outcomes[outcome] > 0);
  if (applied === 0 && outcomes.length === 0) return null;
  return (
    <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-home-results">
      <h2 id="jaa-home-results" className="jaa-home__section">
        Your results
      </h2>
      <ul className="jaa-home-results">
        <li className="jaa-home-count jaa-home-count--amber">
          <Icon name="send" size={16} />
          {formatNumber(applied)} applied
        </li>
        {outcomes.map((outcome) => (
          <li key={outcome} className={`jaa-home-count jaa-home-count--${OUTCOME_TONE[outcome]}`}>
            {outcomeCountText(outcome, summary.outcomes[outcome])}
          </li>
        ))}
      </ul>
    </section>
  );
}

function followUpWhen(item: FollowUp): string {
  const days = `${formatNumber(item.daysSince)} ${plural(item.daysSince, 'day', 'days')} ago`;
  return item.status === 'submitted' ? `Sent ${days}` : `You applied ${days}`;
}

function FollowUps({
  summary,
  headingRef,
}: {
  summary: HomeSummary;
  headingRef: RefObject<HTMLHeadingElement | null>;
}): ReactNode {
  const { online, navigate } = useShell();
  const { items, total } = summary.followUps;
  if (items.length === 0) return null;
  const more = total - items.length;
  return (
    <section className="jaa-card jaa-card--warning jaa-home-follow" aria-labelledby="jaa-home-follow-title">
      <div className="jaa-card__head">
        <span className="jaa-card__icon">
          <Icon name="clock" size={20} />
        </span>
        <h2 className="jaa-card__title" id="jaa-home-follow-title" tabIndex={-1} ref={headingRef}>
          Follow up?
        </h2>
      </div>
      <p>These were sent two weeks ago or more. Did you hear back?</p>
      <ul className="jaa-home-follow__list">
        {items.map((item) => (
          <li key={item.applicationId} className="jaa-home-follow__item">
            <p className="jaa-home-follow__job">
              <strong>{item.job.title}</strong>
              <span className="jaa-muted"> at {item.job.company}</span>
            </p>
            <p className="jaa-hint">{followUpWhen(item)}</p>
            <OutcomeButtons
              applicationId={item.applicationId}
              jobTitle={item.job.title}
              current={null}
              online={online}
              question="What happened?"
            />
          </li>
        ))}
      </ul>
      {more <= 0 ? null : (
        <Button variant="ghost" size="sm" iconEnd="arrow" onClick={() => navigate('history')}>
          {formatNumber(more)} more in Applied
        </Button>
      )}
    </section>
  );
}

/** The Home tab. Zero props: everything comes from the shell and the API. */
export function HomeScreen(): ReactNode {
  const { me, online } = useShell();
  const query = useApiQuery('homeSummary', undefined, {
    pollMs: (data) => {
      const summary = readHomeSummary(data);
      return summary !== undefined && WAITING.includes(summary.nextAction.kind) ? HOME_POLL_MS : false;
    },
  });
  const summary = readHomeSummary(query.data);
  const followUpsRef = useRef<HTMLHeadingElement>(null);
  const fallback = setupPlan(me.onboarding);
  // The server's answer decides once it is in; while setup is unfinished `me` already knows the step.
  const plan = summary !== undefined ? { step: summary.journeyStep, action: summary.nextAction } : fallback;
  const failed = summary === undefined && (query.status === 'error' || query.data !== undefined);

  const focusFollowUps = (): void => {
    const heading = followUpsRef.current;
    if (heading === null) return;
    heading.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    heading.focus();
  };

  return (
    <div className="jaa-stack jaa-home">
      <Greeting me={me} />
      {plan === null ? (
        failed ? (
          <ErrorState
            title="Your next step could not be loaded"
            error={query.data === undefined ? query.error : undefined}
            onRetry={query.refetch}
            retryDisabled={!online && isNetworkFailure(query.error)}
          />
        ) : (
          <Skeleton lines={5} label="Loading your next step" />
        )
      ) : (
        <>
          <Journey current={plan.step} />
          <NextStep action={plan.action} onFollowUps={focusFollowUps} />
        </>
      )}
      {summary === undefined ? null : (
        <>
          <FollowUps summary={summary} headingRef={followUpsRef} />
          <Results summary={summary} />
        </>
      )}
      <SafetyNote />
    </div>
  );
}
