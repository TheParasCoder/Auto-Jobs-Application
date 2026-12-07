// Cache keys and refreshes shared by the Review Queue and History screens. The API is the system of
// record: after every write the lists, counters and the open application are loaded again.
import type { ApplicationDetail } from '@jaa/contracts';
import { queryKey } from '../../state/api';
import { invalidateQueries, setQueryData } from '../../state/query';

export const PAGE_SIZE = 25;
export const EVENT_PAGE_SIZE = 100;

export const applicationKey = (applicationId: string): string =>
  queryKey('applicationGet', { params: { applicationId } });

/** Reload everything that shows this application's state. */
export function refreshApplicationViews(applicationId?: string): void {
  invalidateQueries(queryKey('applicationList'));
  invalidateQueries(queryKey('countersGet'));
  invalidateQueries(queryKey('autoRunCurrent'));
  invalidateQueries(queryKey('homeSummary'));
  invalidateQueries(queryKey('guidedQueue'));
  if (applicationId !== undefined) {
    invalidateQueries(applicationKey(applicationId));
    invalidateQueries(queryKey('applicationEvents'));
  }
}

/** A write answered with the full detail: show it at once, then refresh the lists and counters. */
export function storeApplicationDetail(detail: ApplicationDetail): void {
  setQueryData(applicationKey(detail.id), detail);
  invalidateQueries(queryKey('applicationList'));
  invalidateQueries(queryKey('countersGet'));
  invalidateQueries(queryKey('homeSummary'));
  invalidateQueries(queryKey('guidedQueue'));
}
