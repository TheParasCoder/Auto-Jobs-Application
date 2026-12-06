// The provider contract (10-domain section 9). Adapters are the only code that talks to a job source;
// what an adapter may actually do for a tenant is decided elsewhere (grants + effective policy).
import type { AppEnv, Capability, FormSchema, Posting, ProviderId } from '@jaa/contracts';
import type { Clock, Logger } from '@jaa/platform';

/**
 * The part of the validated config an adapter may see. Fixture URLs are set only where fixtures are
 * enabled (development, tests, staging) and are always null in production; an adapter that is given
 * one in production refuses before any I/O.
 */
export interface ProviderEnvironment {
  env: AppEnv;
  /** Root of the provider feed fixtures (no trailing slash needed); replaces the real provider origins. */
  feedsBaseUrl: string | null;
  sampleEmployerBaseUrl: string | null;
  sampleEmployerApiKey: string | null;
}

export interface ProviderContext {
  /**
   * Read for timestamps, durations and time limits. It never decides whether or how long an adapter
   * waits: the rate limit and the retry pauses use the clock and the `sleep` the adapter was built with.
   */
  clock: Clock;
  logger: Logger;
  environment: ProviderEnvironment;
  signal?: AbortSignal;
}

/** One configured board (a `source_boards` row, or an operator entry that is not stored yet: id null). */
export interface BoardRef {
  id: string | null;
  provider: ProviderId;
  /** Greenhouse board token, Lever site, Ashby job-board name, sample-employer tenant. */
  tenant: string;
  /** Lever and Ashby payloads carry no company name: it comes from here. */
  companyName: string;
  /** Lever instance; null = the provider's default (US). */
  region: 'us' | 'eu' | null;
  /** Validator stored from the last successful refresh; sent as `If-None-Match`. */
  etag: string | null;
}

export interface JobRef {
  provider: ProviderId;
  tenant: string;
  sourceJobId: string;
}

export type DiscoverErrorCode =
  'not_found' | 'rate_limited' | 'timeout' | 'upstream_error' | 'invalid_response' | 'blocked';

export type DiscoverResult =
  | {
      status: 'ok';
      /**
       * Every usable posting of the board. Together with `skippedIds` this is the complete listing:
       * a posting may be marked as missing only when its id is in neither list AND every skipped
       * item could be named (`skipped === skippedIds.length`). The bundled adapters never return
       * `ok` when all items were rejected (that is `invalid_response` / `all_items_rejected`).
       */
      postings: Posting[];
      /** The provider's validator. Null whenever `skipped > 0`, so a bad parse is never pinned by a 304. */
      etag: string | null;
      /** Postings that failed validation and were left out. */
      skipped: number;
      /**
       * Source ids of skipped items, as far as an id could be read from the raw item: these postings
       * are still listed by the provider and must NOT be treated as removed. Unique, and never the id
       * of a posting in `postings`. May name fewer items than `skipped` counts.
       */
      skippedIds?: string[];
    }
  | { status: 'not_modified' }
  | {
      status: 'error';
      code: DiscoverErrorCode;
      retryAfterSeconds: number | null;
      /** Safe to store and log: a status or a reason, never a URL, a body or personal data. */
      detail: string;
    };

export type ReadQuestionsErrorCode =
  'not_found' | 'job_closed' | 'unauthorized' | 'timeout' | 'upstream_error' | 'invalid_response';

export type ReadQuestionsResult =
  { status: 'ok'; form: FormSchema } | { status: 'error'; code: ReadQuestionsErrorCode; detail: string };

export type SubmitAnswerValue = string | number | boolean | string[];

export interface SubmitRequest {
  job: JobRef;
  idempotencyKey: string;
  formRevision: string;
  answers: { questionId: string; value: SubmitAnswerValue }[];
  candidate: { fullName: string; email: string; phone: string | null };
  resume: { filename: string; sha256: string; bytes: Uint8Array };
  timeoutMs: number;
}

export interface ProviderReceipt {
  providerReceiptId: string;
  /** ISO-8601 UTC. */
  acceptedAt: string;
  /** Redacted: ids, counts and flags only. */
  summary: Record<string, string | number | boolean>;
}

export type SubmitRejectionCode =
  'job_closed' | 'form_changed' | 'validation_failed' | 'unauthorized' | 'rate_limited' | 'other';

export type SubmitAmbiguityReason =
  'timeout' | 'connection_lost' | 'no_acceptance_signal' | 'malformed_response';

/** An HTTP 2xx is not acceptance: `accepted` needs the provider-defined acceptance signal. */
export type SubmitResult =
  | { outcome: 'accepted'; receipt: ProviderReceipt }
  | { outcome: 'rejected'; code: SubmitRejectionCode; retryable: boolean; detail: string }
  /** Failed before any byte left: safe to retry. */
  | { outcome: 'not_sent'; detail: string }
  /** The request may have reached the provider: reconcile before anything is sent again. */
  | { outcome: 'ambiguous'; reason: SubmitAmbiguityReason; detail: string };

export interface ReconcileRequest {
  job: JobRef;
  idempotencyKey: string;
  timeoutMs: number;
}

export type ReconcileResult =
  | { status: 'accepted'; receipt: ProviderReceipt }
  | { status: 'not_found' }
  | { status: 'unavailable'; detail: string };

export interface ProviderAdapter {
  id: ProviderId;
  displayName: string;
  /** What the bundled code can do at all. */
  capabilities: readonly Capability[];
  /** The fixed endpoint allowlist (`host` or `host:port`) for this environment. */
  hosts(environment: ProviderEnvironment): string[];
  discover?(ctx: ProviderContext, board: BoardRef): Promise<DiscoverResult>;
  readQuestions?(ctx: ProviderContext, job: JobRef): Promise<ReadQuestionsResult>;
  submit?(ctx: ProviderContext, request: SubmitRequest): Promise<SubmitResult>;
  reconcile?(ctx: ProviderContext, request: ReconcileRequest): Promise<ReconcileResult>;
  /** The contract type exists; no adapter implements it. */
  profileWrite?: never;
}

export interface ProviderRegistry {
  get(id: ProviderId): ProviderAdapter | null;
  list(): ProviderAdapter[];
}
