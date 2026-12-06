// The adapter for the sample employer: the one integration this project owns end to end, written
// against fixtures/src/sample-employer/README.md. It is a fixture integration and does not exist in
// production: the registry never registers it there and every method refuses before any I/O.
import type { Clock } from '@jaa/platform';
import { isAppError, sha256Hex } from '@jaa/platform';

import type { BackoffPolicy } from '../http/backoff';
import { createEndpointClients } from '../http/endpoint-clients';
import { createProviderHttp, PROVIDER_HTTP_MAX_TIMEOUT_MS } from '../http/provider-http';
import type { ProviderHttpOutcome, ProviderHttpRequest } from '../http/provider-http';
import type { Sleep } from '../http/sleep';
import type { RateLimit } from '../http/token-bucket';
import {
  collectPostings,
  discoverError,
  discoverErrorFromOutcome,
  JobsEnvelopeSchema,
  listingResult,
  readJsonListing,
} from '../normalize/feed';
import type {
  DiscoverResult,
  JobRef,
  ProviderAdapter,
  ProviderContext,
  ReadQuestionsResult,
  ReconcileRequest,
  ReconcileResult,
  SubmitAnswerValue,
  SubmitRequest,
  SubmitResult,
} from '../types';
import {
  isSampleEmployerPathId,
  resolveSampleEmployerEndpoint,
  SAMPLE_EMPLOYER_IDEMPOTENCY_KEY_PATTERN,
} from './endpoint';
import type { SampleEmployerEndpoint } from './endpoint';
import {
  readQuestionsError,
  readQuestionsErrorFromOutcome,
  reconcileResultFromOutcome,
  submitResultFromOutcome,
} from './outcomes';
import { mapSampleEmployerJob } from './posting';
import { SampleEmployerFormSchema, SampleEmployerJobSchema } from './schema';

export const SAMPLE_EMPLOYER_PROVIDER_ID = 'sample_employer';

export interface SampleEmployerHttpTuning {
  /** Per attempt, for listing, form and lookup. A submit uses the timeout of its request. */
  timeoutMs: number;
  /** Cap on a response body. */
  maxBytes: number;
  rateLimit: RateLimit;
  maxConcurrent: number;
  /** Extra attempts for the listing and the form (GET). Submit and lookup are never repeated here. */
  readRetries: number;
  backoff: BackoffPolicy;
}

export const SAMPLE_EMPLOYER_HTTP_DEFAULTS: SampleEmployerHttpTuning = {
  timeoutMs: 15_000,
  maxBytes: 4 * 1_048_576,
  rateLimit: { perSecond: 5, burst: 10 },
  maxConcurrent: 2,
  readRetries: 2,
  backoff: { baseMs: 500, maxMs: 8_000 },
};

export interface SampleEmployerAdapterOptions {
  http?: Partial<SampleEmployerHttpTuning>;
  /**
   * Time source of the rate limiter and of `Retry-After` dates. Default: the system clock. The
   * clock of a call (`ctx.clock`) is read for timestamps and durations only and never decides
   * whether or how long the adapter waits.
   */
  clock?: Clock;
  /** How a pause is waited. Default: a real timer, whatever the clocks are. Tests pass their own. */
  sleep?: Sleep;
  /** Jitter source in [0, 1). */
  random?: () => number;
  userAgent?: string;
}

const JSON_ACCEPT = { accept: 'application/json' } as const;

function signalOf(ctx: ProviderContext): { signal?: AbortSignal } {
  return ctx.signal === undefined ? {} : { signal: ctx.signal };
}

/** Why a job reference cannot be turned into a request path, or null when it can. */
function jobRefProblem(job: JobRef): string | null {
  if (job.provider !== SAMPLE_EMPLOYER_PROVIDER_ID) return 'wrong_provider';
  if (!isSampleEmployerPathId(job.tenant)) return 'invalid_tenant';
  if (!isSampleEmployerPathId(job.sourceJobId)) return 'invalid_job_id';
  return null;
}

/** What the contract allows as an answer and JSON carries unchanged. */
function isSubmitAnswerValue(value: unknown): value is SubmitAnswerValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (Array.isArray(value) && value.every((entry) => typeof entry === 'string'))
  );
}

/**
 * A caller's timeout as the hardened fetch accepts it: whole milliseconds from 1 ms to 120 s. A
 * value outside that range is brought into it, and one that is no number becomes `fallback`, so a
 * request can never fail (again and again) just because of the timeout it was given.
 */
function requestTimeoutMs(timeoutMs: unknown, fallback: number): number {
  if (typeof timeoutMs !== 'number' || Number.isNaN(timeoutMs)) return fallback;
  return Math.min(PROVIDER_HTTP_MAX_TIMEOUT_MS, Math.max(1, Math.trunc(timeoutMs)));
}

