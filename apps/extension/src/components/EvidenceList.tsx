import type { ReactNode } from 'react';
import { formatPercent } from '../lib/format';

export interface EvidenceItem {
  /** The snippet, verbatim. Rendered as text, never as HTML. */
  text: string;
  /** Where it comes from, e.g. "CV, page 1" or "Your answer". */
  source?: string | null;
  /** 0..1 */
  confidence?: number | null;
}

export interface EvidenceListProps {
  items: readonly EvidenceItem[];
  /** Accessible name of the list. */
  label?: string;
  emptyText?: string;
}

function confidenceWord(confidence: number): string {
  if (confidence >= 0.8) return 'High';
  if (confidence >= 0.5) return 'Medium';
  return 'Low';
}

export function EvidenceList({
  items,
  label = 'Where we found it',
  emptyText = 'No supporting text was found.',
}: EvidenceListProps): ReactNode {
  if (items.length === 0) return <p className="jaa-hint">{emptyText}</p>;
  return (
    <ul className="jaa-evidence" aria-label={label}>
      {items.map((item, index) => (
        <li key={`${index}-${item.text.slice(0, 24)}`} className="jaa-evidence__item">
          <q className="jaa-evidence__text">{item.text}</q>
          {(item.source ?? null) === null && (item.confidence ?? null) === null ? null : (
            <span className="jaa-evidence__meta">
              {item.source ?? null}
              {(item.source ?? null) !== null && (item.confidence ?? null) !== null ? ' · ' : null}
              {item.confidence === undefined || item.confidence === null
                ? null
                : `${confidenceWord(item.confidence)} confidence (${formatPercent(item.confidence)})`}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
