import { useId, useState, type ReactNode } from 'react';
import type { ApplicationRef, JobSummary, MatchClass, RouteFilter, SearchResult } from '@jaa/contracts';
import { Banner, Button, EmptyState, ErrorState, errorMessage, Skeleton } from '../../components';
import { isNetworkFailure } from '../../lib/api-client';
import { formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { useShell } from '../../state/shell';
import { ResultCard } from './ResultCard';
import type { Results } from './use-results';

export interface ResultsPanelProps {
  results: Results;
  routeFilter: RouteFilter;
  classification: MatchClass | null;
  onClassification: (classification: MatchClass | null) => void;
  /** Back to "All jobs" from "Easy apply only". */
  onAllRoutes: () => void;
  /** Search again without the city of each place; null when no place has a city. */
  onWiderPlace: (() => void) | null;
  /** The "Find jobs" button cannot run now (offline, already running...). */
  searchBlocked: boolean;
  askAboutDuplicates: boolean;
  /** One short line under the heading, e.g. when the search ran. */
  summary?: ReactNode;
  onOpen: (jobId: string) => void;
  onApplication: (jobId: string, application: ApplicationRef) => void;
}

interface MergeNotice {
  jobId: string;
  title: string;
  intoTitle: string;
}

export function ResultsPanel({
  results,
  routeFilter,
  classification,
  onClassification,
  onAllRoutes,
  onWiderPlace,
  searchBlocked,
  askAboutDuplicates,
  summary,
  onOpen,
  onApplication,
}: ResultsPanelProps): ReactNode {
  const { online } = useShell();
  const headingId = useId();
  const [merged, setMerged] = useState<MergeNotice | null>(null);
  const unmerge = useApiMutation('jobUnmerge', { invalidate: [queryKey('countersGet')] });

  const onMerged = (item: SearchResult, into: JobSummary): void => {
    results.remove(item.job.id);
    unmerge.reset();
    setMerged({ jobId: item.job.id, title: item.job.title, intoTitle: into.title });
  };

  const undoMerge = async (): Promise<void> => {
    if (merged === null) return;
    const result = await unmerge.run({ params: { jobId: merged.jobId } });
    if (!result.ok) return;
    announce(`${merged.title} is a separate job again`);
    setMerged(null);
    results.reload();
  };

  const loadMore = async (): Promise<void> => {
    const added = await results.loadMore();
    if (added !== null) announce(`${formatNumber(added)} more results loaded`);
  };

  let body: ReactNode;
  if (results.isLoading) body = <Skeleton lines={5} label="Loading results" />;
  else if (results.error !== undefined) {
    body = (
      <ErrorState
        title="The results could not be loaded"
        error={results.error}
        onRetry={results.reload}
        retryDisabled={!online && isNetworkFailure(results.error)}
      />
    );
  } else if (results.items.length === 0) {
    body =
      classification !== null ? (
        <EmptyState
          icon="search"
          title="No jobs in this group"
          description="Other jobs from this search are hidden by your filter."
          action={
            <Button variant="soft" onClick={() => onClassification(null)}>
              Show all matches
            </Button>
          }
        />
      ) : routeFilter === 'easy_onsite' ? (
        <EmptyState
          icon="search"
          title="No Easy apply jobs this time"
          description="Jobs on company sites are hidden by your filter."
          action={
            <Button variant="soft" onClick={onAllRoutes}>
              Show all jobs
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon="search"
          title="No jobs found yet"
          description="Try a wider place or other job titles. Or search on a job site below."
          action={
            onWiderPlace === null ? undefined : (
              <Button variant="primary" icon="search" disabled={searchBlocked} onClick={onWiderPlace}>
                Try a wider place
              </Button>
            )
          }
        />
      );
  } else {
    body = (
      <>
        <ul className="jaa-fj-cards" aria-labelledby={headingId}>
          {results.items.map((item) => (
            <ResultCard
              key={item.job.id}
              item={item}
              onOpen={onOpen}
              onApplication={onApplication}
              onMerged={onMerged}
              onDuplicateDismissed={(jobId) =>
                results.patch(jobId, (current) => ({ ...current, probableDuplicateOf: null }))
              }
              askAboutDuplicates={askAboutDuplicates}
            />
          ))}
        </ul>
        <p className="jaa-hint jaa-fj-center" role="status">
          Showing {formatNumber(results.items.length)} {results.items.length === 1 ? 'job' : 'jobs'}
          {results.nextCursor !== null
            ? '. There are more.'
            : classification !== null || routeFilter === 'easy_onsite'
              ? ' with your filters on.'
              : '. That is all of them.'}
        </p>
        {results.moreError === undefined ? null : (
          <p className="jaa-field-error" role="alert">
            <span aria-hidden="true">! </span>More jobs could not be loaded: {errorMessage(results.moreError)}
          </p>
        )}
        {results.nextCursor === null ? null : (
          <Button block busy={results.isLoadingMore} disabled={!online} onClick={() => void loadMore()}>
            Load more
          </Button>
        )}
      </>
    );
  }

  return (
    <section className="jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <h3 id={headingId} className="jaa-fj-section-title">
        <span aria-hidden="true">✨ </span>Your matches
      </h3>
      {summary === undefined ? null : <p className="jaa-hint">{summary}</p>}
      {merged === null ? null : (
        <Banner
          tone="success"
          title={`Merged “${merged.title}” into “${merged.intoTitle}”`}
          action={
            <Button size="sm" busy={unmerge.isPending} disabled={!online} onClick={() => void undoMerge()}>
              Undo merge
            </Button>
          }
          onDismiss={() => setMerged(null)}
        >
          Now shown as one job.
          {unmerge.error === undefined ? null : ` Undo did not work: ${errorMessage(unmerge.error)}`}
        </Banner>
      )}
      {body}
    </section>
  );
}
