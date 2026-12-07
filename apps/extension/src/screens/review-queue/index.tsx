// Applied: what needs you (To do), what is being sent (Sending) and what is finished (Done), plus the
// detail of one application, "Apply to all ready" (one job at a time) and automatic sending (consent
// screen and progress). Everything shown comes from the API; the screen keeps only which view is open.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Application, AutoRun } from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Button,
  Card,
  EmptyState,
  Icon,
  TabPanel,
  Tabs,
  type TabItem,
} from '../../components';
import { formatNumber } from '../../lib/format';
import { useApiQuery } from '../../state/api';
import { onIntent, peekIntent, takeIntent } from '../../state/intents';
import { useShell } from '../../state/shell';
import { onQueueFocusRequest, peekQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import { HistoryList } from '../history/HistoryList';
import { ApplicationDetailView } from './ApplicationDetail';
import { ApplicationList } from './ApplicationList';
import { ApplyAllReady } from './ApplyAllReady';
import { AutoApplyReview, KILL_SWITCH_TEXT, NOT_AVAILABLE_TEXT, NotAvailableCard } from './AutoApplyReview';
import { RUN_STATUS_PRESENTATION } from './labels';
import { RunView } from './RunView';
import { usePagedApplications, type PagedApplications } from './use-paged-applications';
import './review-queue.css';

const SEGMENT_PREFIX = 'jaa-rq-seg';
export const IN_PROGRESS_POLL_MS = 5000;

export type Segment = 'todo' | 'sending' | 'done';

type View =
  | { kind: 'list'; focus: boolean }
  | { kind: 'detail'; applicationId: string }
  /** Guided mode: the server's guided queue, one job at a time. */
  | { kind: 'one-by-one' }
  | { kind: 'auto-review'; afterExpiry: boolean }
  | { kind: 'run'; runId: string };

const visible = (list: PagedApplications): boolean =>
  list.isLoading || list.error !== undefined || list.items.length > 0;

/** Why automatic sending cannot be offered right now, in friendly words; null when it can. */
function useSendingOff(): string | null {
  const { me } = useShell();
  const policy = useApiQuery('policyGet', undefined, { staleMs: 60_000 });
  if (policy.data?.killSwitch.global === true) return KILL_SWITCH_TEXT;
  if (policy.data?.submissionsEnabled === false || !me.features.submissionsEnabled) return NOT_AVAILABLE_TEXT;
  return null;
}

function Section({
  title,
  count,
  tone,
  children,
}: {
  title: string;
  count?: number;
  tone: 'ready' | 'answer' | 'saved' | 'sending';
  children: ReactNode;
}): ReactNode {
  const id = useId();
  return (
    <section className={`jaa-rq-section jaa-rq-section--${tone}`} aria-labelledby={id}>
      <h3 className="jaa-rq-section__title" id={id}>
        {title}
        {count === undefined ? null : (
          <span className="jaa-rq-section__count">
            <span aria-hidden="true">{formatNumber(count)}</span>
            <span className="jaa-visually-hidden">
              , {formatNumber(count)} {count === 1 ? 'job' : 'jobs'}
            </span>
          </span>
        )}
      </h3>
      {children}
    </section>
  );
}

function AutoApplyEntry({ online, onReview }: { online: boolean; onReview: () => void }): ReactNode {
  const off = useSendingOff();
  if (off !== null) return <NotAvailableCard text={off} />;
  return (
    <Card
      icon="send"
      title="Send automatically"
      level={3}
      footer={
        <Button variant="soft" iconEnd="arrow" disabled={!online} onClick={onReview}>
          Check and send
        </Button>
      }
    >
      <p>Only to employers that allow it. You check everything before anything is sent.</p>
    </Card>
  );
}

function TodoPanel({
  online,
  run,
  onOpen,
  onApplyAll,
  onReview,
}: {
  online: boolean;
  run: AutoRun | null;
  onOpen: (application: Application) => void;
  onApplyAll: () => void;
  onReview: () => void;
}): ReactNode {
  const { navigate } = useShell();
  const ready = usePagedApplications({ bucket: 'ready' });
  const review = usePagedApplications({ bucket: 'needs_review' });
  const saved = usePagedApplications({ status: 'shortlisted' });

  const allLoaded = !ready.isLoading && !review.isLoading && !saved.isLoading;
  const nothing = allLoaded && !visible(ready) && !visible(review) && !visible(saved);
  if (nothing) {
    return (
      <EmptyState
        icon="check-circle"
        title="You are all caught up"
        description="Nothing needs you right now. Find new jobs to apply to."
        action={
          <Button variant="primary" icon="search" onClick={() => navigate('find-jobs')}>
            Find jobs
          </Button>
        }
      />
    );
  }

  return (
    <div className="jaa-stack jaa-stack--loose">
      {visible(ready) ? (
        <Section
          title="Ready to apply"
          tone="ready"
          {...(ready.isLoading ? {} : { count: ready.items.length })}
        >
          {ready.items.length === 0 ? null : (
            <div className="jaa-rq-apply-all">
              <BigButton icon="briefcase" disabled={!online} onClick={onApplyAll}>
                Apply to all ready ({formatNumber(ready.items.length)})
              </BigButton>
              <p className="jaa-hint">One job at a time. You press Submit on their site.</p>
            </div>
          )}
          <ApplicationList label="Ready to apply" list={ready} online={online} onOpen={onOpen} />
        </Section>
      ) : null}

      {visible(review) ? (
        <Section
          title="Waiting for you"
          tone="answer"
          {...(review.isLoading ? {} : { count: review.items.length })}
        >
          <ApplicationList label="Waiting for you" list={review} online={online} onOpen={onOpen} />
        </Section>
      ) : null}

      {visible(saved) ? (
        <Section title="Saved jobs" tone="saved">
          <ApplicationList label="Saved jobs" list={saved} online={online} onOpen={onOpen} />
        </Section>
      ) : null}

      {ready.items.length > 0 && run === null ? <AutoApplyEntry online={online} onReview={onReview} /> : null}
    </div>
  );
}

function RunCard({ run, onOpenRun }: { run: AutoRun; onOpenRun: (runId: string) => void }): ReactNode {
  return (
    <Card
      tone="primary"
      icon="send"
      title={`Sending automatically: ${RUN_STATUS_PRESENTATION[run.status].label}`}
      level={3}
      footer={
        <Button variant="primary" iconEnd="arrow" onClick={() => onOpenRun(run.id)}>
          See progress
        </Button>
      }
    >
      <p>
        {formatNumber(run.sentCount)} sent, {formatNumber(run.counts.inFlight)} on the way,{' '}
        {formatNumber(run.counts.pending)} waiting.
      </p>
    </Card>
  );
}

function SendingPanel({
  online,
  run,
  onOpen,
  onOpenRun,
  compact = false,
}: {
  online: boolean;
  run: AutoRun | null;
  onOpen: (application: Application) => void;
  onOpenRun: (runId: string) => void;
  /** Shown under To do: nothing at all while nothing is being sent. */
  compact?: boolean;
}): ReactNode {
  const list = usePagedApplications({ bucket: 'in_progress' }, { pollMs: IN_PROGRESS_POLL_MS });
  if (compact && run === null && !visible(list)) return null;
  const body = (
    <div className="jaa-stack">
      {run === null ? null : <RunCard run={run} onOpenRun={onOpenRun} />}
      <ApplicationList
        label="Being sent"
        list={list}
        online={online}
        onOpen={onOpen}
        action={{ label: 'See details', variant: 'secondary' }}
        empty={
          compact || run !== null
            ? null
            : {
                icon: 'send',
                title: 'Nothing is being sent',
                description: 'Automatic sending is only for employers that allow it.',
              }
        }
      />
    </div>
  );
  return compact ? (
    <Section title="Being sent" tone="sending">
      {body}
    </Section>
  ) : (
    body
  );
}

function ListView({
  segments,
  segment,
  focus,
  onSegment,
  onOpen,
  onApplyAll,
  onReview,
  onOpenRun,
}: {
  segments: boolean;
  segment: Segment;
  focus: boolean;
  onSegment: (segment: Segment) => void;
  onOpen: (application: Application) => void;
  onApplyAll: () => void;
  onReview: () => void;
  onOpenRun: (runId: string) => void;
}): ReactNode {
  const { online } = useShell();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Coming back from another view: put the keyboard at the top of the list again.
    if (focus) headingRef.current?.focus();
  }, [focus]);
  const counters = useApiQuery('countersGet');
  const current = useApiQuery('autoRunCurrent', undefined, {
    pollMs: (data) => (data?.run == null ? false : IN_PROGRESS_POLL_MS),
  });
  const run = current.data?.run ?? null;
  const counts = counters.data?.applications;

  const badge = (count: number | undefined): ReactNode =>
    count === undefined ? undefined : (
      <>
        <span aria-hidden="true">{formatNumber(count)}</span>
        <span className="jaa-visually-hidden">
          , {formatNumber(count)} {count === 1 ? 'application' : 'applications'}
        </span>
      </>
    );
  const tabs: TabItem<Segment>[] = [
    {
      id: 'todo',
      label: 'To do',
      icon: 'clock',
      badge: badge(counts === undefined ? undefined : counts.needsReview + counts.ready),
    },
    { id: 'sending', label: 'Sending', icon: 'send', badge: badge(counts?.inProgress) },
    {
      id: 'done',
      label: 'Done',
      icon: 'check-circle',
      badge: badge(counts === undefined ? undefined : counts.confirmedSubmitted + counts.manuallyReported),
    },
  ];

  const todo = (
    <TodoPanel online={online} run={run} onOpen={onOpen} onApplyAll={onApplyAll} onReview={onReview} />
  );

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-screen-title">
        <span className="jaa-screen-title__icon">
          <Icon name="check-circle" size={22} />
        </span>
        <div className="jaa-screen-title__text">
          <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
            My applications
          </h2>
          <p className="jaa-screen-title__sub">
            {segments ? 'Apply, follow and see what is done.' : 'Jobs that need you, and what is being sent.'}
          </p>
        </div>
      </div>
      {run === null || (segments && segment === 'sending') ? null : (
        <Banner
          tone={run.status === 'active' ? 'info' : 'warning'}
          icon="send"
          title={`Sending automatically: ${RUN_STATUS_PRESENTATION[run.status].label}`}
          action={
            <Button size="sm" onClick={() => onOpenRun(run.id)}>
              See progress
            </Button>
          }
        >
          {formatNumber(run.sentCount)} sent, {formatNumber(run.counts.inFlight)} on the way,{' '}
          {formatNumber(run.counts.pending)} waiting.
        </Banner>
      )}
      {segments ? (
        <>
          <div className="jaa-rq-segments">
            <Tabs
              label="Applications"
              variant="segmented"
              tabs={tabs}
              activeId={segment}
              onChange={onSegment}
              idPrefix={SEGMENT_PREFIX}
            />
          </div>
          <TabPanel idPrefix={SEGMENT_PREFIX} tabId={segment}>
            {segment === 'todo' ? todo : null}
            {segment === 'sending' ? (
              <SendingPanel online={online} run={run} onOpen={onOpen} onOpenRun={onOpenRun} />
            ) : null}
            {segment === 'done' ? <HistoryList /> : null}
          </TabPanel>
        </>
      ) : (
        <div className="jaa-stack jaa-stack--loose">
          {todo}
          <SendingPanel online={online} run={null} onOpen={onOpen} onOpenRun={onOpenRun} compact />
        </div>
      )}
    </div>
  );
}

