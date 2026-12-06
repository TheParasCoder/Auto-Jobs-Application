// One Auto Apply run: its state, what is in flight right now, every item, the live event feed, and
// Pause / Resume / Stop. All of it comes from the API; this view holds no run state of its own.
import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import type { AutoRun, EventType, RunEvent, RunStatus } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  Disclosure as MoreOptions,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
} from '../../components';
import { isApiError } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { readKillSwitch } from '../../lib/kill-switch';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';
import { refreshApplicationViews } from './cache';
import { EVENT_LABEL, RUN_ITEM_PRESENTATION, RUN_STATUS_PRESENTATION, STATUS_PRESENTATION } from './labels';
import { eventDetail } from './event-text';
import { useRunEvents, type RunEventsBatch } from './use-run-events';

export const RUN_POLL_MS = 3000;

const OPEN: readonly RunStatus[] = ['active', 'paused', 'stopping'];
const isOpen = (status: RunStatus): boolean => OPEN.includes(status);

/** What is worth saying aloud when it happens; everything else is only listed. */
const ANNOUNCEMENTS: Partial<Record<EventType, (subject: string) => string>> = {
  attempt_accepted: (subject) => `${subject}: confirmed by the employer.`,
  reconcile_accepted: (subject) => `${subject}: confirmed by the employer.`,
  attempt_ambiguous: (subject) => `${subject}: no clear answer from the employer. We are checking.`,
  attempt_rejected: (subject) => `${subject}: refused by the employer.`,
  preflight_blocked: (subject) => `${subject}: not sent, it needs you.`,
  run_stopped: () => 'Automatic sending stopped.',
  run_completed: () => 'Automatic sending finished.',
  run_expired: () => 'Your permission ended. Check again to start new sending.',
  run_cap_reached: () => 'The sending limit was reached.',
};

function announcementFor(event: RunEvent, title: string | null): string | null {
  return ANNOUNCEMENTS[event.type]?.(title ?? 'An application') ?? null;
}

function InFlight({ run }: { run: AutoRun }): ReactNode {
  const sending = run.items.filter((item) => item.inFlight || item.state === 'in_flight');
  const count = Math.max(sending.length, run.counts.inFlight);
  if (count === 0) {
    return (
      <p className="jaa-rq-inflight jaa-rq-inflight--idle" data-testid="in-flight">
        <Icon name="clock" size={18} />
        Nothing is being sent at this moment.
      </p>
    );
  }
  return (
    <div className="jaa-rq-inflight jaa-rq-inflight--busy" data-testid="in-flight">
      <p className="jaa-rq-inflight__title">
        <span className="jaa-spinner" aria-hidden="true" />
        Sending now: {formatNumber(count)} {count === 1 ? 'application' : 'applications'}
      </p>
      {sending.length === 0 ? null : (
        <ul className="jaa-rq-plain-list">
          {sending.map((item) => (
            <li key={item.applicationId}>
              {item.job.title} at {item.job.company}
            </li>
          ))}
        </ul>
      )}
      <p className="jaa-hint">It cannot be called back. Pause and Stop let it finish.</p>
    </div>
  );
}

