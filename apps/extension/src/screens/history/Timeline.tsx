// The event timeline of one application, read by cursor from the API (oldest first).
import { useState, type ReactNode } from 'react';
import type { ApplicationEvent, ApplicationEventPage } from '@jaa/contracts';
import { Banner, Button, ErrorState, errorMessage, Skeleton } from '../../components';
import { api } from '../../lib/api-client';
import { formatDateTime } from '../../lib/format';
import { useApiQuery } from '../../state/api';
import { EVENT_PAGE_SIZE } from '../review-queue/cache';
import { eventDetail } from '../review-queue/event-text';
import { EVENT_LABEL } from '../review-queue/labels';

interface Extra {
  base: ApplicationEventPage;
  items: ApplicationEvent[];
  nextAfter: number;
  /** False once a page came back shorter than the page size. */
  more: boolean;
}

export function Timeline({ applicationId, online }: { applicationId: string; online: boolean }): ReactNode {
  const first = useApiQuery('applicationEvents', {
    params: { applicationId },
    query: { after: 0, limit: EVENT_PAGE_SIZE },
  });
  const [extra, setExtra] = useState<Extra | null>(null);
  const [loading, setLoading] = useState<{ busy: boolean; error: unknown }>({
    busy: false,
    error: undefined,
  });

  const base = first.data;
  if (base === undefined) {
    return first.isLoading ? (
      <Skeleton lines={3} label="Loading the timeline" />
    ) : (
      <ErrorState
        error={first.error}
        title="The timeline could not be loaded"
        onRetry={first.refetch}
        retryDisabled={!online}
      />
    );
  }

  const usable = extra !== null && extra.base === base ? extra : null;
  const events = [...base.items, ...(usable?.items ?? [])];
  const hasMore = usable === null ? base.items.length >= EVENT_PAGE_SIZE : usable.more;
  const after = usable === null ? base.nextAfter : usable.nextAfter;

  const loadMore = (): void => {
    setLoading({ busy: true, error: undefined });
    api
      .call('applicationEvents', { params: { applicationId }, query: { after, limit: EVENT_PAGE_SIZE } })
      .then(
        (page) => {
          setExtra({
            base,
            items: [...(usable?.items ?? []), ...page.items],
            nextAfter: page.nextAfter,
            more: page.items.length >= EVENT_PAGE_SIZE,
          });
          setLoading({ busy: false, error: undefined });
        },
        (error: unknown) => setLoading({ busy: false, error }),
      );
  };

  if (events.length === 0) return <p className="jaa-muted">Nothing has been recorded yet.</p>;
  return (
    <div className="jaa-stack jaa-stack--tight">
      <ol className="jaa-rq-timeline" aria-label="Timeline, oldest first">
        {events.map((event) => {
          const detail = eventDetail(event);
          return (
            <li key={event.seq} className="jaa-rq-timeline__item">
              <span className="jaa-rq-timeline__what">{EVENT_LABEL[event.type]}</span>
              {detail === null ? null : <span className="jaa-muted">{detail}</span>}
              <time className="jaa-muted" dateTime={event.at}>
                {formatDateTime(event.at)}
              </time>
            </li>
          );
        })}
      </ol>
      {loading.error === undefined ? null : (
        <Banner tone="danger" title="More events could not be loaded">
          {errorMessage(loading.error)}
        </Banner>
      )}
      {hasMore ? (
        <Button size="sm" busy={loading.busy} disabled={!online} onClick={loadMore}>
          Load later events
        </Button>
      ) : null}
    </div>
  );
}
