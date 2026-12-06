import type { ReactNode } from 'react';
import { ApiError } from '../lib/api-client';
import { Button } from './Button';
import { Icon } from './Icon';

export interface ErrorStateProps {
  /** Usually an ApiError; its message is written for users. Anything else gets a generic text. */
  error: unknown;
  title?: string;
  onRetry?: () => void;
  /** Disables the retry button (for example while offline). */
  retryDisabled?: boolean;
}

/** User-safe text for any thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}

export function ErrorState({
  error,
  title = 'This could not be loaded',
  onRetry,
  retryDisabled = false,
}: ErrorStateProps): ReactNode {
  const requestId = error instanceof ApiError ? error.requestId : undefined;
  return (
    <div className="jaa-error-state" role="alert">
      <span className="jaa-empty__art">
        <Icon name="alert" size={26} />
      </span>
      <h2 className="jaa-empty__title">{title}</h2>
      <p className="jaa-empty__text">{errorMessage(error)}</p>
      {requestId === undefined ? null : <p className="jaa-hint">Reference: {requestId}</p>}
      {onRetry === undefined ? null : (
        <div className="jaa-empty__action">
          <Button variant="soft" onClick={onRetry} disabled={retryDisabled}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}
