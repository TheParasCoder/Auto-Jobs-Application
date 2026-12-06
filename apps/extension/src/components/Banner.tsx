import type { ReactNode } from 'react';
import { Button } from './Button';
import { Icon, type IconName } from './Icon';

export interface BannerProps {
  tone?: 'info' | 'success' | 'warning' | 'danger';
  title?: string;
  children?: ReactNode;
  /** A button or link shown under the text. */
  action?: ReactNode;
  onDismiss?: () => void;
  /** Replaces the tone's icon. */
  icon?: IconName;
}

const PREFIX = { info: 'Note', success: 'Done', warning: 'Warning', danger: 'Problem' } as const;
const ICON: Record<NonNullable<BannerProps['tone']>, IconName> = {
  info: 'info',
  success: 'check-circle',
  warning: 'alert',
  danger: 'alert',
};

/** A page-level message. `danger` interrupts (role="alert"); the others are polite (role="status"). */
export function Banner({ tone = 'info', title, children, action, onDismiss, icon }: BannerProps): ReactNode {
  return (
    <div className={`jaa-banner jaa-banner--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <span className="jaa-banner__icon">
        <Icon name={icon ?? ICON[tone]} size={20} />
      </span>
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
          <Icon name="close" size={16} />
        </Button>
      )}
    </div>
  );
}
