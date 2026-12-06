// The head row of a details card: a coloured icon bubble, the title, and one small action ("Edit").
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../components';
import './review-cv.css';

export type HeadTone = 'violet' | 'teal' | 'amber' | 'sky';

export interface CardHeadProps {
  /** Id of the heading, for `aria-labelledby` of the card. */
  id: string;
  icon: IconName;
  tone: HeadTone;
  title: string;
  /** A number shown after the title, e.g. how many jobs are listed. */
  count?: number;
  action?: ReactNode;
}

export function CardHead({ id, icon, tone, title, count, action }: CardHeadProps): ReactNode {
  return (
    <div className="jaa-rc-head">
      <span className={`jaa-rc-head__icon jaa-rc-head__icon--${tone}`}>
        <Icon name={icon} size={20} />
      </span>
      <h4 id={id} className="jaa-rc-head__title" tabIndex={-1}>
        {title}
        {count === undefined ? null : <span className="jaa-rc-head__count"> ({count})</span>}
      </h4>
      {action === undefined ? null : <div className="jaa-rc-head__action">{action}</div>}
    </div>
  );
}

/** "Please check": shown next to a value that was read with low certainty and is not confirmed yet. */
export function needsCheck(item: { confidence: number | null; confirmed: boolean }): boolean {
  return !item.confirmed && item.confidence !== null && item.confidence < 0.6;
}

export function CheckBadge(): ReactNode {
  return (
    <span className="jaa-badge jaa-badge--warning jaa-rc-check">
      <span className="jaa-badge__glyph" aria-hidden="true">
        !
      </span>
      Please check
    </span>
  );
}
