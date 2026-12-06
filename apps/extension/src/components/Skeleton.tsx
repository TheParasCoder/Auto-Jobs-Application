import type { ReactNode } from 'react';

export interface SkeletonProps {
  lines?: number;
  /** What is loading, for assistive technology. */
  label?: string;
}

export function Skeleton({ lines = 3, label = 'Loading' }: SkeletonProps): ReactNode {
  return (
    <div className="jaa-skeleton" role="status" aria-busy="true">
      <span className="jaa-visually-hidden">{label}…</span>
      {Array.from({ length: lines }, (_unused, index) => (
        <span key={index} className="jaa-skeleton__line" aria-hidden="true" />
      ))}
    </div>
  );
}
