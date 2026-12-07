// Done (Track): every application as a simple timeline, newest first, each with one plain status:
// Preparing, Needs your answer, Ready, Sending, Sent (confirmed by employer), Applied by you, Could
// not send. "Sent (confirmed by employer)" (a stored receipt) and "Applied by you" (the candidate's
// own report) are different facts: different words, icon, badge and card edge, never colour alone.
// Sent and applied ones get one-tap outcome buttons (Heard back, Interview, ...) with a short note.
import { useState, type ReactNode } from 'react';
import type { Application, ApplicationStatus, CounterBucket } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  errorMessage,
  Icon,
  Skeleton,
  type IconName,
} from '../../components';
import { formatDate, formatDateTime } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation, useApiQuery } from '../../state/api';
import { useShell } from '../../state/shell';
import { requestQueueFocus } from '../find-jobs/queue-handoff';
import { refreshApplicationViews } from '../review-queue/cache';
import { Disclosure } from '../review-queue/Disclosure';
import { jobLine } from '../review-queue/JobSummaryBlock';
import { BUCKET_LABEL, codeText, trackStatus } from '../review-queue/labels';
import { canRecordOutcome, OUTCOME_LABEL, OutcomeButtons } from '../review-queue/outcome';
import { usePagedApplications, type ApplicationFilter } from '../review-queue/use-paged-applications';
import { ReceiptDetails } from './ReceiptDetails';
import { Timeline } from './Timeline';
import '../review-queue/review-queue.css';

const BUCKETS = Object.keys(BUCKET_LABEL) as CounterBucket[];
/** Statuses outside the five counter buckets; they are history only. */
const OTHER_STATUSES: readonly ApplicationStatus[] = ['shortlisted', 'skipped', 'failed_final'];
/** Statuses that can still be worked on in the to-do list. */
const OPENABLE: readonly ApplicationStatus[] = [
  'shortlisted',
  'draft_ready',
  'needs_review',
  'queued',
  'submitting',
  'failed_retryable',
  'failed_final',
  'unknown_outcome',
];

/** The filter chips, in the order shown. Values map to list queries through `filterFromValue`. */
export const FILTERS: readonly { value: string; label: string }[] = [
  { value: 'all', label: 'Everything' },
  { value: 'bucket:manually_reported', label: 'Applied by you' },
  { value: 'bucket:confirmed_submitted', label: 'Sent (confirmed by employer)' },
  { value: 'status:skipped', label: 'Skipped' },
  { value: 'status:failed_final', label: 'Could not send' },
];

export function filterFromValue(value: string): ApplicationFilter {
  const bucket = BUCKETS.find((candidate) => value === `bucket:${candidate}`);
  if (bucket !== undefined) return { bucket };
  const status = OTHER_STATUSES.find((candidate) => value === `status:${candidate}`);
  return status === undefined ? {} : { status };
}

type Kind = 'confirmed' | 'manual' | 'waiting' | 'problem' | 'other';

function kindOf(status: ApplicationStatus): Kind {
  if (status === 'submitted') return 'confirmed';
  if (status === 'submitted_manual') return 'manual';
  if (status === 'failed_final' || status === 'unknown_outcome') return 'problem';
  if (status === 'skipped' || status === 'discovered') return 'other';
  return 'waiting';
}

const KIND_ICON: Readonly<Record<Kind, IconName>> = {
  confirmed: 'check-circle',
  manual: 'user',
  waiting: 'clock',
  problem: 'alert',
  other: 'close',
};

