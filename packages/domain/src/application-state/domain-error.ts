import type { ErrorCode } from '@jaa/contracts';

/** The contract error codes a domain rule can raise. Servers map them 1:1 onto `AppError`. */
export type DomainErrorCode = Extract<ErrorCode, 'invalid_transition'>;

/**
 * A rule violation raised by pure domain code. The domain has no platform dependency, so this is
 * not `AppError`; `code` is a contract error code and `message` is safe to show.
 */
export class DomainError extends Error {
  readonly code: DomainErrorCode;
  readonly details: Readonly<Record<string, string>>;

  constructor(code: DomainErrorCode, message: string, details: Readonly<Record<string, string>> = {}) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.details = details;
  }
}

export function isDomainError(value: unknown): value is DomainError {
  return value instanceof DomainError;
}
