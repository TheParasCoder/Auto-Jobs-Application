import type { ReactNode } from 'react';
import type { SourceBoard } from '@jaa/contracts';
import { Badge } from '../../components';
import { formatDateTime, formatNumber, formatRelativeTime } from '../../lib/format';
import { COVERAGE_LABEL } from './labels';

export interface SourceListProps {
  boards: readonly SourceBoard[];
  /** Display names by provider id, from the policy route (the client has no name table of its own). */
  providerNames: ReadonlyMap<string, string>;
  /** When the list was loaded (epoch ms): the reference for "3 hours ago". */
  loadedAt: number;
}

/** Every approved job board with how current its data is. */
export function SourceList({ boards, providerNames, loadedAt }: SourceListProps): ReactNode {
  return (
    <ul className="jaa-fj-cards" aria-label="Job sources">
      {boards.map((board) => {
        const coverage = COVERAGE_LABEL[board.coverage.state];
        const { lastSuccessAt, errorCode } = board.coverage;
        return (
          <li key={board.id} className="jaa-card jaa-stack jaa-stack--tight">
            <div>
              <h4>{board.companyName}</h4>
              <p className="jaa-muted">Job board: {providerNames.get(board.provider) ?? board.provider}</p>
            </div>
            <div className="jaa-row">
              <Badge tone={coverage.tone}>{coverage.label}</Badge>
              {board.enabled ? null : <Badge tone="neutral">Switched off</Badge>}
              {board.isFixture ? <Badge tone="info">Practice data</Badge> : null}
            </div>
            <dl className="jaa-fj-facts">
              <div>
                <dt>Last updated</dt>
                <dd>
                  {lastSuccessAt === null
                    ? 'Never'
                    : `${formatRelativeTime(lastSuccessAt, loadedAt)} (${formatDateTime(lastSuccessAt)})`}
                </dd>
              </div>
              <div>
                <dt>Postings</dt>
                <dd>{formatNumber(board.postingCount)}</dd>
              </div>
              {errorCode === null ? null : (
                <div>
                  <dt>Last error</dt>
                  <dd>
                    <span aria-hidden="true">! </span>
                    <span className="jaa-build-info">{errorCode}</span>
                  </dd>
                </div>
              )}
            </dl>
          </li>
        );
      })}
    </ul>
  );
}
