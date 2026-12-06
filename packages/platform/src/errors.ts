import { ERROR_HTTP_STATUS } from '@jaa/contracts';
import type { ErrorCode, ErrorDetails } from '@jaa/contracts';

export interface AppErrorOptions {
  /** JSON-safe ids, codes, counts and field paths. Never PII, tokens or SQL. */
  details?: ErrorDetails;
  /** The underlying failure, for logs only. It is never serialised to a client. */
  cause?: unknown;
}

/**
 * The one error type services throw. `message` is safe to show to the user; `code` picks the
 * HTTP status through the contracts table.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: ErrorDetails;

  constructor(code: ErrorCode, message?: string, options: AppErrorOptions = {}) {
    super(message ?? DEFAULT_MESSAGES[code] ?? 'The request could not be completed.', {
      cause: options.cause,
    });
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = ERROR_HTTP_STATUS[code];
    if (options.details !== undefined) this.details = options.details;
  }

  /** The client-facing shape, without the request id the HTTP layer adds. */
  toBody(): { code: ErrorCode; message: string; details?: ErrorDetails } {
    return {
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

const DEFAULT_MESSAGES: Partial<Record<ErrorCode, string>> = {
  validation_failed: 'The request is not valid.',
  unauthenticated: 'Sign in to continue.',
  session_expired: 'Your session has expired. Sign in again.',
  session_revoked: 'Your session has ended. Sign in again.',
  forbidden: 'You are not allowed to do this.',
  origin_not_allowed: 'This origin is not allowed.',
  not_found: 'Not found.',
  conflict: 'The request conflicts with the current state.',
  version_conflict: 'This item was changed elsewhere. Reload and try again.',
  feature_disabled: 'This feature is not available.',
  kill_switch_engaged: 'This action is temporarily switched off.',
  payload_too_large: 'The request is too large.',
  rate_limited: 'Too many requests. Try again later.',
  url_rejected: 'This link cannot be used.',
  source_unavailable: 'The source is temporarily unavailable.',
  service_unavailable: 'The service is temporarily unavailable.',
  internal_error: 'Something went wrong.',
};

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

export function appError(code: ErrorCode, message?: string, options?: AppErrorOptions): AppError {
  return new AppError(code, message, options);
}

/** Wraps anything thrown into an AppError; unknown failures become `internal_error` with the cause kept for logs. */
export function toAppError(value: unknown): AppError {
  return isAppError(value) ? value : new AppError('internal_error', undefined, { cause: value });
}

export function validationFailed(message?: string, details?: ErrorDetails): AppError {
  return new AppError('validation_failed', message, details ? { details } : {});
}

export function unauthenticated(message?: string): AppError {
  return new AppError('unauthenticated', message);
}

export function forbidden(message?: string): AppError {
  return new AppError('forbidden', message);
}

/** `what` is a resource kind ("application"), never an identifier taken from user input. */
export function notFound(what?: string): AppError {
  return new AppError('not_found', what ? `The ${what} was not found.` : undefined);
}

export function conflict(message?: string, details?: ErrorDetails): AppError {
  return new AppError('conflict', message, details ? { details } : {});
}

export function rateLimited(retryAfterSeconds?: number): AppError {
  return new AppError(
    'rate_limited',
    undefined,
    retryAfterSeconds !== undefined ? { details: { retryAfterSeconds } } : {},
  );
}

export function featureDisabled(message?: string): AppError {
  return new AppError('feature_disabled', message);
}

export function serviceUnavailable(message?: string, cause?: unknown): AppError {
  return new AppError('service_unavailable', message, { cause });
}

export function internalError(cause?: unknown): AppError {
  return new AppError('internal_error', undefined, { cause });
}
