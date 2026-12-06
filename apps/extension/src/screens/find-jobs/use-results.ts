// The result list of one search run: the first page loads when the run or a filter changes, further
// pages are appended by "Load more" (cursor pagination). Items can be patched in place after an
// action, so the list does not jump back to the top on every click.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MatchClass, RouteFilter, SearchResult } from '@jaa/contracts';
import { api } from '../../lib/api-client';
import { isResultsPage, malformedAnswer } from './shape';

export const RESULTS_PAGE_SIZE = 20;

export interface ResultsInput {
  runId: string;
  route: RouteFilter;
  classification: MatchClass | null;
}

interface Loaded {
  key: string | null;
  items: readonly SearchResult[];
  nextCursor: string | null;
  error: unknown;
  loaded: boolean;
}

export interface Results {
  items: readonly SearchResult[];
  nextCursor: string | null;
  /** The first page is loading and there is nothing to show yet. */
  isLoading: boolean;
  /** Why the first page could not be loaded. */
  error: unknown;
  isLoadingMore: boolean;
  /** Why "Load more" failed; the pages already shown stay. */
  moreError: unknown;
  /** Resolves with the number of results the page brought, or null when it could not be loaded. */
  loadMore: () => Promise<number | null>;
  reload: () => void;
  patch: (jobId: string, change: (item: SearchResult) => SearchResult) => void;
  remove: (jobId: string) => void;
}

const EMPTY: Loaded = { key: null, items: [], nextCursor: null, error: undefined, loaded: false };

const pageQuery = (input: ResultsInput, cursor: string | null) => ({
  route: input.route,
  limit: RESULTS_PAGE_SIZE,
  ...(input.classification === null ? {} : { classification: input.classification }),
  ...(cursor === null ? {} : { cursor }),
});

/** An answer of the wrong shape is a failed load, not something to render. */
function validPage<T>(page: T): T {
  if (!isResultsPage(page)) throw malformedAnswer();
  return page;
}

export function useResults(input: ResultsInput | null): Results {
  const key = input === null ? null : `${input.runId}|${input.route}|${input.classification ?? 'any'}`;
  const [state, setState] = useState<Loaded>(EMPTY);
  const [reloads, setReloads] = useState(0);
  const [more, setMore] = useState<{ key: string | null; pending: boolean; error: unknown }>({
    key: null,
    pending: false,
    error: undefined,
  });
  const inputRef = useRef(input);
  useEffect(() => {
    inputRef.current = input;
  });

  useEffect(() => {
    const current = inputRef.current;
    if (key === null || current === null) return undefined;
    const controller = new AbortController();
    api
      .call('searchResults', {
        params: { runId: current.runId },
        query: pageQuery(current, null),
        signal: controller.signal,
      })
      .then(validPage)
      .then(
        (page) => {
          if (controller.signal.aborted) return;
          setState({ key, items: page.items, nextCursor: page.nextCursor, error: undefined, loaded: true });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          // A failed reload keeps what is already on screen.
          setState((previous) =>
            previous.key === key && previous.loaded
              ? { ...previous, error }
              : { key, items: [], nextCursor: null, error, loaded: false },
          );
        },
      );
    return () => controller.abort();
  }, [key, reloads]);

  // Anything loaded for another run or filter is not shown.
  const current = state.key === key ? state : EMPTY;
  const moreState = more.key === key ? more : { key, pending: false, error: undefined };
  const { nextCursor } = current;

  const loadMore = useCallback(async (): Promise<number | null> => {
    const request = inputRef.current;
    if (key === null || request === null || nextCursor === null) return null;
    setMore({ key, pending: true, error: undefined });
    return api
      .call('searchResults', { params: { runId: request.runId }, query: pageQuery(request, nextCursor) })
      .then(validPage)
      .then(
        (page) => {
          setState((previous) => {
            // The filter changed, or the list was reloaded, while this page was on its way.
            if (previous.key !== key || previous.nextCursor !== nextCursor) return previous;
            const known = new Set(previous.items.map((item) => item.job.id));
            return {
              ...previous,
              items: [...previous.items, ...page.items.filter((item) => !known.has(item.job.id))],
              nextCursor: page.nextCursor,
            };
          });
          setMore({ key, pending: false, error: undefined });
          return page.items.length;
        },
        (error: unknown) => {
          setMore({ key, pending: false, error });
          return null;
        },
      );
  }, [key, nextCursor]);

  const reload = useCallback((): void => setReloads((count) => count + 1), []);

  const patch = useCallback((jobId: string, change: (item: SearchResult) => SearchResult): void => {
    setState((previous) => ({
      ...previous,
      items: previous.items.map((item) => (item.job.id === jobId ? change(item) : item)),
    }));
  }, []);

  const remove = useCallback((jobId: string): void => {
    setState((previous) => ({ ...previous, items: previous.items.filter((item) => item.job.id !== jobId) }));
  }, []);

  return {
    items: current.items,
    nextCursor: current.nextCursor,
    isLoading: key !== null && !current.loaded && current.error === undefined,
    error: current.loaded ? undefined : current.error,
    isLoadingMore: moreState.pending,
    moreError: moreState.error,
    loadMore,
    reload,
    patch,
    remove,
  };
}
