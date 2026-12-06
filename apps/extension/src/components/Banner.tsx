import type { ReactNode } from 'react';
import { Button } from './Button';

export interface BannerProps {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  title?: string;
  children?: ReactNode;
  /** A button or link shown under the text. */
  action?: ReactNode;
  onDismiss?: () => void;
}

const PREFIX = { info: 'Note', success: 'Done', warning: 'Warning', danger: 'Problem' } as const;

/** A page-level message. `danger` interrupts (role="alert"); the others are polite (role="status"). */
export function Banner({ tone = 'info', title, children, action, onDismiss }: BannerProps): ReactNode {
  return (
    <div className={`jaa-banner jaa-banner--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <div className="jaa-banner__body">
        <p className="jaa-banner__title">
          <span className="jaa-visually-hidden">{PREFIX[tone]}: </span>
          {title}
        </p>
        {children === undefined ? null : <div className="jaa-banner__text">{children}</div>}
        {action === undefined ? null : <div className="jaa-banner__action">{action}</div>}
      </div>
      {onDismiss === undefined ? null : (
        <Button variant="ghost" size="sm" onClick={onDismiss} aria-label="Dismiss message">
          <span aria-hidden="true">×</span>
        </Button>
      )}
    </div>
  );
}