function Loaded({
  run,
  stale,
  online,
  refetchRun,
  onReviewAgain,
}: {
  run: AutoRun;
  stale: boolean;
  online: boolean;
  refetchRun: () => void;
  onReviewAgain: () => void;
}): ReactNode {
  const runKey = queryKey('autoRunGet', { params: { runId: run.id } });
  const titles = useRef(new Map<string, string>());
  useEffect(() => {
    titles.current = new Map(run.items.map((item) => [item.applicationId, item.job.title]));
  }, [run.items]);

  const onBatch = useCallback(
    (batch: RunEventsBatch): void => {
      if (batch.initial) return;
      // Something happened on the server: show the new item states and counters now, not at the next poll.
      refetchRun();
      refreshApplicationViews();
      for (const event of batch.events) {
        const title = event.applicationId === null ? null : (titles.current.get(event.applicationId) ?? null);
        const message = announcementFor(event, title);
        if (message !== null) announce(message);
      }
    },
    [refetchRun],
  );
  const feed = useRunEvents(run.id, isOpen(run.status), onBatch);

  const store = (next: AutoRun, message: string): void => {
    setQueryData(runKey, next);
    refreshApplicationViews();
    announce(message);
  };
  const pause = useApiMutation('autoRunPause', {
    onSuccess: (next) => store(next, 'Automatic sending paused.'),
  });
  const resume = useApiMutation('autoRunResume', {
    onSuccess: (next) => store(next, 'Automatic sending resumed.'),
  });
  const stop = useApiMutation('autoRunStop', {
    onSuccess: (next) =>
      store(
        next,
        next.status === 'stopping'
          ? 'Stopping. Waiting for what is being sent.'
          : 'Automatic sending stopped.',
      ),
  });

  // An open run keeps its status while the operator's switch is engaged; say that nothing is sent.
  const policy = useApiQuery('policyGet', undefined, { staleMs: 60_000 });
  const halt = isOpen(run.status) ? readKillSwitch(policy.data) : null;

  const status = RUN_STATUS_PRESENTATION[run.status];
  const busy = pause.isPending || resume.isPending || stop.isPending;
  const actionError = pause.error ?? resume.error ?? stop.error;
  const consentExpired =
    run.status === 'expired' ||
    isApiError(resume.error, 'consent_expired') ||
    isApiError(resume.error, 'run_expired');
  const params = { params: { runId: run.id } };
  const titleOf = (applicationId: string | null): string | null =>
    applicationId === null
      ? null
      : (run.items.find((item) => item.applicationId === applicationId)?.job.title ?? null);

  return (
    <div className="jaa-stack">
      <div className="jaa-card jaa-card--primary jaa-rq-run-head">
        <p className="jaa-row">
          <span className="jaa-visually-hidden">Status: </span>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="jaa-rq-run-head__sent">{formatNumber(run.sentCount)} sent</span>
        </p>
        <p className="jaa-hint">
          Up to {formatNumber(run.caps.perRun)} this time, {formatNumber(run.caps.perDay)} per day.{' '}
          {run.status === 'expired' ? 'Permission ended' : 'Permission ends'} {formatDateTime(run.expiresAt)}.
        </p>
      </div>

      {stale ? (
        <Banner tone="warning" title="This may be out of date">
          We could not refresh it. You see what we loaded before.
        </Banner>
      ) : null}

      {halt === null ? null : halt.global ? (
        <Banner tone="warning" title="Sending is paused for everyone">
          Automatic sending is switched off for now. Nothing new is sent. You can still apply yourself.
        </Banner>
      ) : halt.providers.length > 0 ? (
        <Banner tone="warning" title="Sending is paused for some employers">
          Nothing new is sent through {halt.providers.join(', ')} for now.
        </Banner>
      ) : null}

      <InFlight run={run} />

      {consentExpired ? (
        <Banner
          tone="warning"
          title="Your permission ended"
          action={
            <Button variant="primary" size="sm" onClick={onReviewAgain}>
              Check again
            </Button>
          }
        >
          This cannot be resumed. Jobs not sent are back in your list. Check the details to start again.
        </Banner>
      ) : null}
      {run.status === 'stopping' ? (
        <Banner tone="info" title="Stopping">
          Nothing new is sent. It ends when the job being sent has finished.
        </Banner>
      ) : null}
      {actionError === undefined ? null : (
        <Banner tone="danger" title="That did not work">
          {errorMessage(actionError)}
        </Banner>
      )}

      {run.status === 'active' || run.status === 'paused' ? (
        <div className="jaa-rq-controls" role="group" aria-label="Sending controls">
          {run.status === 'active' ? (
            <Button
              icon="clock"
              busy={pause.isPending}
              disabled={!online || busy}
              onClick={() => void pause.run(params)}
            >
              Pause
            </Button>
          ) : (
            <Button
              variant="primary"
              icon="send"
              busy={resume.isPending}
              disabled={!online || busy || consentExpired}
              onClick={() => void resume.run(params)}
            >
              Resume
            </Button>
          )}
          <Button
            variant="danger"
            icon="close"
            busy={stop.isPending}
            disabled={!online || busy}
            onClick={() => void stop.run(params)}
          >
            Stop
          </Button>
        </div>
      ) : null}

      <section className="jaa-card jaa-stack jaa-stack--tight" aria-label="Jobs in this round">
        <h3 className="jaa-rq-section-title">Jobs in this round ({formatNumber(run.counts.total)})</h3>
        <p className="jaa-row jaa-rq-counts">
          {(
            [
              ['Waiting', run.counts.pending],
              ['Sending', run.counts.inFlight],
              ['Confirmed', run.counts.done],
              ['Needs you', run.counts.review],
              ['Stopped', run.counts.cancelled],
              ['Could not send', run.counts.failed],
            ] as const
          )
            // Only what is there: a row of zeros is noise.
            .filter(([, count]) => count > 0)
            .map(([label, count]) => (
              <span key={label}>
                {label} {formatNumber(count)}
              </span>
            ))}
        </p>
        <ul className="jaa-rq-plain-list jaa-rq-plain-list--spaced">
          {run.items.map((item) => {
            const state = RUN_ITEM_PRESENTATION[item.inFlight ? 'in_flight' : item.state];
            return (
              <li key={item.applicationId} className="jaa-rq-run-item">
                <span>
                  <strong>{item.job.title}</strong> at {item.job.company}
                </span>
                <span className="jaa-row">
                  <Badge tone={state.tone}>{state.label}</Badge>
                  <span className="jaa-muted">{STATUS_PRESENTATION[item.applicationStatus].label}</span>
                </span>
              </li>
            );
          })}
        </ul>
      </section>

      <MoreOptions summary="What happened so far" hint="Newest first">
        <section className="jaa-stack jaa-stack--tight" aria-label="Activity">
          <p className="jaa-hint">
            {isOpen(run.status) ? 'Updates by itself while this panel is open.' : 'This round has ended.'}
          </p>
          {feed.error === undefined ? null : (
            <p className="jaa-field-error" role="alert">
              <span aria-hidden="true">! </span>
              We could not update this list: {errorMessage(feed.error)}
            </p>
          )}
          {!feed.loaded && feed.error === undefined ? (
            <Skeleton lines={3} label="Loading what happened" />
          ) : feed.events.length === 0 ? (
            <p className="jaa-muted">Nothing yet.</p>
          ) : (
            <ol className="jaa-rq-timeline" reversed>
              {[...feed.events].reverse().map((event) => {
                const title = titleOf(event.applicationId);
                const detail = eventDetail(event);
                return (
                  <li key={event.seq} className="jaa-rq-timeline__item">
                    <span className="jaa-rq-timeline__what">
                      {EVENT_LABEL[event.type]}
                      {title === null ? null : <span>: {title}</span>}
                    </span>
                    {detail === null ? null : <span className="jaa-muted">{detail}</span>}
                    <time className="jaa-muted" dateTime={event.at}>
                      {formatDateTime(event.at)}
                    </time>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </MoreOptions>
    </div>
  );
}

export interface RunViewProps {
  runId: string;
  onBack: () => void;
  /** Opens the consent screen for a new run (the only way on after an expired run). */
  onReviewAgain: () => void;
}

export function RunView({ runId, onBack, onReviewAgain }: RunViewProps): ReactNode {
  const { online } = useShell();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  const run = useApiQuery(
    'autoRunGet',
    { params: { runId } },
    { pollMs: (data) => (data === undefined || isOpen(data.status) ? RUN_POLL_MS : false) },
  );

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" icon="arrow-left" onClick={onBack}>
          Back to my list
        </Button>
      </div>
      <div className="jaa-screen-title">
        <span className="jaa-screen-title__icon">
          <Icon name="send" size={22} />
        </span>
        <div className="jaa-screen-title__text">
          <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
            Automatic sending
          </h2>
          <p className="jaa-screen-title__sub">Only to employers that allow it.</p>
        </div>
      </div>
      {run.data !== undefined ? (
        <Loaded
          key={run.data.id}
          run={run.data}
          stale={run.error !== undefined}
          online={online}
          refetchRun={run.refetch}
          onReviewAgain={onReviewAgain}
        />
      ) : run.isLoading ? (
        <Skeleton lines={6} label="Loading automatic sending" />
      ) : (
        <ErrorState
          error={run.error}
          title="We could not load this"
          onRetry={run.refetch}
          retryDisabled={!online}
        />
      )}
    </div>
  );
}