function QueueFlow({ segments }: { segments: boolean }): ReactNode {
  const { screen } = useShell();
  const [segment, setSegment] = useState<Segment>(screen === 'history' ? 'done' : 'todo');
  // The shell may ask for History (e.g. the "Applied" tile on Home) while this screen is open.
  const [lastScreen, setLastScreen] = useState(screen);
  if (screen !== lastScreen) {
    setLastScreen(screen);
    if (screen === 'history') setSegment('done');
    else if (screen === 'review-queue' && segment === 'done') setSegment('todo');
  }
  const [view, setView] = useState<View>(() => {
    // Home or the Jobs strip ask for the guided mode; "Apply" in Find Jobs (or "Open" in History)
    // asks for one application to be opened.
    if (peekIntent('guided')) return { kind: 'one-by-one' };
    const requested = peekQueueFocus();
    return requested === null ? { kind: 'list', focus: false } : { kind: 'detail', applicationId: requested };
  });
  useEffect(() => {
    takeIntent('guided');
    takeQueueFocus();
    const stopIntents = onIntent((intent) => {
      if (intent === 'guided' && takeIntent(intent)) setView({ kind: 'one-by-one' });
    });
    const stopFocus = onQueueFocusRequest((applicationId) => {
      takeQueueFocus();
      setView({ kind: 'detail', applicationId });
    });
    return () => {
      stopIntents();
      stopFocus();
    };
  }, []);

  const toList = (): void => setView({ kind: 'list', focus: true });
  const openRun = (runId: string): void => setView({ kind: 'run', runId });

  switch (view.kind) {
    case 'detail':
      return (
        <ApplicationDetailView
          key={view.applicationId}
          applicationId={view.applicationId}
          onBack={toList}
          onOpenRun={openRun}
        />
      );
    case 'one-by-one':
      return <ApplyAllReady onExit={toList} />;
    case 'auto-review':
      return (
        <AutoApplyReview
          afterExpiry={view.afterExpiry}
          onCancel={toList}
          onStarted={(run) => {
            setSegment('sending');
            openRun(run.id);
          }}
        />
      );
    case 'run':
      return (
        <RunView
          key={view.runId}
          runId={view.runId}
          onBack={toList}
          onReviewAgain={() => setView({ kind: 'auto-review', afterExpiry: true })}
        />
      );
    case 'list':
      return (
        <ListView
          segments={segments}
          segment={segment}
          focus={view.focus}
          onSegment={setSegment}
          onOpen={(application) => setView({ kind: 'detail', applicationId: application.id })}
          onApplyAll={() => setView({ kind: 'one-by-one' })}
          onReview={() => setView({ kind: 'auto-review', afterExpiry: false })}
          onOpenRun={openRun}
        />
      );
  }
}

/**
 * The whole Applied tab: three coloured segments To do / Sending / Done. The shell can mount this in
 * place of its own segment switch. It takes no props; `useShell().screen === 'history'` opens Done.
 */
export function AppliedScreen(): ReactNode {
  return <QueueFlow segments />;
}

/**
 * The "To do" part of Applied (what needs you, then what is being sent), for a shell that shows
 * History as a separate segment. It takes no props.
 */
export function ReviewQueueScreen(): ReactNode {
  return <QueueFlow segments={false} />;
}
