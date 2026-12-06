// The client does not validate API answers against the contracts schemas (no Zod in the bundle).
// These light checks cover only what the screen dereferences while rendering, so an answer of the
// wrong shape (an older server, a proxy page that answers 200) becomes an error state with a retry
// instead of a crash of the whole panel.
import { ApiError } from '../../lib/api-client';
import type { QueryResult } from '../../state/query';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isRecordArray = (value: unknown): value is Record<string, unknown>[] =>
  Array.isArray(value) && value.every(isRecord);

export function malformedAnswer(): ApiError {
  return new ApiError({
    code: 'invalid_response',
    message: 'The server sent an answer this version does not understand.',
    status: 200,
    kind: 'api',
  });
}

const isRoute = (value: unknown): boolean =>
  isRecord(value) && typeof value['type'] === 'string' && isRecord(value['evidence']);

const isJobSummary = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  typeof value['title'] === 'string' &&
  typeof value['company'] === 'string' &&
  typeof value['status'] === 'string' &&
  isRoute(value['route']);

const isMatch = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value['score'] === 'number' &&
  typeof value['coverage'] === 'number' &&
  typeof value['classification'] === 'string' &&
  Array.isArray(value['reasons']) &&
  Array.isArray(value['missingRequirements']) &&
  Array.isArray(value['dealBreakers']) &&
  Array.isArray(value['autoBlockers']);

export const isPortalList = (value: unknown): boolean =>
  isRecord(value) &&
  isRecordArray(value['portals']) &&
  value['portals'].every(
    (portal) =>
      typeof portal['id'] === 'string' &&
      typeof portal['name'] === 'string' &&
      typeof portal['homeUrl'] === 'string' &&
      Array.isArray(portal['instructions']),
  );

export const isSourceList = (value: unknown): boolean =>
  isRecord(value) &&
  isRecordArray(value['boards']) &&
  value['boards'].every((board) => typeof board['id'] === 'string' && isRecord(board['coverage']));

export const isPreferencesAnswer = (value: unknown): boolean =>
  isRecord(value) &&
  isRecord(value['data']) &&
  Array.isArray(value['data']['targetTitles']) &&
  isRecordArray(value['data']['locations']);

export const isSuggestedTitles = (value: unknown): boolean =>
  isRecord(value) && isRecordArray(value['titles']);

export const isPolicy = (value: unknown): boolean => isRecord(value) && isRecordArray(value['providers']);

export const isSearchRun = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  typeof value['status'] === 'string' &&
  isRecord(value['params']) &&
  Array.isArray(value['params']['titles']) &&
  isRecordArray(value['params']['locations']) &&
  isRecord(value['counts']) &&
  isRecordArray(value['coverage']);

export const isSearchLatest = (value: unknown): boolean =>
  isRecord(value) && 'run' in value && (value['run'] === null || isSearchRun(value['run']));

export const isCounters = (value: unknown): boolean =>
  isRecord(value) &&
  isRecord(value['applications']) &&
  'search' in value &&
  (value['search'] === null || isRecord(value['search']));

export const isResultsPage = (value: unknown): boolean =>
  isRecord(value) &&
  isRecordArray(value['items']) &&
  value['items'].every(
    (item) =>
      isJobSummary(item['job']) &&
      isMatch(item['match']) &&
      (item['probableDuplicateOf'] === null || isJobSummary(item['probableDuplicateOf'])),
  );

export const isJobDetail = (value: unknown): boolean =>
  isJobSummary(value) &&
  isRecord(value) &&
  typeof value['descriptionText'] === 'string' &&
  typeof value['originalUrl'] === 'string' &&
  isRoute(value['sourceRoute']) &&
  isRecordArray(value['sources']) &&
  isRecord(value['autoEligibility']) &&
  Array.isArray(value['autoEligibility']['blockers']);

/** A query whose answer does not have the expected shape is reported as failed, never rendered. */
export function checked<T>(query: QueryResult<T>, isValid: (data: unknown) => boolean): QueryResult<T> {
  if (query.data === undefined || isValid(query.data)) return query;
  return {
    ...query,
    data: undefined,
    status: 'error',
    error: query.error ?? malformedAnswer(),
    isLoading: false,
  };
}
