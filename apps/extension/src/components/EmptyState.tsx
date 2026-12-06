import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  /** Usually one Button. */
  action?: ReactNode;
  /** The friendly picture at the top. Default "sparkle". */
  icon?: IconName;
}

/** "Nothing here yet", said kindly, with the one thing to do next. */
export function EmptyState({ title, description, action, icon = 'sparkle' }: EmptyStateProps): ReactNode {
  return (
    <div className="jaa-empty">
      <span className="jaa-empty__art">
        <Icon name={icon} size={28} />
      </span>
      <h2 className="jaa-empty__title">{title}</h2>
      {description === undefined ? null : <div className="jaa-empty__text">{description}</div>}
      {action === undefined ? null : <div className="jaa-empty__action">{action}</div>}
    </div>
  );
}
