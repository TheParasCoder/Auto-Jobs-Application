import { useId, useState, type ReactNode } from 'react';
import type { ApplicationRef, JobSummary, MatchClass, RouteFilter, SearchResult } from '@jaa/contracts';
import { Banner, Button, EmptyState, ErrorState, errorMessage, Select, Skeleton } from '../../components';
import { isNetworkFailure } from '../../lib/api-client';
import { formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation } from '../../state/api';
import { useShell } from '../../state/shell';
import { ResultCard } from './ResultCard';
import type { Results } from './use-results';

const CLASS_OPTIONS = [
  { value: 'any', label: 'All matches' },
  { value: 'ready', label: 'Ready' },
  { value: 'needs_review', label: 'Needs review' },
  { value: 'excluded', label: 'Excluded' },
] as const;

const toClass = (value: string): MatchClass | null =>
  value === 'ready' || value === 'needs_review' || value === 'excluded' ? value : null;

export interface ResultsPanelProps {
  results: Results;
  routeFilter: RouteFilter;
  classification: MatchClass | null;
  onClassification: (classification: MatchClass | null) => void;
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
    body = (
      <EmptyState
        title="No jobs to show"
        description={
          classification !== null
            ? 'No job of this search is in the group you chose. Choose “All matches” to see the others.'
            : routeFilter === 'easy_onsite'
              ? 'No job of this search is known to be Easy / on-site. Choose “All application types” to see the others.'
              : 'This search found no job that matches your titles and skills. Try other titles or locations, or add a job from a portal.'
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
            />
          ))}
        </ul>
        <p className="jaa-hint" role="status">
          Showing {formatNumber(results.items.length)} {results.items.length === 1 ? 'job' : 'jobs'}
          {results.nextCursor === null ? '. That is all of them.' : '. There are more.'}
        </p>
        {results.moreError === undefined ? null : (
          <p className="jaa-field-error" role="alert">
            <span aria-hidden="true">! </span>More results could not be loaded:{' '}
            {errorMessage(results.moreError)}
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
    <section className="jaa-stack" aria-labelledby={headingId}>
      <h3 id={headingId}>Results</h3>
      <Select
        label="Show"
        value={classification ?? 'any'}
        onValueChange={(value) => onClassification(toClass(value))}
        options={CLASS_OPTIONS}
      />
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
          They are now shown and counted as one job. This affects only your own list.
          {unmerge.error === undefined ? null : ` Undo did not work: ${errorMessage(unmerge.error)}`}
        </Banner>
      )}
      {body}
    </section>
  );
}
