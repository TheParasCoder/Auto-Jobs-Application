import type { ReactNode } from 'react';

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface BadgeProps {
  tone?: Tone;
  children: ReactNode;
  /** Extra explanation exposed as a tooltip. */
  title?: string;
}

// Status is never conveyed by colour alone: the text says it, and each tone has its own glyph.
const GLYPH: Record<Tone, string> = { neutral: '', info: 'i', success: '✓', warning: '!', danger: '×' };

export function Badge({ tone = 'neutral', children, title }: BadgeProps): ReactNode {
  return (
    <span className={`jaa-badge jaa-badge--${tone}`} title={title}>
      {GLYPH[tone] === '' ? null : (
        <span className="jaa-badge__glyph" aria-hidden="true">
          {GLYPH[tone]}
        </span>
      )}
      {children}
    </span>
  );
}
