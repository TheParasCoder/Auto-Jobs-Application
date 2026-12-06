// Review Queue: the applications that wait for the candidate (Needs review / Ready / In progress),
// the detail of one application, and Auto Apply (consent screen and run view). Everything shown comes
// from the API; the screen keeps only which view and tab are open.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Application, AutoRun } from '@jaa/contracts';
import { Banner, Button, TabPanel, Tabs, type TabItem } from '../../components';
import { formatNumber } from '../../lib/format';
import { useApiQuery } from '../../state/api';
import { useShell } from '../../state/shell';
import { onQueueFocusRequest, peekQueueFocus, takeQueueFocus } from '../find-jobs/queue-handoff';
import { ApplicationDetailView } from './ApplicationDetail';
import { ApplicationList } from './ApplicationList';
import { AutoApplyReview } from './AutoApplyReview';
import { RUN_STATUS_PRESENTATION } from './labels';
import { RunView } from './RunView';
import { usePagedApplications } from './use-paged-applications';
import './review-queue.css';

const TAB_PREFIX = 'jaa-queue';
export const IN_PROGRESS_POLL_MS = 5000;

type QueueTab = 'needs_review' | 'ready' | 'in_progress';

type View =
  | { kind: 'list'; focus: boolean }
  | { kind: 'detail'; applicationId: string }
  | { kind: 'auto-review'; afterExpiry: boolean }
  | { kind: 'run'; runId: string };

interface PanelProps {
  online: boolean;
  onOpen: (application: Application) => void;
}

function NeedsReviewPanel({ online, onOpen }: PanelProps): ReactNode {
  const review = usePagedApplications({ bucket: 'needs_review' });
  const saved = usePagedApplications({ status: 'shortlisted' });
  return (
    <div className="jaa-stack">
      <ApplicationList
        label="Applications that need review"
        list={review}
        online={online}
        emptyTitle="Nothing needs your review"
        emptyDescription="Applications that need an answer or a decision from you appear here."
        onOpen={onOpen}
        openLabel="Review"
      />
      {saved.items.length === 0 ? null : (
        <section className="jaa-stack jaa-stack--tight" aria-label="Saved jobs that are not prepared yet">
          <h3 className="jaa-rq-section-title">Saved, not prepared yet</h3>
          <p className="jaa-muted">Open a saved job to prepare its application.</p>
          <ApplicationList
            label="Saved jobs that are not prepared yet"
            list={saved}
            online={online}
            emptyTitle="No saved jobs"
            emptyDescription=""
            onOpen={onOpen}
            openLabel="Prepare"
          />
        </section>
      )}
    </div>
  );
}

function ReadyPanel({
  online,
  onOpen,
  run,
  onReview,
  onOpenRun,
}: PanelProps & {
  run: AutoRun | null;
  onReview: () => void;
  onOpenRun: (runId: string) => void;
}): ReactNode {
  const { navigate } = useShell();
  const ready = usePagedApplications({ bucket: 'ready' });
  return (
    <div className="jaa-stack">
      <section className="jaa-card jaa-stack jaa-stack--tight" aria-label="Auto Apply">
        <h3 className="jaa-rq-section-title">Auto Apply</h3>
        {run !== null ? (
          <>
            <p className="jaa-muted">A run is open. Only one run can be open at a time.</p>
            <div className="jaa-row">
              <Button onClick={() => onOpenRun(run.id)}>View the run</Button>
            </div>
          </>
        ) : (
          <>
            <p className="jaa-muted">
              Sends ready applications for you, only to employers that allow it and only after you have
              reviewed and approved the run. Nothing starts by itself.
            </p>
            <div className="jaa-row">
              <Button variant="primary" disabled={!online || ready.items.length === 0} onClick={onReview}>
                Review and start Auto Apply
              </Button>
            </div>
            {ready.items.length === 0 && !ready.isLoading ? (
              <p className="jaa-hint">There is no ready application to send.</p>
            ) : null}
          </>
        )}
      </section>
      <ApplicationList
        label="Ready applications"
        list={ready}
        online={online}
        emptyTitle="No application is ready"
        emptyDescription="Choose a job in Find Jobs and prepare its application. It appears here when every required answer is settled."
        emptyAction={<Button onClick={() => navigate('find-jobs')}>Go to Find Jobs</Button>}
        onOpen={onOpen}
      />
    </div>
  );
}