/**
 * The endpoint, or the reason it cannot be used. Only `feature_disabled` (production, or no address
 * configured) is thrown on: that is the adapter not existing here. An address that is set but
 * unusable is an answer the caller can act on, not an exception after "sending" was recorded.
 */
function usableEndpoint(
  environment: ProviderContext['environment'],
): { ok: true; endpoint: SampleEmployerEndpoint } | { ok: false; detail: string } {
  try {
    return { ok: true, endpoint: resolveSampleEmployerEndpoint(environment) };
  } catch (error) {
    if (isAppError(error) && error.code === 'feature_disabled') throw error;
    return { ok: false, detail: 'endpoint_not_usable' };
  }
}

function jobPath(endpoint: SampleEmployerEndpoint, job: JobRef): string {
  return `${endpoint.baseUrl}/api/v1/tenants/${encodeURIComponent(job.tenant)}/jobs/${encodeURIComponent(job.sourceJobId)}`;
}

/**
 * discover, readQuestions, submit and reconcile against `environment.sampleEmployerBaseUrl` with the
 * tenant key. Create it once per process: the rate limit and the concurrency bound live in the
 * instance (one HTTP client per endpoint, kept for its whole life, whatever context a call brings).
 * Throws RangeError at once for unusable tuning.
 *
 * `submit` makes exactly one POST with the `Idempotency-Key` header and never repeats it. It reports
 * `accepted` only for the provider's acceptance signal; whatever may have reached the provider
 * without that signal is `ambiguous` and must be reconciled before anything is sent again. Apart
 * from `feature_disabled` it never rejects: a request that cannot be built is `not_sent`.
 */
