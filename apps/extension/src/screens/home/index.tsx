// Home: a friendly dashboard. Greeting, setup progress while setup is unfinished, then one big
// "Find jobs" button, four colourful counters and the next suggested step.
import type { ReactNode } from 'react';
import type { Counters, Me } from '@jaa/contracts';
import {
  BigButton,
  Button,
  Card,
  Icon,
  StatTile,
  StatTileGrid,
  type CardTone,
  type IconName,
} from '../../components';
import { useApiQuery } from '../../state/api';
import { useShell, type ScreenId } from '../../state/shell';
import { SetupCard } from './setup';
import './home.css';

export { SETUP_HINT, SETUP_STEP_LABELS, SetupCard, firstOpenStep, setupHint, setupSteps } from './setup';
export type { SetupCardProps, SetupStepId } from './setup';

/** The counters key the rest of the panel uses too, so the numbers are loaded once. */
export const COUNTERS_INPUT = { query: {} } as const;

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

/** "Asha Verma" -> "Asha"; no name -> null. */
export function firstName(user: Me['user']): string | null {
  const first = (user.displayName ?? '').trim().split(/\s+/u)[0] ?? '';
  return first === '' ? null : first;
}

/** No search yet and no application anywhere. */
export function isFreshStart({ search, applications }: Counters): boolean {
  return search === null && Object.values(applications).every((count) => count === 0);
}

interface NextStep {
  tone: CardTone;
  icon: IconName;
  title: string;
  text: string;
  action?: { label: string; screen: ScreenId };
}

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** The one thing worth doing next, from the counters. */
export function nextStep(counters: Counters): NextStep {
  const { search, applications } = counters;
  if (applications.needsReview > 0) {
    const n = applications.needsReview;
    return {
      tone: 'warning',
      icon: 'clock',
      title: `${n} ${plural(n, 'application needs', 'applications need')} you`,
      text: 'Answer a few questions. Then you can apply.',
      action: { label: 'Answer now', screen: 'review-queue' },
    };
  }
  if (applications.ready > 0) {
    const n = applications.ready;
    return {
      tone: 'success',
      icon: 'send',
      title: `${n} ${plural(n, 'application is', 'applications are')} ready`,
      text: 'Take a last look, then apply.',
      action: { label: 'Open them', screen: 'review-queue' },
    };
  }
  if (search === null) {
    return {
      tone: 'primary',
      icon: 'sparkle',
      title: 'Run your first search',
      text: 'We look for jobs that fit your CV.',
    };
  }
  if (search.uniqueMatches > 0) {
    return {
      tone: 'primary',
      icon: 'star',
      title: 'Look at your matches',
      text: 'Save the jobs you like. Then prepare them.',
      action: { label: 'See matches', screen: 'find-jobs' },
    };
  }
  return {
    tone: 'success',
    icon: 'check-circle',
    title: 'All caught up',
    text: 'Nothing is waiting for you. Search again later.',
  };
}

function NextStepCard({ step }: { step: NextStep }): ReactNode {
  const { navigate } = useShell();
  const action = step.action;
  return (
    <Card
      tone={step.tone}
      icon={step.icon}
      title={step.title}
      footer={
        action === undefined ? undefined : (
          <Button variant="secondary" iconEnd="arrow" onClick={() => navigate(action.screen)}>
            {action.label}
          </Button>
        )
      }
    >
      <p>{step.text}</p>
    </Card>
  );
}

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

function HowItWorks(): ReactNode {
  const steps: { icon: IconName; text: string }[] = [
    { icon: 'upload', text: 'Add your CV once.' },
    { icon: 'search', text: 'We find jobs that fit you.' },
    { icon: 'check-circle', text: 'You check the answers and apply.' },
  ];
  return (
    <Card title="How it works" level={3}>
      <ol className="jaa-home__how">
        {steps.map((step) => (
          <li key={step.text}>
            <span className="jaa-home__how-icon">
              <Icon name={step.icon} size={18} />
            </span>
            {step.text}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Dashboard(): ReactNode {
  const { navigate } = useShell();
  const query = useApiQuery('countersGet', COUNTERS_INPUT, { staleMs: 5000 });
  const counters = readCounters(query.data);
  const value = (pick: (data: Counters) => number): number | null =>
    counters === undefined ? null : pick(counters);

  // A brand-new account: four zeros say nothing, a friendly first step says more.
  if (counters !== undefined && isFreshStart(counters)) {
    return (
      <>
        <BigButton icon="search" onClick={() => navigate('find-jobs')}>
          Find jobs
        </BigButton>
        <Card tone="primary" icon="sparkle" title="You are all set!">
          <p>
            Press <strong>Find jobs</strong>. We look for jobs that fit your CV.{' '}
            <span aria-hidden="true">🚀</span>
          </p>
        </Card>
        <HowItWorks />
      </>
    );
  }

  return (
    <>
      <BigButton icon="search" onClick={() => navigate('find-jobs')}>
        Find jobs
      </BigButton>
      <section className="jaa-stack jaa-stack--tight" aria-labelledby="jaa-home-numbers">
        <h2 id="jaa-home-numbers" className="jaa-home__section">
          Your jobs at a glance
        </h2>
        <StatTileGrid label="Job counts">
          <StatTile
            tone="violet"
            icon="sparkle"
            label="New matches"
            value={value((data) => data.search?.uniqueMatches ?? 0)}
            onClick={() => navigate('find-jobs')}
          />
          <StatTile
            tone="teal"
            icon="send"
            label="Ready to apply"
            value={value((data) => data.applications.ready)}
            onClick={() => navigate('review-queue')}
          />
          <StatTile
            tone="amber"
            icon="clock"
            label="Waiting for you"
            value={value((data) => data.applications.needsReview)}
            onClick={() => navigate('review-queue')}
          />
          <StatTile
            tone="sky"
            icon="check-circle"
            label="Applied"
            value={value((data) => data.applications.confirmedSubmitted + data.applications.manuallyReported)}
            onClick={() => navigate('history')}
          />
        </StatTileGrid>
        {counters === undefined && (query.status === 'error' || query.data !== undefined) ? (
          <div className="jaa-row">
            <p className="jaa-hint">The numbers could not be loaded.</p>
            <Button size="sm" variant="ghost" onClick={query.refetch}>
              Try again
            </Button>
          </div>
        ) : null}
      </section>
      {counters === undefined ? null : <NextStepCard step={nextStep(counters)} />}
    </>
  );
}

/** The Home tab. Zero props: everything comes from the shell and the API. */
export function HomeScreen(): ReactNode {
  const { me } = useShell();
  return (
    <div className="jaa-stack jaa-home">
      <Greeting me={me} />
      {me.onboarding.complete ? (
        <Dashboard />
      ) : (
        <>
          <SetupCard title="Finish your setup" />
          <HowItWorks />
        </>
      )}
      <SafetyNote />
    </div>
  );
}
