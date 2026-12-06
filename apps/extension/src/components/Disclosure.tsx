import type { ReactNode } from 'react';
import { Icon } from './Icon';

export interface DisclosureProps {
  /** The always-visible line. Default "More options". */
  summary?: string;
  /** One short line under the summary, e.g. "Ranking, limits and rules". */
  hint?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}

/**
 * Hides advanced settings until asked for. Built on <details>, so it opens with Enter or Space and
 * its state is announced without extra code.
 */
export function Disclosure({
  summary = 'More options',
  hint,
  children,
  defaultOpen = false,
}: DisclosureProps): ReactNode {
  return (
    <details className="jaa-disclosure" open={defaultOpen || undefined}>
      <summary className="jaa-disclosure__summary">
        <span className="jaa-disclosure__text">
          <span className="jaa-disclosure__title">{summary}</span>
          {hint === undefined ? null : <span className="jaa-disclosure__hint">{hint}</span>}
        </span>
        <Icon name="chevron" size={18} className="jaa-disclosure__chevron" />
      </summary>
      <div className="jaa-disclosure__body">{children}</div>
    </details>
  );
}
