// Pure mapping from what the transport saw to the outcomes of the provider contract. This file is
// the whole decision "was the application accepted?": it never guesses in favour of acceptance and
// never reports "nothing was sent" unless the transport is certain of it.
import { MAX_EXPLANATION_TEXT, MAX_ID_LENGTH } from '@jaa/contracts';

import type { ProviderHttpOutcome } from '../http/provider-http';
import type {
  JobRef,
  ProviderReceipt,
  ReadQuestionsErrorCode,
  ReadQuestionsResult,
  ReconcileResult,
  SubmitResult,
} from '../types';
import { SampleEmployerFieldErrorsSchema } from './schema';

type OkOutcome = Extract<ProviderHttpOutcome, { kind: 'ok' }>;
type HttpErrorOutcome = Extract<ProviderHttpOutcome, { kind: 'http_error' }>;
type FailedOutcome = Extract<ProviderHttpOutcome, { kind: 'failed' }>;

export interface OutcomeContext {
  job: JobRef;
  /** `ctx.clock.now()`: used only when an accepted answer carries no usable time of its own. */
  now: Date;
}

export type Acceptance =
  | { kind: 'accepted'; receipt: ProviderReceipt; acceptedAtFromProvider: boolean }
  /** A well-formed answer that does not carry the acceptance signal. */
  | { kind: 'no_signal'; detail: string }
  /** An answer that cannot be read at all. */
  | { kind: 'malformed'; detail: string };

const ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;
const SAFE_ID_PATTERN = /^[\x21-\x7e]+$/;
const FIELD_PATH_PATTERN = /^[A-Za-z0-9_.[\]-]{1,120}$/;
const MAX_FIELD_ERRORS_IN_DETAIL = 8;

/**
 * The 5xx answers the service itself documents (README, status table): exactly these pairs of
 * status and `error` code state that the request was not processed. Any other 5xx, also one with a
 * JSON `error` field, may come from a gateway that had already passed the request on.
 */