function InProgressPanel({
  online,
  onOpen,
  run,
  onOpenRun,
}: PanelProps & { run: AutoRun | null; onOpenRun: (runId: string) => void }): ReactNode {
  const list = usePagedApplications({ bucket: 'in_progress' }, { pollMs: IN_PROGRESS_POLL_MS });
  return (
    <div className="jaa-stack">
      {run === null ? null : (
        <div className="jaa-row">
          <Button variant="primary" onClick={() => onOpenRun(run.id)}>
            View the Auto Apply run
          </Button>
        </div>
      )}
      <ApplicationList
        label="Applications in progress"
        list={list}
        online={online}
        emptyTitle="Nothing is in progress"
        emptyDescription="Applications that an Auto Apply run is sending, or will retry, appear here."
        onOpen={onOpen}
      />
    </div>
  );
}

function QueueHome({
  tab,
  focus,
  onTab,
  onOpen,
  onReview,
  onOpenRun,
}: {
  tab: QueueTab;
  focus: boolean;
  onTab: (tab: QueueTab) => void;
  onOpen: (application: Application) => void;
  onReview: () => void;
  onOpenRun: (runId: string) => void;
}): ReactNode {
  const { online } = useShell();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // Coming back from a detail view: put the keyboard at the top of the list again.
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
  const tabs: TabItem<QueueTab>[] = [
    { id: 'needs_review', label: 'Needs review', badge: badge(counts?.needsReview) },
    { id: 'ready', label: 'Ready', badge: badge(counts?.ready) },
    { id: 'in_progress', label: 'In progress', badge: badge(counts?.inProgress) },
  ];

  return (
    <div className="jaa-stack jaa-rq-screen">
      <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
        Review Queue
      </h2>
      {run === null ? null : (
        <Banner
          tone={run.status === 'active' ? 'info' : 'warning'}
          title={`Auto Apply run: ${RUN_STATUS_PRESENTATION[run.status].label}`}
          action={
            <Button size="sm" onClick={() => onOpenRun(run.id)}>
              View run
            </Button>
          }
        >
          {formatNumber(run.sentCount)} sent, {formatNumber(run.counts.inFlight)} being sent now,{' '}
          {formatNumber(run.counts.pending)} waiting.
        </Banner>
      )}
      <Tabs label="Queue sections" tabs={tabs} activeId={tab} onChange={onTab} idPrefix={TAB_PREFIX} />
      <TabPanel idPrefix={TAB_PREFIX} tabId={tab}>
        {tab === 'needs_review' ? <NeedsReviewPanel online={online} onOpen={onOpen} /> : null}
        {tab === 'ready' ? (
          <ReadyPanel online={online} onOpen={onOpen} run={run} onReview={onReview} onOpenRun={onOpenRun} />
        ) : null}
        {tab === 'in_progress' ? (
          <InProgressPanel online={online} onOpen={onOpen} run={run} onOpenRun={onOpenRun} />
        ) : null}
      </TabPanel>
    </div>
  );
}

/** The app shell imports this name from this path. It takes no props. */
export function ReviewQueueScreen(): ReactNode {
  const [tab, setTab] = useState<QueueTab>('needs_review');
  const [view, setView] = useState<View>(() => {
    // "Manual Apply" in Find Jobs (or "Open" in History) asks for one application to be opened.
    const requested = peekQueueFocus();
    return requested === null ? { kind: 'list', focus: false } : { kind: 'detail', applicationId: requested };
  });
  useEffect(() => {
    takeQueueFocus();
    return onQueueFocusRequest((applicationId) => {
      takeQueueFocus();
      setView({ kind: 'detail', applicationId });
    });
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
    case 'auto-review':
      return (
        <AutoApplyReview
          afterExpiry={view.afterExpiry}
          onCancel={toList}
          onStarted={(run) => {
            setTab('in_progress');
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
        <QueueHome
          tab={tab}
          focus={view.focus}
          onTab={setTab}
          onOpen={(application) => setView({ kind: 'detail', applicationId: application.id })}
          onReview={() => setView({ kind: 'auto-review', afterExpiry: false })}
          onOpenRun={openRun}
        />
      );
  }
}
