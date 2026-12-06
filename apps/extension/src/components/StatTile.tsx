import type { ReactNode } from 'react';
import { formatNumber } from '../lib/format';
import { Icon, type IconName } from './Icon';

export type TileTone = 'violet' | 'teal' | 'amber' | 'sky';

export interface StatTileProps {
  /** What is counted, in two or three words: "New matches". */
  label: string;
  /** null: not known yet (shown as a dash and said in words). */
  value: number | null;
  tone: TileTone;
  icon: IconName;
  /** Makes the whole tile a button, e.g. to open the list behind the number. */
  onClick?: () => void;
  disabled?: boolean;
}

/** A colourful counter: a big number with a short label. The label always says what it means. */
export function StatTile({ label, value, tone, icon, onClick, disabled = false }: StatTileProps): ReactNode {
  const content = (
    <>
      <span className="jaa-tile__icon">
        <Icon name={icon} size={18} />
      </span>
      <span className="jaa-tile__value">
        {value === null ? (
          <>
            <span aria-hidden="true">–</span>
            <span className="jaa-visually-hidden">Not known yet:</span>
          </>
        ) : (
          formatNumber(value)
        )}
      </span>{' '}
      <span className="jaa-tile__label">{label}</span>
      {onClick === undefined ? null : <Icon name="arrow" size={16} className="jaa-tile__go" />}
    </>
  );
  const className = `jaa-tile jaa-tile--${tone}`;
  if (onClick === undefined) return <div className={className}>{content}</div>;
  return (
    <button type="button" className={`${className} jaa-tile--action`} onClick={onClick} disabled={disabled}>
      {content}
    </button>
  );
}

/** Lays tiles out two per row (one per row below 300 px). */
export function StatTileGrid({ label, children }: { label: string; children: ReactNode }): ReactNode {
  return (
    <div className="jaa-tiles" role="group" aria-label={label}>
      {children}
    </div>
  );
}
