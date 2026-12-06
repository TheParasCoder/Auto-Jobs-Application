import type { ReactNode } from 'react';
import type { JobSourceKind, JobStatus, MatchClass, MatchResult, RouteInfo } from '@jaa/contracts';
import { Badge, Icon, type IconName } from '../../components';
import { formatPercent } from '../../lib/format';
import {
  JOB_STATUS_LABEL,
  matchTier,
  reasonChips,
  ROUTE_ORIGIN_LABEL,
  ROUTE_TYPE_LABEL,
  scorePercent,
} from './labels';

/** Small icons this screen needs that the shared set does not have (decorative, aria-hidden). */
export function FjIcon({ name, size = 16 }: { name: 'pin' | 'bookmark'; size?: number }): ReactNode {
  return (
    <svg
      className="jaa-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      {name === 'pin' ? (
        <>
          <path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z" />
          <circle cx="12" cy="9.5" r="2.5" />
        </>
      ) : (
        <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4.5L5 21V4a1 1 0 0 1 1-1z" />
      )}
    </svg>
  );
}

/** "Great match 83%": colour by score, always with words. */
export function MatchBadge({
  score,
  classification,
}: {
  score: number;
  classification: MatchClass;
}): ReactNode {
  const { tier, label } = matchTier(score, classification);
  return (
    <span className={`jaa-fj-match jaa-fj-match--${tier}`}>
      {label}
      {tier === 'low' ? null : (
        <>
          {' '}
          <span className="jaa-fj-match__score">{scorePercent(score)}</span>
        </>
      )}
    </span>
  );
}

const ROUTE_ICON: Readonly<Record<RouteInfo['type'], IconName>> = {
  native: 'sparkle',
  external: 'external',
  unknown: 'alert',
};

/** "Easy apply" or "Company site". Unknown shows nothing on a card, the job view says it in words. */
export function RouteChip({
  route,
  showUnknown = false,
}: {
  route: RouteInfo;
  showUnknown?: boolean;
}): ReactNode {
  if (route.type === 'unknown' && !showUnknown) return null;
  const { label, tone } = ROUTE_TYPE_LABEL[route.type];
  // Same look as a Badge, with a small picture instead of the bare "i" glyph.
  return (
    <span className={`jaa-badge jaa-badge--${tone} jaa-fj-route-chip`}>
      <Icon name={ROUTE_ICON[route.type]} size={14} />
      <span>{label}</span>
    </span>
  );
}

/** The route plus, in plain words, where we learned it. */
export function RouteBadge({ route }: { route: RouteInfo }): ReactNode {
  return (
    <span className="jaa-fj-route">
      <RouteChip route={route} showUnknown />{' '}
      {/* The evidence detail is written for machines ("apply link stays on the board host"): it is only a tooltip. */}
      <span className="jaa-hint" title={route.evidence.detail === '' ? undefined : route.evidence.detail}>
        {route.evidence.source === 'none'
          ? 'We could not tell yet.'
          : `We know this from ${ROUTE_ORIGIN_LABEL[route.evidence.source]}.`}
      </span>
    </span>
  );
}

/** Only a job you added yourself gets a chip; jobs from our lists need no label. */
export function SourceBadge({ kind }: { kind: JobSourceKind }): ReactNode {
  return kind === 'manual' ? (
    <Badge tone="neutral" title="You added this job yourself.">
      Added by you
    </Badge>
  ) : null;
}

export function JobStatusBadge({ status }: { status: JobStatus }): ReactNode {
  const entry = JOB_STATUS_LABEL[status];
  return entry === null ? null : <Badge tone={entry.tone}>{entry.label}</Badge>;
}

/** "Fortinet" "Dubai" "5+ yrs": why it fits, in two or three words. */
export function ReasonChips({ match }: { match: MatchResult }): ReactNode {
  const chips = reasonChips(match);
  if (chips.length === 0) return null;
  return (
    <ul className="jaa-fj-reasons" aria-label="Why it fits">
      {chips.map((chip) => (
        <li key={chip} className="jaa-fj-reason">
          <span aria-hidden="true">✓ </span>
          {chip}
        </li>
      ))}
    </ul>
  );
}

type HeadingTag = 'h4' | 'h5';

function TextList({
  title,
  items,
  heading: Heading,
  tone,
}: {
  title: string;
  items: readonly string[];
  heading: HeadingTag;
  tone: 'good' | 'miss' | 'stop';
}): ReactNode {
  if (items.length === 0) return null;
  return (
    <div className={`jaa-fj-why jaa-fj-why--${tone}`}>
      <Heading className="jaa-fj-subheading">{title}</Heading>
      <ul className="jaa-fj-list">
        {items.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/** The match in the job view: badge, how sure we are, and the reasons behind it. */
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
      <div className="jaa-row">
        <MatchBadge score={match.score} classification={match.classification} />
      </div>
      <p className="jaa-hint">
        Match score {scorePercent(match.score)}. We could check {formatPercent(match.coverage)} of the facts.
      </p>
      <TextList heading={heading} tone="stop" title="Not for you because" items={match.dealBreakers} />
      <TextList heading={heading} tone="good" title="Why it fits" items={match.reasons} />
      <TextList heading={heading} tone="miss" title="You may be missing" items={match.missingRequirements} />
    </div>
  );
}
