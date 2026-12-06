import type { ReactNode } from 'react';
import type { SourceBoard } from '@jaa/contracts';
import { Badge } from '../../components';
import { formatDateTime, formatNumber, formatRelativeTime } from '../../lib/format';
import { COVERAGE_LABEL } from './labels';

export interface SourceListProps {
  boards: readonly SourceBoard[];
  /** When the list was loaded (epoch ms): the reference for "3 hours ago". */
  loadedAt: number;
}

/**
 * Every employer job list we search, with how fresh its jobs are. Plain words only: the hosting
 * service's name and the raw error code mean nothing to a job seeker (the code stays in a tooltip
 * for support).
 */
export function SourceList({ boards, loadedAt }: SourceListProps): ReactNode {
  return (
    <ul className="jaa-fj-sources" aria-label="Job sources">
      {boards.map((board) => {
        const coverage = COVERAGE_LABEL[board.coverage.state];
        const { lastSuccessAt, errorCode } = board.coverage;
        return (
          <li key={board.id} className="jaa-fj-source">
            <div className="jaa-fj-source__head">
              <h5 className="jaa-fj-source__name">{board.companyName}</h5>
              <Badge tone={coverage.tone}>{coverage.label}</Badge>
            </div>
            <p className="jaa-hint">
              {formatNumber(board.postingCount)} {board.postingCount === 1 ? 'job' : 'jobs'}
              {' · '}
              {lastSuccessAt === null ? (
                'never updated'
              ) : (
                <span title={formatDateTime(lastSuccessAt)}>
                  updated {formatRelativeTime(lastSuccessAt, loadedAt)}
                </span>
              )}
            </p>
            {board.enabled && !board.isFixture && errorCode === null ? null : (
              <div className="jaa-row">
                {board.enabled ? null : <Badge tone="neutral">Switched off</Badge>}
                {board.isFixture ? <Badge tone="info">Practice data</Badge> : null}
                {errorCode === null ? null : (
                  <span className="jaa-hint" title={`Code: ${errorCode}`}>
                    The last check did not work.
                  </span>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
