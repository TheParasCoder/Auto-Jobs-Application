import type { ReactNode } from 'react';
import { FindJobsHeaderCounters } from '../screens/find-jobs/Counters';

/**
 * The counters slot of the header (matches of the latest search and the application buckets), from
 * the counters route. It renders inside `.jaa-header__counters` and shows nothing until they are loaded.
 */
export function HeaderCounters(): ReactNode {
  return <FindJobsHeaderCounters />;
}