export function createSampleEmployerAdapter(options: SampleEmployerAdapterOptions = {}): ProviderAdapter {
  const tuning: SampleEmployerHttpTuning = { ...SAMPLE_EMPLOYER_HTTP_DEFAULTS, ...options.http };
  const clientFor = createEndpointClients((access) =>
    createProviderHttp({
      allowHosts: access.hosts,
      allowLoopbackHttp: access.allowLoopbackHttp,
      trustedInternalOrigins: access.trustedInternalOrigins,
      timeoutMs: tuning.timeoutMs,
      maxBytes: tuning.maxBytes,
      rateLimit: tuning.rateLimit,
      maxConcurrent: tuning.maxConcurrent,
      retries: tuning.readRetries,
      backoff: tuning.backoff,
      ...(options.clock !== undefined ? { clock: options.clock } : {}),
      ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
      ...(options.random !== undefined ? { random: options.random } : {}),
      ...(options.userAgent !== undefined ? { userAgent: options.userAgent } : {}),
    }),
  );

  async function discover(
    ctx: ProviderContext,
    board: Parameters<NonNullable<ProviderAdapter['discover']>>[1],
  ) {
    const endpoint = resolveSampleEmployerEndpoint(ctx.environment);
    const log = ctx.logger.child({ provider: SAMPLE_EMPLOYER_PROVIDER_ID, boardId: board.id });
    if (board.provider !== SAMPLE_EMPLOYER_PROVIDER_ID) return discoverError('blocked', 'wrong_provider');
    if (!isSampleEmployerPathId(board.tenant)) {
      log.warn('sample employer discover refused', { reason: 'invalid_tenant' });
      return discoverError('blocked', 'invalid_board_token');
    }
    const startedAt = ctx.clock.now().getTime();
    const result = await (async (): Promise<DiscoverResult> => {
      // The listing is public: the tenant key is not sent where it is not needed.
      const outcome = await clientFor(endpoint).get(
        `${endpoint.baseUrl}/api/v1/tenants/${encodeURIComponent(board.tenant)}/jobs`,
        { headers: JSON_ACCEPT, etag: board.etag, ...signalOf(ctx) },
      );
      if (outcome.kind === 'not_modified') return { status: 'not_modified' };
      if (outcome.kind !== 'ok') return discoverErrorFromOutcome(outcome);
      const document = readJsonListing(outcome);
      if (!document.ok) return document.error;
      const envelope = JobsEnvelopeSchema.safeParse(document.value);
      if (!envelope.success) return discoverError('invalid_response', 'unexpected_shape');
      const collected = collectPostings(envelope.data.jobs, SampleEmployerJobSchema, (job) =>
        mapSampleEmployerJob(job, board, {
          allowLoopbackHttp: endpoint.allowLoopbackHttp,
          // Without a tenant key nothing can be submitted, so nothing is "verified by the integration".
          canSubmit: endpoint.apiKey !== null,
        }),
      );
      return listingResult(collected, outcome.etag);
    })();
    const durationMs = ctx.clock.now().getTime() - startedAt;
    if (result.status === 'ok') {
      log.info('sample employer discover ok', {
        postings: result.postings.length,
        skipped: result.skipped,
        durationMs,
      });
    } else if (result.status === 'not_modified') {
      log.info('sample employer discover not modified', { durationMs });
    } else {
      log.warn('sample employer discover failed', { code: result.code, detail: result.detail, durationMs });
    }
    return result;
  }

  async function readQuestions(ctx: ProviderContext, job: JobRef): Promise<ReadQuestionsResult> {
    const endpoint = resolveSampleEmployerEndpoint(ctx.environment);
    const log = ctx.logger.child({ provider: SAMPLE_EMPLOYER_PROVIDER_ID, sourceJobId: job.sourceJobId });
    const result = await (async (): Promise<ReadQuestionsResult> => {
      const problem = jobRefProblem(job);
      if (problem !== null) return readQuestionsError('not_found', problem);
      if (endpoint.apiKey === null) return readQuestionsError('unauthorized', 'api_key_not_configured');
      const outcome = await clientFor(endpoint).get(`${jobPath(endpoint, job)}/form`, {
        headers: { ...JSON_ACCEPT, authorization: `Bearer ${endpoint.apiKey}` },
        ...signalOf(ctx),
      });
      if (outcome.kind !== 'ok') return readQuestionsErrorFromOutcome(outcome);
      if (outcome.status !== 200) return readQuestionsError('invalid_response', `http_${outcome.status}`);
      const document = outcome.json();
      if (!document.ok) return readQuestionsError('invalid_response', 'invalid_json');
      const form = SampleEmployerFormSchema.safeParse(document.value);
      if (!form.success) return readQuestionsError('invalid_response', 'unexpected_shape');
      if (form.data.jobId !== job.sourceJobId)
        return readQuestionsError('invalid_response', 'job_id_mismatch');
      const ids = new Set(form.data.questions.map((question) => question.id));
      if (ids.size !== form.data.questions.length) {
        return readQuestionsError('invalid_response', 'duplicate_question_id');
      }
      return {
        status: 'ok',
        form: {
          provider: SAMPLE_EMPLOYER_PROVIDER_ID,
          tenant: job.tenant,
          sourceJobId: job.sourceJobId,
          // The provider's own revision: it is what a submit must send back.
          revision: form.data.formRevision,
          questions: form.data.questions,
          fetchedAt: ctx.clock.now().toISOString(),
        },
      };
    })();
    if (result.status === 'ok')
      log.info('sample employer form read', { questions: result.form.questions.length });
    else log.warn('sample employer form read failed', { code: result.code, detail: result.detail });
    return result;
  }

  /** The one POST of a submit, or the result that says why it will not be made. Pure: nothing is sent here. */
  function buildSubmit(
    endpoint: SampleEmployerEndpoint,
    request: SubmitRequest,
  ): SubmitResult | ProviderHttpRequest {
    const notSent = (detail: string): SubmitResult => ({ outcome: 'not_sent', detail });
    const { job } = request;
    const problem = jobRefProblem(job);
    if (problem !== null) return notSent(problem);
    if (!SAMPLE_EMPLOYER_IDEMPOTENCY_KEY_PATTERN.test(request.idempotencyKey)) {
      return notSent('invalid_idempotency_key');
    }
    if (request.formRevision === '') return notSent('form_revision_missing');
    if (request.resume.bytes.byteLength === 0) return notSent('resume_empty');
    // The service checks the same hash; a mismatch here means the wrong bytes were about to leave.
    if (sha256Hex(request.resume.bytes) !== request.resume.sha256.toLowerCase()) {
      return notSent('resume_hash_mismatch');
    }
    // JSON would turn these into null or drop them without a word; the candidate approved a value.
    if (!request.answers.every((answer) => isSubmitAnswerValue(answer.value))) {
      return notSent('invalid_answer_value');
    }
    if (endpoint.apiKey === null) {
      return {
        outcome: 'rejected',
        code: 'unauthorized',
        retryable: false,
        detail: 'api_key_not_configured',
      };
    }
    const { bytes } = request.resume;
    const body = JSON.stringify({
      formRevision: request.formRevision,
      answers: request.answers.map((answer) => ({ questionId: answer.questionId, value: answer.value })),
      candidate: {
        fullName: request.candidate.fullName,
        email: request.candidate.email,
        ...(request.candidate.phone === null ? {} : { phone: request.candidate.phone }),
      },
      resume: {
        filename: request.resume.filename,
        sha256: request.resume.sha256.toLowerCase(),
        contentBase64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64'),
      },
    });
    return {
      url: `${jobPath(endpoint, job)}/applications`,
      method: 'POST',
      headers: {
        ...JSON_ACCEPT,
        authorization: `Bearer ${endpoint.apiKey}`,
        'content-type': 'application/json',
        'idempotency-key': request.idempotencyKey,
      },
      body,
      timeoutMs: requestTimeoutMs(request.timeoutMs, tuning.timeoutMs),
      // Exactly one POST. Whether to send again is decided by the worker after reconciliation.
      retries: 0,
    };
  }

  async function submit(ctx: ProviderContext, request: SubmitRequest): Promise<SubmitResult> {
    // Throws only `feature_disabled` (production, or no address configured): before anything is
    // built, so nothing is sent.
    const resolved = usableEndpoint(ctx.environment);
    const { job } = request;
    const log = ctx.logger.child({ provider: SAMPLE_EMPLOYER_PROVIDER_ID, sourceJobId: job.sourceJobId });
    const startedAt = ctx.clock.now().getTime();
    let attempts = 0;
    const result = await (async (): Promise<SubmitResult> => {
      const notSent = (detail: string): SubmitResult => ({ outcome: 'not_sent', detail });
      if (!resolved.ok) return notSent(resolved.detail);
      let send: () => Promise<ProviderHttpOutcome>;
      try {
        const built = buildSubmit(resolved.endpoint, request);
        if ('outcome' in built) return built;
        const http = clientFor(resolved.endpoint);
        send = () => http.request({ ...built, ...signalOf(ctx) });
      } catch {
        // Whatever went wrong happened while the request was being built (a value that cannot be
        // serialised, say). The caller has already recorded "sending", so an exception here would
        // look like a request that may have left. It did not: say so.
        return notSent('request_not_buildable');
      }
      // `request` never rejects, and from here on nothing may be reported as "not sent" by this function.
      const outcome = await send();
      attempts = outcome.attempts;
      return submitResultFromOutcome(outcome, { job, now: ctx.clock.now() });
    })();
    const fields = { outcome: result.outcome, attempts, durationMs: ctx.clock.now().getTime() - startedAt };
    switch (result.outcome) {
      case 'accepted':
        log.info('sample employer submit accepted', fields);
        break;
      case 'rejected':
        log.warn('sample employer submit rejected', { ...fields, code: result.code, detail: result.detail });
        break;
      case 'not_sent':
        log.warn('sample employer submit not sent', { ...fields, detail: result.detail });
        break;
      case 'ambiguous':
        log.warn('sample employer submit ambiguous', {
          ...fields,
          reason: result.reason,
          detail: result.detail,
        });
        break;
    }
    return result;
  }

  async function reconcile(ctx: ProviderContext, request: ReconcileRequest): Promise<ReconcileResult> {
    // Throws only `feature_disabled`. An address that is set but unusable is `unavailable`.
    const resolved = usableEndpoint(ctx.environment);
    const { job } = request;
    const log = ctx.logger.child({ provider: SAMPLE_EMPLOYER_PROVIDER_ID, sourceJobId: job.sourceJobId });
    const result = await (async (): Promise<ReconcileResult> => {
      const unavailable = (detail: string): ReconcileResult => ({ status: 'unavailable', detail });
      if (!resolved.ok) return unavailable(resolved.detail);
      const { endpoint } = resolved;
      // A lookup that cannot be made is never "not found": that answer would allow a second send.
      const problem = jobRefProblem(job);
      if (problem !== null) return unavailable(problem);
      if (!SAMPLE_EMPLOYER_IDEMPOTENCY_KEY_PATTERN.test(request.idempotencyKey)) {
        return unavailable('invalid_idempotency_key');
      }
      if (endpoint.apiKey === null) return unavailable('api_key_not_configured');
      const outcome = await clientFor(endpoint).get(
        `${endpoint.baseUrl}/api/v1/tenants/${encodeURIComponent(job.tenant)}/applications/by-idempotency-key/${encodeURIComponent(request.idempotencyKey)}`,
        {
          headers: { ...JSON_ACCEPT, authorization: `Bearer ${endpoint.apiKey}` },
          timeoutMs: requestTimeoutMs(request.timeoutMs, tuning.timeoutMs),
          // The worker schedules the next lookup itself (30 s, 2 min, ...).
          retries: 0,
          ...signalOf(ctx),
        },
      );
      return reconcileResultFromOutcome(outcome, { job, now: ctx.clock.now() });
    })();
    if (result.status === 'unavailable') {
      log.warn('sample employer reconcile unavailable', { detail: result.detail });
    } else {
      log.info('sample employer reconcile answered', { status: result.status });
    }
    return result;
  }

  return {
    id: SAMPLE_EMPLOYER_PROVIDER_ID,
    displayName: 'Sample employer (fixture)',
    capabilities: ['discover', 'readQuestions', 'submit', 'reconcile'],
    hosts: (environment) => [...resolveSampleEmployerEndpoint(environment).hosts],
    discover,
    readQuestions,
    submit,
    reconcile,
  };
}
