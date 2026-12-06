import type { ReactNode } from 'react';
import type { JobSourceKind, JobStatus, MatchResult, RouteInfo } from '@jaa/contracts';
import { Badge } from '../../components';
import { formatPercent } from '../../lib/format';
import { formatScore, JOB_STATUS_LABEL, ROUTE_ORIGIN_LABEL, ROUTE_TYPE_LABEL } from './labels';

/** The route badge plus, in words, where that information comes from. */
export function RouteBadge({ route }: { route: RouteInfo }): ReactNode {
  const { label, tone } = ROUTE_TYPE_LABEL[route.type];
  return (
    <span className="jaa-fj-route">
      <Badge tone={tone}>{label}</Badge>{' '}
      <span className="jaa-hint">
        Based on {ROUTE_ORIGIN_LABEL[route.evidence.source]}
        {route.evidence.detail === '' ? null : `: ${route.evidence.detail}`}
      </span>
    </span>
  );
}

/** "Feed" for operator-approved job boards, "Manual entry" for the candidate's own imports. */
export function SourceBadge({ kind }: { kind: JobSourceKind }): ReactNode {
  return kind === 'manual' ? (
    <Badge tone="neutral" title="You added this job yourself. It was not checked against a job feed.">
      Manual entry
    </Badge>
  ) : (
    <Badge tone="neutral" title="This job comes from an approved employer job board.">
      Feed
    </Badge>
  );
}

export function JobStatusBadge({ status }: { status: JobStatus }): ReactNode {
  const entry = JOB_STATUS_LABEL[status];
  return entry === null ? null : <Badge tone={entry.tone}>{entry.label}</Badge>;
}

type HeadingTag = 'h4' | 'h5';

function TextList({
  title,
  items,
  heading: Heading,
}: {
  title: string;
  items: readonly string[];
  heading: HeadingTag;
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <div>
      <Heading className="jaa-fj-subheading">{title}</Heading>
      <ul className="jaa-fj-list">
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** Score, evidence coverage and the reasons behind them. */
export function MatchSummary({
  match,
  heading = 'h5',
}: {
  match: MatchResult;
  /** The level of the list headings: one below the heading of the job they belong to. */
  heading?: HeadingTag;
}): ReactNode {
  return (
    <div className="jaa-stack jaa-stack--tight">
      <dl className="jaa-fj-facts">
        <div>
          <dt>Match score</dt>
          <dd>{formatScore(match.score)} out of 100</dd>
        </div>
        <div>
          <dt>Evidence coverage</dt>
          <dd>
            {formatPercent(match.coverage)}{' '}
            <span className="jaa-hint">of the score rests on facts that are known</span>
          </dd>
        </div>
      </dl>
      <TextList heading={heading} title="Deal breakers" items={match.dealBreakers} />
      <TextList heading={heading} title="Why it matches" items={match.reasons} />
      <TextList heading={heading} title="Missing requirements" items={match.missingRequirements} />
    </div>
  );
}