const SERVICE_5XX: ReadonlyMap<number, string> = new Map([
  [500, 'internal_error'],
  [503, 'unavailable'],
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function detailText(text: string): string {
  return text.length > MAX_EXPLANATION_TEXT ? text.slice(0, MAX_EXPLANATION_TEXT) : text;
}

function usableId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ID_LENGTH && SAFE_ID_PATTERN.test(value);
}

/**
 * Reads a 2xx answer. Accepted ONLY when the body is a JSON object with `status: "accepted"` and a
 * `receipt.id`: the provider's documented acceptance signal. The status line alone proves nothing.
 * The receipt keeps ids and the accepted time, nothing the candidate sent.
 */
export function readAcceptance(outcome: OkOutcome, context: OutcomeContext): Acceptance {
  if (outcome.bytes.byteLength === 0)
    return { kind: 'no_signal', detail: `http_${outcome.status}:empty_body` };
  const parsed = outcome.json();
  if (!parsed.ok) return { kind: 'malformed', detail: `http_${outcome.status}:invalid_json` };
  const body = parsed.value;
  if (!isRecord(body)) return { kind: 'malformed', detail: `http_${outcome.status}:unexpected_shape` };
  if (body['status'] !== 'accepted') {
    return { kind: 'no_signal', detail: `http_${outcome.status}:status_not_accepted` };
  }
  const receipt = body['receipt'];
  if (!isRecord(receipt) || receipt['id'] === undefined || receipt['id'] === null || receipt['id'] === '') {
    return { kind: 'no_signal', detail: `http_${outcome.status}:receipt_id_missing` };
  }
  if (!usableId(receipt['id'])) {
    return { kind: 'malformed', detail: `http_${outcome.status}:invalid_receipt_id` };
  }
  const stated = typeof receipt['acceptedAt'] === 'string' ? new Date(receipt['acceptedAt']) : null;
  const acceptedAtFromProvider = stated !== null && !Number.isNaN(stated.getTime());
  const summary: ProviderReceipt['summary'] = {
    tenant: context.job.tenant,
    sourceJobId: context.job.sourceJobId,
  };
  if (usableId(body['applicationId'])) summary['applicationId'] = body['applicationId'];
  return {
    kind: 'accepted',
    acceptedAtFromProvider,
    receipt: {
      providerReceiptId: receipt['id'],
      acceptedAt: (acceptedAtFromProvider ? stated : context.now).toISOString(),
      summary,
    },
  };
}

/** The `error` code of the service's documented error envelope; null for any other body (a proxy page, say). */
export function errorCodeOf(outcome: HttpErrorOutcome): string | null {
  const parsed = outcome.json();
  if (!parsed.ok || !isRecord(parsed.value)) return null;
  const code = parsed.value['error'];
  return typeof code === 'string' && ERROR_CODE_PATTERN.test(code) ? code : null;
}

function statusDetail(outcome: HttpErrorOutcome, code: string | null): string {
  return code === null ? `http_${outcome.status}` : `http_${outcome.status}:${code}`;
}

/** `field=code` pairs of a 422 answer. Paths and codes only: the service never echoes values, and neither do we. */
function fieldErrorsDetail(outcome: HttpErrorOutcome): string {
  const parsed = outcome.json();
  if (!parsed.ok || !isRecord(parsed.value)) return '';
  const fields = SampleEmployerFieldErrorsSchema.safeParse(parsed.value['fields']);
  if (!fields.success) return '';
  const pairs = fields.data
    .filter((entry) => FIELD_PATH_PATTERN.test(entry.field) && ERROR_CODE_PATTERN.test(entry.code))
    .slice(0, MAX_FIELD_ERRORS_IN_DETAIL)
    .map((entry) => `${entry.field}=${entry.code}`);
  return pairs.length === 0 ? '' : ` ${pairs.join(' ')}`;
}

function retryAfterOf(outcome: HttpErrorOutcome): number | null {
  if (outcome.retryAfterSeconds !== null) return outcome.retryAfterSeconds;
  const parsed = outcome.json();
  const stated = parsed.ok && isRecord(parsed.value) ? parsed.value['retryAfterSeconds'] : null;
  return typeof stated === 'number' && Number.isInteger(stated) && stated >= 0 && stated <= 86_400
    ? stated
    : null;
}

function submitFromHttpError(outcome: HttpErrorOutcome): SubmitResult {
  const { status } = outcome;
  const code = errorCodeOf(outcome);
  const detail = statusDetail(outcome, code);
  const rejected = (
    rejection: Extract<SubmitResult, { outcome: 'rejected' }>['code'],
    retryable: boolean,
    text: string = detail,
  ): SubmitResult => ({ outcome: 'rejected', code: rejection, retryable, detail: detailText(text) });

  if (status === 401 || status === 403) return rejected('unauthorized', false);
  if (status === 410) return rejected('job_closed', false);
  if (status === 409) return rejected(code === 'form_revision_mismatch' ? 'form_changed' : 'other', false);
  if (status === 422) return rejected('validation_failed', false, `${detail}${fieldErrorsDetail(outcome)}`);
  if (status === 429) {
    const seconds = retryAfterOf(outcome);
    return rejected(
      'rate_limited',
      true,
      seconds === null ? detail : `${detail} retry_after_seconds=${seconds}`,
    );
  }
  if (status >= 400 && status < 500) return rejected('other', false);
  // The service's own 5xx states that nothing was processed. Every other 5xx came from something
  // in between (a proxy, a gateway), whatever its body looks like: `502 {"error":"bad_gateway"}` is
  // what a gateway answers after the application has already arrived. That is not a refusal, and
  // must be reconciled before anything is sent again.
  if (code !== null && SERVICE_5XX.get(status) === code) return rejected('other', true);
  return { outcome: 'ambiguous', reason: 'no_acceptance_signal', detail };
}

function submitFromFailure(outcome: FailedOutcome): SubmitResult {
  // Certainly nothing left this process: no connection was ever established (refused URL or header,
  // refused connection, unfinished TLS handshake, abort or timeout before the connection).
  if (!outcome.sent) return { outcome: 'not_sent', detail: detailText(outcome.detail) };
  const ambiguous = (reason: Extract<SubmitResult, { outcome: 'ambiguous' }>['reason']): SubmitResult => ({
    outcome: 'ambiguous',
    reason,
    detail: detailText(outcome.detail),
  });
  switch (outcome.code) {
    case 'timeout':
      return ambiguous('timeout');
    case 'too_large':
    case 'invalid_response':
      return ambiguous('malformed_response');
    case 'redirect':
      return ambiguous('no_acceptance_signal');
    case 'aborted':
    case 'network':
    case 'blocked':
    case 'invalid_request':
      return ambiguous('connection_lost');
  }
}

/** The `SubmitResult` for the one POST that was made. */
export function submitResultFromOutcome(outcome: ProviderHttpOutcome, context: OutcomeContext): SubmitResult {
  switch (outcome.kind) {
    case 'ok': {
      const acceptance = readAcceptance(outcome, context);
      if (acceptance.kind === 'accepted') return { outcome: 'accepted', receipt: acceptance.receipt };
      return {
        outcome: 'ambiguous',
        reason: acceptance.kind === 'no_signal' ? 'no_acceptance_signal' : 'malformed_response',
        detail: detailText(acceptance.detail),
      };
    }
    case 'not_modified':
      return { outcome: 'ambiguous', reason: 'no_acceptance_signal', detail: 'http_304' };
    case 'http_error':
      return submitFromHttpError(outcome);
    case 'failed':
      return submitFromFailure(outcome);
  }
}

/**
 * The `ReconcileResult` for one lookup. `not_found` is the provider's guarantee that nothing was
 * received and makes a new send possible, so it is reported only for the documented answer
 * (404 with `error: "not_found"`); every other 404 is `unavailable`.
 */
export function reconcileResultFromOutcome(
  outcome: ProviderHttpOutcome,
  context: OutcomeContext,
): ReconcileResult {
  const unavailable = (detail: string): ReconcileResult => ({
    status: 'unavailable',
    detail: detailText(detail),
  });
  switch (outcome.kind) {
    case 'ok': {
      const acceptance = readAcceptance(outcome, context);
      if (acceptance.kind === 'accepted') return { status: 'accepted', receipt: acceptance.receipt };
      return unavailable(acceptance.detail);
    }
    case 'not_modified':
      return unavailable('http_304');
    case 'http_error': {
      const code = errorCodeOf(outcome);
      if (outcome.status === 404 && code === 'not_found') return { status: 'not_found' };
      if (outcome.status === 404) return unavailable('http_404:unrecognised_answer');
      return unavailable(statusDetail(outcome, code));
    }
    case 'failed':
      return unavailable(outcome.detail);
  }
}

export function readQuestionsError(code: ReadQuestionsErrorCode, detail: string): ReadQuestionsResult {
  return { status: 'error', code, detail: detailText(detail) };
}

/** The `ReadQuestionsResult` for a form request that did not produce a 2xx. */
export function readQuestionsErrorFromOutcome(
  outcome: Exclude<ProviderHttpOutcome, { kind: 'ok' }>,
): ReadQuestionsResult {
  if (outcome.kind === 'not_modified') return readQuestionsError('invalid_response', 'http_304');
  if (outcome.kind === 'http_error') {
    const detail = statusDetail(outcome, errorCodeOf(outcome));
    if (outcome.status === 404) return readQuestionsError('not_found', detail);
    if (outcome.status === 410) return readQuestionsError('job_closed', detail);
    if (outcome.status === 401 || outcome.status === 403) return readQuestionsError('unauthorized', detail);
    return readQuestionsError('upstream_error', detail);
  }
  switch (outcome.code) {
    case 'timeout':
    case 'aborted':
      return readQuestionsError('timeout', outcome.detail);
    case 'too_large':
    case 'invalid_response':
      return readQuestionsError('invalid_response', outcome.detail);
    case 'redirect':
    case 'blocked':
    case 'network':
    case 'invalid_request':
      return readQuestionsError('upstream_error', outcome.detail);
  }
}
