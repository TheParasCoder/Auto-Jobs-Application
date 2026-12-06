// One filtered application list with cursor pagination. The first page lives in the shared query cache
// (so writes elsewhere refresh it); further pages are appended by "Load more" and are dropped when the
// first page is loaded again, because their cursor belongs to the old first page.
import { useCallback, useState } from 'react';
import type { Application, ApplicationPage, ApplicationStatus, CounterBucket } from '@jaa/contracts';
import { api } from '../../lib/api-client';
import { useApiQuery } from '../../state/api';
import { PAGE_SIZE } from './cache';

export interface ApplicationFilter {
  bucket?: CounterBucket;
  status?: ApplicationStatus;
}

export interface PagedApplications {
  items: readonly Application[];
  isLoading: boolean;
  /** Error of the first page when nothing could be shown. */
  error: unknown;
  /** True when a reload failed but older data is still on screen. */
  isStale: boolean;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMoreError: unknown;
  loadMore: () => void;
  refetch: () => void;
}

interface Extra {
  base: ApplicationPage;
  items: Application[];
  nextCursor: string | null;
}

export function usePagedApplications(
  filter: ApplicationFilter,
  options: { pollMs?: number | false; enabled?: boolean } = {},
): PagedApplications {
  const [extra, setExtra] = useState<Extra | null>(null);
  const [more, setMore] = useState<{ loading: boolean; error: unknown }>({
    loading: false,
    error: undefined,
  });
  const query = {
    ...(filter.bucket === undefined ? {} : { bucket: filter.bucket }),
    ...(filter.status === undefined ? {} : { status: filter.status }),
    limit: PAGE_SIZE,
  };
  const first = useApiQuery(
    'applicationList',
    { query },
    {
      enabled: options.enabled ?? true,
      // Polling replaces the first page, which would drop the pages loaded after it.
      pollMs: extra === null ? (options.pollMs ?? false) : false,
    },
  );

  const base = first.data;
  const usable = extra !== null && extra.base === base ? extra : null;
  const nextCursor = usable === null ? (base?.nextCursor ?? null) : usable.nextCursor;
  const { bucket, status } = filter;

  const loadMore = useCallback((): void => {
    if (base === undefined || nextCursor === null) return;
    setMore({ loading: true, error: undefined });
    api
      .call('applicationList', {
        query: {
          ...(bucket === undefined ? {} : { bucket }),
          ...(status === undefined ? {} : { status }),
          limit: PAGE_SIZE,
          cursor: nextCursor,
        },
      })
      .then(
        (page) => {
          setExtra((current) => ({
            base,
            items: [...(current !== null && current.base === base ? current.items : []), ...page.items],
            nextCursor: page.nextCursor,
          }));
          setMore({ loading: false, error: undefined });
        },
        (error: unknown) => setMore({ loading: false, error }),
      );
  }, [base, nextCursor, bucket, status]);

  const seen = new Set<string>();
  const items = [...(base?.items ?? []), ...(usable?.items ?? [])].filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });

  return {
    items,
    isLoading: first.isLoading,
    error: base === undefined ? first.error : undefined,
    isStale: base !== undefined && first.error !== undefined,
    hasMore: nextCursor !== null,
    isLoadingMore: more.loading,
    loadMoreError: more.error,
    loadMore,
    refetch: first.refetch,
  };
}
