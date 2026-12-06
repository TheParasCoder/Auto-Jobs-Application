// Error codes and their HTTP statuses (30-api section 2). No Zod here: `@jaa/platform`'s AppError,
// the API error handler and the extension all read this table.

/** Code -> HTTP status. The single source of truth; ERROR_CODES and ErrorCode derive from it. */
export const ERROR_HTTP_STATUS = {
  validation_failed: 400,
  unauthenticated: 401,
  session_expired: 401,
  session_revoked: 401,
  refresh_reuse_detected: 401,
  forbidden: 403,
  origin_not_allowed: 403,
  not_found: 404,
  conflict: 409,
  version_conflict: 409,
  invalid_transition: 409,
  onboarding_incomplete: 409,
  cv_not_ready: 409,
  duplicate_application: 409,
  run_not_active: 409,
  run_expired: 409,
  consent_required: 409,
  consent_expired: 409,
  job_expired: 409,
  job_stale: 409,
  form_changed: 409,
  cap_exceeded: 409,
  grant_missing: 403,
  grant_expired: 403,
  grant_revoked: 403,
  feature_disabled: 403,
  kill_switch_engaged: 503,
  payload_too_large: 413,
  file_too_large: 413,
  unsupported_media_type: 415,
  file_unrecognized: 415,
  file_corrupt: 422,
  file_encrypted: 422,
  file_limits_exceeded: 422,
  url_rejected: 422,
  idempotency_key_required: 400,
  idempotency_key_reuse: 422,
  rate_limited: 429,
  auth_state_invalid: 400,
  auth_handoff_invalid: 400,
  auth_provider_error: 502,
  auth_cancelled: 400,
  email_not_verified: 403,
  redirect_not_allowed: 400,
  source_unavailable: 503,
  service_unavailable: 503,
  internal_error: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;
export type ErrorHttpStatus = (typeof ERROR_HTTP_STATUS)[ErrorCode];

export const ERROR_CODES = Object.keys(ERROR_HTTP_STATUS) as readonly ErrorCode[];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_HTTP_STATUS, value);
}

export function httpStatusForError(code: ErrorCode): ErrorHttpStatus {
  return ERROR_HTTP_STATUS[code];
}

/** JSON-safe detail values: ids, codes, counts and field paths only. Never PII. */
export type ErrorDetails = Readonly<Record<string, unknown>>;

export interface ErrorBody {
  code: ErrorCode;
  /** Safe to show to the user: no PII, tokens, SQL or stack traces. */
  message: string;
  details?: ErrorDetails;
  requestId: string;
}

/** The body of every non-2xx JSON response. */
export interface ErrorEnvelope {
  error: ErrorBody;
}

/** Codes after which the extension must treat the user as signed out (no refresh attempt). */
export const SIGNED_OUT_ERROR_CODES = [
  'session_revoked',
  'refresh_reuse_detected',
] as const satisfies readonly ErrorCode[];

/** One issue of a `validation_failed` response (`details.issues`). The message never echoes the value. */
export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}
