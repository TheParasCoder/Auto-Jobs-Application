import type { ReactNode } from 'react';
import type { Application } from '@jaa/contracts';
import { Badge, Banner, Button, EmptyState, ErrorState, errorMessage, Skeleton } from '../../components';
import { formatDateTime } from '../../lib/format';
import { JobFacts } from './JobSummaryBlock';
import { codeText, STATUS_PRESENTATION } from './labels';
import type { PagedApplications } from './use-paged-applications';

export interface ApplicationListProps {
  /** Accessible name of the list, e.g. "Applications that need review". */
  label: string;
  list: PagedApplications;
  online: boolean;
  emptyTitle: string;
  emptyDescription: ReactNode;
  emptyAction?: ReactNode;
  onOpen: (application: Application) => void;
  /** Text of the button that opens an item; the job title is added for screen readers. */
  openLabel?: string;
}

export function ApplicationCard({
  application,
  onOpen,
  openLabel = 'Open',
  children,
}: {
  application: Application;
  onOpen?: (application: Application) => void;
  openLabel?: string;
  children?: ReactNode;
}): ReactNode {
  const status = STATUS_PRESENTATION[application.status];
  return (
    <li className="jaa-card jaa-rq-item">
      <div className="jaa-stack jaa-stack--tight">
        <h3 className="jaa-rq-item__title">{application.job.title}</h3>
        <JobFacts job={application.job} />
        <p className="jaa-row">
          <span className="jaa-visually-hidden">Status: </span>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="jaa-muted">Updated {formatDateTime(application.updatedAt)}</span>
        </p>
        {application.statusReason === null ? null : (
          <p className="jaa-rq-reason">{codeText(application.statusReason)}</p>
        )}
        {children}
        {onOpen === undefined ? null : (
          <div className="jaa-row">
            <Button size="sm" onClick={() => onOpen(application)}>
              {openLabel}
              <span className="jaa-visually-hidden">: {application.job.title}</span>
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

/** One bucket of the queue: loading, error, empty and loaded states, with "Load more". */
export function ApplicationList({
  label,
  list,
  online,
  emptyTitle,
  emptyDescription,
  emptyAction,
  onOpen,
  openLabel,
}: ApplicationListProps): ReactNode {
  if (list.isLoading) return <Skeleton lines={4} label={`Loading ${label.toLowerCase()}`} />;
  if (list.error !== undefined) {
    return <ErrorState error={list.error} onRetry={list.refetch} retryDisabled={!online} />;
  }
  if (list.items.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />;
  }
  return (
    <div className="jaa-stack">
      {list.isStale ? (
        <Banner tone="warning" title="This list may be out of date">
          The latest reload did not work. You are seeing what was loaded before.
        </Banner>
      ) : null}
      <ul className="jaa-rq-list" aria-label={label}>
        {list.items.map((application) => (
          <ApplicationCard
            key={application.id}
            application={application}
            onOpen={onOpen}
            openLabel={openLabel}
          />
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
      ) : null}
    </div>
  );
}