function HistoryItem({
  application,
  online,
  autoApplyOnSince,
}: {
  application: Application;
  online: boolean;
  autoApplyOnSince: string | null;
}): ReactNode {
  const { navigate, me } = useShell();
  const [open, setOpen] = useState(false);
  const restore = useApiMutation('applicationRestore');
  const status = trackStatus(application, autoApplyOnSince);
  const kind = kindOf(application.status);
  const confirmed = kind === 'confirmed';
  const manual = kind === 'manual';
  const title = application.job.title;
  const line = jobLine(application.job);
  const when = application.submittedAt ?? application.manualReportedAt ?? application.updatedAt;

  const runRestore = (): void => {
    void restore.run({ params: { applicationId: application.id } }).then((result) => {
      if (!result.ok) return;
      refreshApplicationViews(application.id);
      announce(`${title} restored.`);
    });
  };

  return (
    <li
      className={`jaa-hist-item jaa-hist-item--${kind}${confirmed ? ' jaa-hist-item--confirmed' : ''}${manual ? ' jaa-hist-item--manual' : ''}`}
    >
      <span className="jaa-hist-dot" aria-hidden="true">
        <Icon name={KIND_ICON[kind]} size={18} />
      </span>
      <div className="jaa-hist-body">
        <h3 className="jaa-hist-title">{title}</h3>
        <p className="jaa-rq-company">{application.job.company}</p>
        {line === null ? null : <p className="jaa-rq-meta">{line}</p>}
        <p className="jaa-row">
          <span className="jaa-visually-hidden">Status: </span>
          <Badge tone={status.tone}>{status.label}</Badge>
          {application.outcome === null ? null : (
            <span className="jaa-chip jaa-outcome-tag">
              <span className="jaa-visually-hidden">What happened: </span>
              {OUTCOME_LABEL[application.outcome]}
            </span>
          )}
          <time className="jaa-muted" dateTime={when}>
            {formatDate(when)}
          </time>
        </p>
        {confirmed ? (
          <p className="jaa-hist-proof">
            The employer confirmed it
            {application.submittedAt === null ? '' : ` on ${formatDateTime(application.submittedAt)}`}. A
            receipt is saved.
          </p>
        ) : null}
        {manual ? (
          <p className="jaa-hist-proof">
            You applied yourself
            {application.manualReportedAt === null
              ? ''
              : ` on ${formatDateTime(application.manualReportedAt)}`}
            . Not confirmed by the employer.
          </p>
        ) : null}
        {application.statusReason === null ? null : (
          <p className="jaa-rq-reason">{codeText(application.statusReason)}</p>
        )}
        {canRecordOutcome(application.status) ? (
          <OutcomeButtons
            applicationId={application.id}
            jobTitle={title}
            current={application.outcome}
            note={application.outcomeNote}
            allowNote
            online={online}
          />
        ) : null}

        <Disclosure
          label={confirmed ? 'Receipt and what happened' : 'What happened'}
          context={title}
          open={open}
          onToggle={setOpen}
        >
          <div className="jaa-stack jaa-stack--tight">
            {confirmed ? <ReceiptDetails applicationId={application.id} online={online} /> : null}
            <Timeline applicationId={application.id} online={online} />
          </div>
        </Disclosure>

        {restore.error === undefined ? null : (
          <Banner tone="danger" title="The job was not restored">
            {errorMessage(restore.error)}
          </Banner>
        )}
        {application.status === 'skipped' ||
        (OPENABLE.includes(application.status) && me.onboarding.complete) ? (
          <div className="jaa-row">
            {application.status === 'skipped' ? (
              <Button size="sm" busy={restore.isPending} disabled={!online} onClick={runRestore}>
                Restore
                <span className="jaa-visually-hidden">: {title}</span>
              </Button>
            ) : null}
            {OPENABLE.includes(application.status) && me.onboarding.complete ? (
              <Button
                size="sm"
                variant="soft"
                iconEnd="arrow"
                onClick={() => {
                  requestQueueFocus(application.id);
                  navigate('review-queue');
                }}
              >
                Continue
                <span className="jaa-visually-hidden">: {title}</span>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** The Done list with its filter chips. Used by the History screen and the Done segment of Applied. */
export function HistoryList(): ReactNode {
  const { online, navigate, me } = useShell();
  const [filter, setFilter] = useState('all');
  const list = usePagedApplications(filterFromValue(filter));
  const autoApply = useApiQuery('autoApplyGet', undefined, { staleMs: 30_000 });
  const autoApplyOnSince = autoApply.data?.enabled === true ? (autoApply.data.enabledAt ?? null) : null;
  const filtered = filter !== 'all';

  let content: ReactNode;
  if (list.isLoading) {
    content = <Skeleton lines={5} label="Loading your applications" />;
  } else if (list.error !== undefined) {
    content = (
      <ErrorState
        error={list.error}
        title="We could not load your applications"
        onRetry={list.refetch}
        retryDisabled={!online}
      />
    );
  } else if (list.items.length === 0) {
    content = filtered ? (
      <EmptyState
        icon="search"
        title="Nothing here"
        description="No application has this status."
        action={<Button onClick={() => setFilter('all')}>Show everything</Button>}
      />
    ) : (
      <EmptyState
        icon="briefcase"
        title="No applications yet"
        description="Jobs you save or apply to show up here."
        action={
          me.onboarding.complete ? (
            <Button variant="primary" icon="search" onClick={() => navigate('find-jobs')}>
              Find jobs
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    content = (
      <>
        {list.isStale ? (
          <Banner tone="warning" title="This list may be out of date">
            We could not refresh it. You see what we loaded before.
          </Banner>
        ) : null}
        <ol className="jaa-hist-timeline" aria-label="Applications">
          {list.items.map((application) => (
            <HistoryItem
              key={application.id}
              application={application}
              online={online}
              autoApplyOnSince={autoApplyOnSince}
            />
          ))}
        </ol>
        {list.loadMoreError === undefined ? null : (
          <Banner tone="danger" title="We could not load more">
            {errorMessage(list.loadMoreError)}
          </Banner>
        )}
        {list.hasMore ? (
          <Button variant="ghost" onClick={list.loadMore} busy={list.isLoadingMore} disabled={!online}>
            Show more
          </Button>
        ) : (
          <p className="jaa-muted jaa-hist-end">That is everything.</p>
        )}
      </>
    );
  }

  return (
    <div className="jaa-stack">
      <div className="jaa-rq-chips" role="group" aria-label="Show">
        {FILTERS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="jaa-chip"
            aria-pressed={filter === option.value}
            onClick={() => setFilter(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {content}
    </div>
  );
}
