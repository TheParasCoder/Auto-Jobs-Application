// One place that turns anything thrown into the contracts error envelope (30-api section 2).
import type { ErrorCode, ErrorDetails, ErrorEnvelope, ValidationIssue } from '@jaa/contracts';
import { ERROR_HTTP_STATUS } from '@jaa/contracts';
import { AppError, isAppError } from '@jaa/platform';
import type { z } from 'zod';

export type RequestPart = 'params' | 'query' | 'body';

const MAX_ISSUES = 25;
const MAX_ISSUE_TEXT = 200;

/** A request part did not match the route's schema. Becomes `validation_failed` with field paths. */
export class RequestValidationError extends Error {
  readonly part: RequestPart;
  readonly issues: readonly ValidationIssue[];

  constructor(part: RequestPart, error: z.ZodError) {
    super(`Invalid request ${part}`);
    this.name = 'RequestValidationError';
    this.part = part;
    // Paths, codes and Zod's own messages only: they describe the expected shape and never echo the value.
    this.issues = error.issues.slice(0, MAX_ISSUES).map((issue) => ({
      path: [part, ...issue.path.map(String)].join('.').slice(0, MAX_ISSUE_TEXT),
      code: issue.code,
      message: issue.message.slice(0, MAX_ISSUE_TEXT),
    }));
  }
}

/**
 * A handler returned something its route's response schema rejects. This is a server bug: the client
 * sees `internal_error`; the log gets the route and the offending paths (never the values).
 */
export class ResponseContractError extends Error {
  readonly routeId: string;

  constructor(routeId: string, error: z.ZodError) {
    const paths = error.issues
      .slice(0, MAX_ISSUES)
      .map((issue) => `${issue.path.map(String).join('.') || '(root)'}:${issue.code}`)
      .join(', ');
    super(`Response of route ${routeId} does not match its schema [${paths}]`);
    this.name = 'ResponseContractError';
    this.routeId = routeId;
  }
}

export interface ErrorResponse {
  readonly status: number;
  readonly code: ErrorCode;
  readonly message: string;
  readonly details?: ErrorDetails;
  /** Extra response headers (Retry-After). */
  readonly headers: Readonly<Record<string, string>>;
  /** True when the failure is ours (5xx): log it as an error with the cause. */
  readonly unexpected: boolean;
}

function fromCode(code: ErrorCode, message?: string, details?: ErrorDetails): ErrorResponse {
  const error = new AppError(code, message, details === undefined ? {} : { details });
  return fromAppError(error);
}

function fromAppError(error: AppError): ErrorResponse {
  const headers: Record<string, string> = {};
  const retryAfter = error.details?.['retryAfterSeconds'];
  if (error.code === 'rate_limited' && typeof retryAfter === 'number' && Number.isFinite(retryAfter)) {
    headers['Retry-After'] = String(Math.max(1, Math.ceil(retryAfter)));
  }
  return {
    status: error.httpStatus,
    code: error.code,
    message: error.message,
    ...(error.details === undefined ? {} : { details: error.details }),
    headers,
    unexpected: error.httpStatus >= 500,
  };
}

// The framework's own client errors, by their `code`. Their messages can quote request content
// (a media type, a URL fragment), so only the code is used and our own wording is sent.
const FRAMEWORK_CODES: Readonly<Record<string, ErrorCode>> = {
  FST_ERR_CTP_BODY_TOO_LARGE: 'payload_too_large',
  FST_ERR_CTP_INVALID_MEDIA_TYPE: 'unsupported_media_type',
  FST_ERR_CTP_INVALID_CONTENT_LENGTH: 'validation_failed',
  FST_ERR_CTP_INVALID_JSON_BODY: 'validation_failed',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'validation_failed',
  FST_ERR_BAD_URL: 'validation_failed',
  FST_REQ_FILE_TOO_LARGE: 'file_too_large',
  FST_INVALID_MULTIPART_CONTENT_TYPE: 'unsupported_media_type',
};

const FRAMEWORK_MESSAGES: Partial<Record<string, string>> = {
  FST_ERR_CTP_INVALID_JSON_BODY: 'The request body is not valid JSON.',
  FST_ERR_CTP_EMPTY_JSON_BODY: 'The request body is empty.',
  FST_ERR_BAD_URL: 'The request address is not valid.',
};

const STATUS_CODES: Readonly<Record<number, ErrorCode>> = {
  400: 'validation_failed',
  401: 'unauthenticated',
  403: 'forbidden',
  404: 'not_found',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
};

function frameworkError(error: unknown): ErrorResponse | null {
  if (typeof error !== 'object' || error === null) return null;
  const { statusCode, code } = error as { statusCode?: unknown; code?: unknown };
  if (typeof statusCode !== 'number' || statusCode < 400 || statusCode >= 500) return null;
  const known = typeof code === 'string' ? FRAMEWORK_CODES[code] : undefined;
  const mapped = known ?? STATUS_CODES[statusCode] ?? 'validation_failed';
  return fromCode(mapped, typeof code === 'string' ? FRAMEWORK_MESSAGES[code] : undefined);
}

/** Maps anything thrown while handling a request. Unknown failures never leak their message. */
export function toErrorResponse(error: unknown): ErrorResponse {
  if (isAppError(error)) return fromAppError(error);
  if (error instanceof RequestValidationError) {
    return fromCode('validation_failed', undefined, { part: error.part, issues: error.issues });
  }
  return frameworkError(error) ?? fromCode('internal_error');
}

export function errorEnvelope(response: ErrorResponse, requestId: string): ErrorEnvelope {
  return {
    error: {
      code: response.code,
      message: response.message,
      ...(response.details === undefined ? {} : { details: response.details }),
      requestId,
    },
  };
}

/** For the rare path that has no Fastify reply object (framework-level errors). */
export function envelopeFor(code: ErrorCode, requestId: string): { status: number; body: ErrorEnvelope } {
  return { status: ERROR_HTTP_STATUS[code], body: errorEnvelope(fromCode(code), requestId) };
}

const MAX_CAUSE_DEPTH = 4;
const MAX_STACK_FRAMES = 12;

/**
 * What the log gets about a failure: type, codes and stack frames, down the cause chain. The MESSAGE
 * of a foreign error is deliberately left out: a database driver puts the failed statement and its
 * parameters there, which is user data. Our own error types are worded by us and are kept.
 */
export function describeError(error: unknown, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: typeof error };
  const out: Record<string, unknown> = { type: error.name };
  const extra = error as { code?: unknown; constraint?: unknown; statusCode?: unknown };
  if (typeof extra.code === 'string' || typeof extra.code === 'number') out['code'] = extra.code;
  if (typeof extra.constraint === 'string') out['constraint'] = extra.constraint;
  if (typeof extra.statusCode === 'number') out['statusCode'] = extra.statusCode;
  if (
    error instanceof AppError ||
    error instanceof ResponseContractError ||
    error instanceof RequestValidationError
  ) {
    out['detail'] = error.message;
  }
  if (typeof error.stack === 'string') {
    out['frames'] = error.stack
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .slice(0, MAX_STACK_FRAMES)
      .map((line) => line.trim());
  }
  if (error.cause !== undefined && depth < MAX_CAUSE_DEPTH)
    out['cause'] = describeError(error.cause, depth + 1);
  return out;
}
