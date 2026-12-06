import type { ReactNode } from 'react';

export interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  /** Usually one Button. */
  action?: ReactNode;
}

export function EmptyState({ title, description, action }: EmptyStateProps): ReactNode {
  return (
    <div className="jaa-empty">
      <h2 className="jaa-empty__title">{title}</h2>
      {description === undefined ? null : <div className="jaa-empty__text">{description}</div>}
      {action === undefined ? null : <div className="jaa-empty__action">{action}</div>}
    </div>
  );
}
