import type { ReactNode } from 'react';
import { assessExternalUrl, openExternal } from '../lib/navigation';

export interface ExternalLinkProps {
  href: string;
  children: ReactNode;
  /** Hide the "(hostname)" suffix when the hostname is already shown next to the link. */
  hideHostname?: boolean;
}

/**
 * The only way to render a link to another site: the destination is checked first, the hostname is
 * visible before the click, and the click opens a new tab (the panel itself never navigates).
 */
export function ExternalLink({ href, children, hideHostname = false }: ExternalLinkProps): ReactNode {
  const assessment = assessExternalUrl(href);
  if (!assessment.ok) {
    return (
      <span className="jaa-link-blocked">
        {children}{' '}
        <span className="jaa-hint">(link not available: the address did not pass the safety check)</span>
      </span>
    );
  }
  return (
    <a
      className="jaa-link"
      href={assessment.url}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(event) => {
        event.preventDefault();
        void openExternal(assessment.url);
      }}
    >
      {children}
      {hideHostname ? null : <span className="jaa-link__host"> ({assessment.hostname})</span>}
      <span className="jaa-visually-hidden"> (opens in a new tab)</span>
    </a>
  );
}
