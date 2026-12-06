// History: every application with exactly one current status. A submission confirmed by the
// employer's system (a stored receipt) and the candidate's own report are different facts and are
// shown differently in words, badge and card edge.
import { useState, type ReactNode } from 'react';
import type { Application, ApplicationStatus, CounterBucket } from '@jaa/contracts';
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  errorMessage,
  Select,
  Skeleton,
} from '../../components';
import { formatDateTime } from '../../lib/format';
import { announce } from '../../state/announce';
import { useApiMutation } from '../../state/api';
import { useShell } from '../../state/shell';
import { requestQueueFocus } from '../find-jobs/queue-handoff';
import { refreshApplicationViews } from '../review-queue/cache';
import { Disclosure } from '../review-queue/Disclosure';
import { JobFacts } from '../review-queue/JobSummaryBlock';
import { BUCKET_LABEL, codeText, STATUS_PRESENTATION } from '../review-queue/labels';
import { usePagedApplications, type ApplicationFilter } from '../review-queue/use-paged-applications';
import { ReceiptDetails } from './ReceiptDetails';
import { Timeline } from './Timeline';
import '../review-queue/review-queue.css';

const BUCKETS = Object.keys(BUCKET_LABEL) as CounterBucket[];
/** Statuses outside the five counter buckets; they are history only. */
const OTHER_STATUSES: readonly ApplicationStatus[] = ['shortlisted', 'skipped', 'failed_final'];
/** Statuses that can still be worked on in the Review Queue. */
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

const FILTER_OPTIONS = [
  { value: 'all', label: 'All applications' },
  ...BUCKETS.map((bucket) => ({ value: `bucket:${bucket}`, label: BUCKET_LABEL[bucket] })),
  ...OTHER_STATUSES.map((status) => ({
    value: `status:${status}`,
    label: STATUS_PRESENTATION[status].label,
  })),
];

export function filterFromValue(value: string): ApplicationFilter {
  const bucket = BUCKETS.find((candidate) => value === `bucket:${candidate}`);
  if (bucket !== undefined) return { bucket };
  const status = OTHER_STATUSES.find((candidate) => value === `status:${candidate}`);
  return status === undefined ? {} : { status };
}

function HistoryItem({ application, online }: { application: Application; online: boolean }): ReactNode {
  const { navigate, me } = useShell();
  const [open, setOpen] = useState(false);
  const restore = useApiMutation('applicationRestore');
  const status = STATUS_PRESENTATION[application.status];
  const confirmed = application.status === 'submitted';
  const manual = application.status === 'submitted_manual';
  const title = application.job.title;

  const runRestore = (): void => {
    void restore.run({ params: { applicationId: application.id } }).then((result) => {
      if (!result.ok) return;
      refreshApplicationViews(application.id);
      announce(`${title} restored.`);
    });
  };

  return (
    <li
      className={`jaa-card jaa-rq-item${confirmed ? ' jaa-hist-item--confirmed' : ''}${manual ? ' jaa-hist-item--manual' : ''}`}
    >
      <div className="jaa-stack jaa-stack--tight">
        <h3 className="jaa-rq-item__title">{title}</h3>
        <JobFacts job={application.job} />
        <p className="jaa-row">
          <span className="jaa-visually-hidden">Status: </span>
          <Badge tone={status.tone}>{status.label}</Badge>
        </p>
        {confirmed ? (
          <p className="jaa-hist-proof">
            Confirmed by the employer’s system
            {application.submittedAt === null ? '' : ` on ${formatDateTime(application.submittedAt)}`}. A
            receipt is stored.
          </p>
        ) : null}
        {manual ? (
          <p className="jaa-hist-proof">
            Your own report
            {application.manualReportedAt === null
              ? ''
              : ` from ${formatDateTime(application.manualReportedAt)}`}
            . Not confirmed by the employer.
          </p>
        ) : null}
        {confirmed || manual ? null : (
          <p className="jaa-muted">Updated {formatDateTime(application.updatedAt)}</p>
        )}
        {application.statusReason === null ? null : (
          <p className="jaa-rq-reason">{codeText(application.statusReason)}</p>
        )}

        <Disclosure
          label={confirmed ? 'Receipt and timeline' : 'Timeline'}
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
              onClick={() => {
                requestQueueFocus(application.id);
                navigate('review-queue');
              }}
            >
              Open in Review Queue
              <span className="jaa-visually-hidden">: {title}</span>
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** The app shell imports this name from this path. It takes no props. */
export function HistoryScreen(): ReactNode {
  const { online, navigate, me } = useShell();
  const [filter, setFilter] = useState('all');
  const list = usePagedApplications(filterFromValue(filter));
  const filtered = filter !== 'all';

  let content: ReactNode;
  if (list.isLoading) {
    content = <Skeleton lines={5} label="Loading your applications" />;
  } else if (list.error !== undefined) {
    content = (
      <ErrorState
        error={list.error}
        title="Your history could not be loaded"
        onRetry={list.refetch}
        retryDisabled={!online}
      />
    );
  } else if (list.items.length === 0) {
    content = filtered ? (
      <EmptyState
        title="No applications with this status"
        description="Choose another filter to see the rest of your history."
        action={<Button onClick={() => setFilter('all')}>Show all applications</Button>}
      />
    ) : (
      <EmptyState
        title="No applications yet"
        description="Jobs you save, prepare or apply to appear here with their current status."
        action={
          me.onboarding.complete ? (
            <Button onClick={() => navigate('find-jobs')}>Go to Find Jobs</Button>
          ) : undefined
        }
      />
    );
  } else {
    content = (
      <>
        {list.isStale ? (
          <Banner tone="warning" title="This list may be out of date">
            The latest reload did not work. You are seeing what was loaded before.
          </Banner>
        ) : null}
        <ul className="jaa-rq-list" aria-label="Applications">
          {list.items.map((application) => (
            <HistoryItem key={application.id} application={application} online={online} />
          ))}
        </ul>
        {list.loadMoreError === undefined ? null : (
          <Banner tone="danger" title="More applications could not be loaded">
            {errorMessage(list.loadMoreError)}
          </Banner>
        )}
        {list.hasMore ? (
          <Button onClick={list.loadMore} busy={list.isLoadingMore} disabled={!online}>
            Load more
          </Button>
        ) : (
          <p className="jaa-muted">End of the list.</p>
        )}
      </>
    );
  }

  return (
    <div className="jaa-stack jaa-rq-screen">
      <h2 className="jaa-rq-title">History</h2>
      <p className="jaa-muted">
        Every application has one current status. “Confirmed submitted” means the employer’s system returned a
        receipt. “Submitted manually” is your own report.
      </p>
      <Select
        label="Show"
        value={filter}
        onValueChange={setFilter}
        options={FILTER_OPTIONS}
        hint="Filter by status group."
      />
      {content}
    </div>
  );
}
