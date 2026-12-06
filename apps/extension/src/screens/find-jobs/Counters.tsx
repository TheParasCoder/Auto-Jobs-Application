// The counters of the counters route, shown as the server sends them. Two separate groups so that
// nothing is counted twice: jobs of one search (ready + needs review + excluded = unique matches;
// "postings found" also counts the duplicates behind them) and the candidate's applications (each
// application is in at most one bucket).
import type { ReactNode } from 'react';
import type { Counters } from '@jaa/contracts';
import { Badge, Skeleton } from '../../components';
import { formatNumber } from '../../lib/format';
import { useApiQuery } from '../../state/api';
import { checked, isCounters } from './shape';

interface CounterItem {
  label: string;
  value: number;
}

function Group({
  title,
  note,
  items,
}: {
  title: string;
  note: string;
  items: readonly CounterItem[];
}): ReactNode {
  return (
    <div className="jaa-fj-counter-group" role="group" aria-label={title}>
      <h3>{title}</h3>
      <dl className="jaa-fj-counters">
        {items.map((item) => (
          <div key={item.label} className="jaa-fj-counter">
            <dt>{item.label}</dt>
            <dd>{formatNumber(item.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="jaa-hint">{note}</p>
    </div>
  );
}

export interface CountersPanelProps {
  counters: Counters | undefined;
  isLoading: boolean;
  /** The counters could not be loaded (the rest of the screen still works). */
  failed: boolean;
}

export function CountersPanel({ counters, isLoading, failed }: CountersPanelProps): ReactNode {
  if (counters === undefined) {
    if (isLoading) return <Skeleton lines={2} label="Loading counters" />;
    return failed ? <p className="jaa-hint">The counters could not be loaded.</p> : null;
  }
  const { search, applications } = counters;
  return (
    <section className="jaa-stack jaa-stack--tight" aria-label="Counters">
      {search === null ? (
        <p className="jaa-hint">No search has been run yet, so there are no job counts.</p>
      ) : (
        <Group
          title="This search"
          note="Unique matches = ready + needs review + excluded. Postings found also counts the same job listed more than once."
          items={[
            { label: 'Postings found', value: search.postingsFound },
            { label: 'Unique matches', value: search.uniqueMatches },
            { label: 'Ready', value: search.ready },
            { label: 'Needs review', value: search.needsReview },
            { label: 'Excluded', value: search.excluded },
          ]}
        />
      )}
      <Group
        title="Your applications"
        note="Each application is counted in one place only. Confirmed submitted has a receipt; manually reported is your own report."
        items={[
          { label: 'Ready', value: applications.ready },
          { label: 'Needs review', value: applications.needsReview },
          { label: 'In progress', value: applications.inProgress },
          { label: 'Confirmed submitted', value: applications.confirmedSubmitted },
          { label: 'Manually reported', value: applications.manuallyReported },
        ]}
      />
    </section>
  );
}

/**
 * The compact counters for the app header (`src/sidepanel/HeaderCounters.tsx` can render this).
 * Counts of the latest search plus the application buckets; shows nothing until they are loaded.
 */
export function FindJobsHeaderCounters(): ReactNode {
  const counters = checked(useApiQuery('countersGet', { query: {} }, { staleMs: 5000 }), isCounters);
  const data = counters.data;
  if (data === undefined) return null;
  const { search, applications } = data;
  return (
    <>
      {search === null ? null : <Badge>Matches {formatNumber(search.uniqueMatches)}</Badge>}
      <Badge>Ready {formatNumber(applications.ready)}</Badge>
      <Badge>Needs review {formatNumber(applications.needsReview)}</Badge>
      <Badge>In progress {formatNumber(applications.inProgress)}</Badge>
      <Badge>Submitted {formatNumber(applications.confirmedSubmitted)}</Badge>
      <Badge>Manual {formatNumber(applications.manuallyReported)}</Badge>
    </>
  );
}
