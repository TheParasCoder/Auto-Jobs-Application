// "Filters": everything that narrows or explains the list, closed by default so the screen stays simple.
import type { ReactNode } from 'react';
import type { MatchClass, RouteFilter, RouteResponse } from '@jaa/contracts';
import { Checkbox, Disclosure, ErrorState, Select, Skeleton } from '../../components';
import { isNetworkFailure } from '../../lib/api-client';
import type { QueryResult } from '../../state/query';
import { ROUTE_FILTER_OPTIONS } from './labels';
import { RouteFilterControl } from './RouteFilterControl';
import { SourceList } from './SourceList';

const CLASS_OPTIONS = [
  { value: 'any', label: 'All matches' },
  { value: 'ready', label: 'Good to go' },
  { value: 'needs_review', label: 'Check first' },
  { value: 'excluded', label: 'Not a fit' },
] as const;

const toClass = (value: string): MatchClass | null =>
  value === 'ready' || value === 'needs_review' || value === 'excluded' ? value : null;

export interface FiltersProps {
  routeFilter: RouteFilter;
  onRouteFilter: (value: RouteFilter) => void;
  classification: MatchClass | null;
  onClassification: (value: MatchClass | null) => void;
  askAboutDuplicates: boolean;
  onAskAboutDuplicates: (value: boolean) => void;
  sources: QueryResult<RouteResponse<'sourcesList'>>;
  online: boolean;
}

export function Filters({
  routeFilter,
  onRouteFilter,
  classification,
  onClassification,
  askAboutDuplicates,
  onAskAboutDuplicates,
  sources,
  online,
}: FiltersProps): ReactNode {
  const boards = sources.data?.boards;
  const summary = [
    ROUTE_FILTER_OPTIONS.find((option) => option.value === routeFilter)?.label ?? '',
    CLASS_OPTIONS.find((option) => option.value === (classification ?? 'any'))?.label ?? '',
  ]
    .filter((part) => part !== '')
    .join(' · ');

  return (
    <Disclosure summary="Filters" hint={summary}>
      <RouteFilterControl value={routeFilter} onChange={onRouteFilter} />
      <Select
        label="Show"
        value={classification ?? 'any'}
        onValueChange={(value) => onClassification(toClass(value))}
        options={CLASS_OPTIONS}
      />
      <Checkbox
        label="Ask me about look-alike jobs"
        hint="When two listings seem to be the same job, we ask before showing them as one."
        checked={askAboutDuplicates}
        onCheckedChange={onAskAboutDuplicates}
      />
      <section className="jaa-stack jaa-stack--tight" aria-label="Job lists we search">
        <h4 className="jaa-fj-subheading">Job lists we search</h4>
        {boards === undefined ? (
          sources.status === 'error' ? (
            <ErrorState
              title="The sources could not be loaded"
              error={sources.error}
              onRetry={sources.refetch}
              retryDisabled={!online && isNetworkFailure(sources.error)}
            />
          ) : (
            <Skeleton lines={2} label="Loading the sources" />
          )
        ) : boards.length === 0 ? (
          <p className="jaa-hint">No employer job list is open to you yet.</p>
        ) : (
          <SourceList boards={boards} loadedAt={sources.updatedAt} />
        )}
      </section>
    </Disclosure>
  );
}
