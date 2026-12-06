import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { FormQuestion } from '@jaa/contracts';

import { SAMPLE_EMPLOYER_DEV_API_KEY, SAMPLE_EMPLOYER_TENANTS } from './data';
import type { SampleEmployerJob, SampleEmployerTenant } from './data';
import {
  fieldName,
  renderApplyForm,
  renderConfirmation,
  renderJobDetail,
  renderJobList,
  renderMessage,
} from './html';
import type { PageContext, PageJob } from './html';
import {
  normalizePrefix,
  pathSegments,
  readBody,
  requestPath,
  sendHtml,
  sendJson,
  trimTrailingSlash,
} from './http';
import { parseMultipart, parseUrlEncoded } from './multipart';
import {
  isRecord,
  mustBeAccepted,
  SAMPLE_EMPLOYER_MAX_BODY_BYTES,
  SAMPLE_EMPLOYER_MAX_RESUME_BYTES,
  validateAnswers,
  validateApplication,
  validateFilename,
  validateResumeBytes,
} from './validate';
import type { AnswerValue, FieldError } from './validate';

export const SAMPLE_EMPLOYER_FAILURE_MODES = [
  'timeout_after_accept',
  'accept_without_signal',
  'http_500',
  'drop_connection_before_processing',
  'rate_limited',
] as const;
export type SampleEmployerFailureMode = (typeof SAMPLE_EMPLOYER_FAILURE_MODES)[number];

export interface FailNextOptions {
  /** How many application POSTs in a row are affected. Default 1. */
  readonly times?: number;
  /** `rate_limited` only: the advertised wait. Default 30. */
  readonly retryAfterSeconds?: number;
}

export interface SampleEmployerReceipt {
  readonly id: string;
  readonly acceptedAt: string;
}

/** What the service keeps of an accepted application: ids and hashes, never answers, contact data or CV bytes. */
export interface SampleEmployerApplicationRecord {
  readonly applicationId: string;
  readonly tenant: string;
  readonly jobId: string;
  readonly idempotencyKey: string;
  readonly receipt: SampleEmployerReceipt;
  readonly formRevision: string;
  readonly questionIds: readonly string[];
  readonly resumeSha256: string;
  readonly resumeBytes: number;
}

export interface SampleEmployerStats {
  /** Every application POST that reached the service, including the ones a failure mode swallowed. */
  readonly totalPosts: number;
  /** Applications created. A replay never adds to it. */
  readonly acceptedTotal: number;
  /** Applications created per idempotency key: 1 for every key that was accepted, never more. */
  readonly acceptedByKey: Readonly<Record<string, number>>;
  /** POSTs answered with the original receipt because the key was already accepted. */
  readonly replays: number;
  readonly listings: number;
  readonly formReads: number;
  readonly lookups: number;
  /** Applications sent through the HTML careers form (not part of `acceptedTotal`). */
  readonly manualSubmissions: number;
  readonly pendingFailures: readonly SampleEmployerFailureMode[];
  readonly keyRevoked: boolean;
  readonly reconcileDisabled: boolean;
}

export interface SampleEmployerControl {
  /** The next application POST (or the next `times`) misbehaves in the given way. Calls queue up in order. */
  failNext(mode: SampleEmployerFailureMode, options?: FailNextOptions): void;
  /** Changes the form revision of a job; false when the job does not exist. */
  setFormRevision(jobId: string, revision: string): boolean;
  /** Closes a job (listing shows `closed`, form and applications answer 410); false when it does not exist. */
  closeJob(jobId: string): boolean;
  /** Every authenticated request answers 403 `grant_revoked` from now on. */
  revokeKey(): void;
  /** The by-idempotency-key lookup answers 503 from now on. */
  disableReconcile(): void;
  stats(): SampleEmployerStats;
  /** The accepted applications, oldest first. */
  applications(): SampleEmployerApplicationRecord[];
  /** Back to the seeded state: jobs, revisions, key, lookup, counters, stored applications, queued failures. */
  reset(): void;
}

export interface SampleEmployerHandlerOptions {
  /** Path prefix the service is mounted under, e.g. `/sample-employer`. Default: the root. */
  readonly prefix?: string;
  /** Where callers reach the mount point (including the prefix); used for `jobUrl`, `applyUrl` and page links. */
  readonly publicBaseUrl: string | (() => string);
  readonly tenants?: readonly SampleEmployerTenant[];
  readonly apiKey?: string;
  /** Adds `POST /__control`. Never enable it on a server other people can reach. */
  readonly enableControl?: boolean;
  readonly now?: () => Date;
}

/**
 * A node:http request handler. Returns `false` without touching the response when the path is outside
 * the prefix (so a host server can try its other mounts), `true` when it answers the request.
 */
export type SampleEmployerHandler = ((req: IncomingMessage, res: ServerResponse) => boolean) & {
  readonly control: SampleEmployerControl;
};

interface JobState {
  readonly job: SampleEmployerJob;
  status: 'open' | 'closed';
  formRevision: string;
}

interface TenantState {
  readonly tenant: SampleEmployerTenant;
  readonly jobs: Map<string, JobState>;
}

interface PendingFailure {
  readonly mode: SampleEmployerFailureMode;
  readonly retryAfterSeconds: number;
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const MIN_API_KEY_LENGTH = 16;
const MAX_REVISION_LENGTH = 200;
const MAX_STORED_APPLICATIONS = 10_000;
const MAX_QUEUED_FAILURES = 1000;
const MAX_CONTROL_BODY_BYTES = 16 * 1024;
const MAX_FORM_BODY_BYTES = SAMPLE_EMPLOYER_MAX_RESUME_BYTES + 256 * 1024;

/** The seeded revision of a form: it changes whenever the questions do. */
export function defaultFormRevision(questions: readonly FormQuestion[]): string {
  return `r-${createHash('sha256').update(JSON.stringify(questions)).digest('hex').slice(0, 12)}`;
}

function sameSecret(presented: string, expected: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function bearer(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  const match = header === undefined ? null : /^Bearer ([\x21-\x7e]{1,512})$/.exec(header);
  return match?.[1] ?? null;
}

/** Consumes and discards a request body so the answer can be read by a client that is still sending. */
async function discardBody(req: IncomingMessage): Promise<void> {
  await readBody(req, 0, SAMPLE_EMPLOYER_MAX_BODY_BYTES * 2);
}

function isFailureMode(value: unknown): value is SampleEmployerFailureMode {
  return SAMPLE_EMPLOYER_FAILURE_MODES.some((mode) => mode === value);
}

export function createSampleEmployerHandler(options: SampleEmployerHandlerOptions): SampleEmployerHandler {
  const prefix = normalizePrefix(options.prefix);
  const apiKey = options.apiKey ?? SAMPLE_EMPLOYER_DEV_API_KEY;
  if (apiKey.length < MIN_API_KEY_LENGTH) {
    throw new Error(`The sample employer API key must have at least ${MIN_API_KEY_LENGTH} characters.`);
  }
  const tenantDefinitions = options.tenants ?? SAMPLE_EMPLOYER_TENANTS;
  const enableControl = options.enableControl ?? false;
  const now = options.now ?? ((): Date => new Date());
  const { publicBaseUrl } = options;
  const base = (): string =>
    trimTrailingSlash(typeof publicBaseUrl === 'function' ? publicBaseUrl() : publicBaseUrl);

  // --- State -------------------------------------------------------------------------------

  const tenants = new Map<string, TenantState>();
  const applications = new Map<string, SampleEmployerApplicationRecord>();
  const hanging = new Set<ServerResponse>();
  let failures: PendingFailure[] = [];
  let keyRevoked = false;
  let reconcileDisabled = false;
  const counters = { totalPosts: 0, replays: 0, listings: 0, formReads: 0, lookups: 0, manualSubmissions: 0 };

  function seed(): void {
    tenants.clear();
    for (const tenant of tenantDefinitions) {
      const jobs = new Map<string, JobState>();
      for (const job of tenant.jobs) {
        jobs.set(job.id, { job, status: job.status, formRevision: defaultFormRevision(job.questions) });
      }
      tenants.set(tenant.id, { tenant, jobs });
    }
  }
  seed();

  function findJob(jobId: string): JobState | null {
    for (const tenant of tenants.values()) {
      const job = tenant.jobs.get(jobId);
      if (job) return job;
    }
    return null;
  }

  const applicationKey = (tenantId: string, idempotencyKey: string): string =>
    `${tenantId}\n${idempotencyKey}`;

  function stats(): SampleEmployerStats {
    const acceptedByKey: Record<string, number> = {};
    for (const record of applications.values()) {
      acceptedByKey[record.idempotencyKey] = (acceptedByKey[record.idempotencyKey] ?? 0) + 1;
    }
    return {
      ...counters,
      acceptedTotal: applications.size,
      acceptedByKey,
      pendingFailures: failures.map((failure) => failure.mode),
      keyRevoked,
      reconcileDisabled,
    };
  }

  const control: SampleEmployerControl = {
    failNext(mode, failOptions = {}) {
      if (!isFailureMode(mode)) throw new TypeError('Unknown failure mode.');
      const times = failOptions.times ?? 1;
      const retryAfterSeconds = failOptions.retryAfterSeconds ?? 30;
      if (!Number.isInteger(times) || times < 1 || failures.length + times > MAX_QUEUED_FAILURES) {
        throw new RangeError(
          `times must be a positive integer (at most ${MAX_QUEUED_FAILURES} failures can be queued).`,
        );
      }
      if (!Number.isInteger(retryAfterSeconds) || retryAfterSeconds < 0 || retryAfterSeconds > 86_400) {
        throw new RangeError('retryAfterSeconds must be an integer between 0 and 86400.');
      }
      for (let index = 0; index < times; index += 1) failures.push({ mode, retryAfterSeconds });
    },
    setFormRevision(jobId, revision) {
      if (typeof revision !== 'string' || revision === '' || revision.length > MAX_REVISION_LENGTH) {
        throw new RangeError(`The revision must be a string of 1 to ${MAX_REVISION_LENGTH} characters.`);
      }
      const job = findJob(jobId);
      if (!job) return false;
      job.formRevision = revision;
      return true;
    },
    closeJob(jobId) {
      const job = findJob(jobId);
      if (!job) return false;
      job.status = 'closed';
      return true;
    },
    revokeKey() {
      keyRevoked = true;
    },
    disableReconcile() {
      reconcileDisabled = true;
    },
    stats,
    applications: () => [...applications.values()],
    reset() {
      seed();
      applications.clear();
      failures = [];
      keyRevoked = false;
      reconcileDisabled = false;
      for (const name of Object.keys(counters) as (keyof typeof counters)[]) counters[name] = 0;
      for (const res of hanging) res.destroy();
      hanging.clear();
    },
  };

  // --- Shared answers ----------------------------------------------------------------------

  /** Answers 401 / 403 and returns false when the request does not carry the tenant key. */
  function authorized(req: IncomingMessage, res: ServerResponse): boolean {
    const presented = bearer(req);
    if (presented === null || !sameSecret(presented, apiKey)) {
      sendJson(res, 401, { error: 'invalid_key' }, { 'www-authenticate': 'Bearer' });
      return false;
    }
    if (keyRevoked) {
      sendJson(res, 403, { error: 'grant_revoked' });
      return false;
    }
    return true;
  }

  const notFound = (res: ServerResponse): void => sendJson(res, 404, { error: 'not_found' });

  function methodNotAllowed(res: ServerResponse, allow: string): void {
    sendJson(res, 405, { error: 'method_not_allowed' }, { allow });
  }

  function urls(tenantId: string, jobId: string): { jobUrl: string; applyUrl: string } {
    const jobUrl = `${base()}/careers/${encodeURIComponent(tenantId)}/jobs/${encodeURIComponent(jobId)}`;
    return { jobUrl, applyUrl: `${jobUrl}/apply` };
  }

  function validationFailed(res: ServerResponse, fields: readonly FieldError[]): void {
    sendJson(res, 422, { error: 'validation_failed', fields });
  }

  function acceptedBody(record: SampleEmployerApplicationRecord): Record<string, unknown> {
    return { status: 'accepted', receipt: record.receipt, applicationId: record.applicationId };
  }

  // --- JSON API ----------------------------------------------------------------------------

  function listJobs(res: ServerResponse, tenant: TenantState): void {
    counters.listings += 1;
    const jobs = [...tenant.jobs.values()].map(({ job, status }) => ({
      id: job.id,
      requisitionId: job.requisitionId,
      title: job.title,
      company: tenant.tenant.company,
      location: job.location,
      city: job.city,
      countryCode: job.countryCode,
      workMode: job.workMode,
      employmentType: job.employmentType,
      description: job.description,
      postedAt: job.postedAt,
      updatedAt: job.updatedAt,
      ...urls(tenant.tenant.id, job.id),
      status,
      ...(job.compensation ? { compensation: job.compensation } : {}),
    }));
    sendJson(res, 200, { jobs, generatedAt: now().toISOString() });
  }

  function readForm(
    req: IncomingMessage,
    res: ServerResponse,
    tenant: TenantState | undefined,
    jobId: string,
  ): void {
    if (!authorized(req, res)) return;
    const job = tenant?.jobs.get(jobId);
    if (!job) return notFound(res);
    counters.formReads += 1;
    if (job.status === 'closed') return sendJson(res, 410, { error: 'job_closed' });
    sendJson(res, 200, { jobId: job.job.id, formRevision: job.formRevision, questions: job.job.questions });
  }

  function lookup(
    req: IncomingMessage,
    res: ServerResponse,
    tenant: TenantState | undefined,
    key: string,
  ): void {
    if (!authorized(req, res)) return;
    if (!tenant) return notFound(res);
    counters.lookups += 1;
    if (reconcileDisabled) return sendJson(res, 503, { error: 'unavailable' }, { 'retry-after': '30' });
    const record = applications.get(applicationKey(tenant.tenant.id, key));
    if (!record) return notFound(res);
    sendJson(res, 200, acceptedBody(record));
  }

  /** The answer for an application that is (or already was) accepted, bent by the failure mode in force. */
  function answerAccepted(
    res: ServerResponse,
    failure: PendingFailure | undefined,
    record: SampleEmployerApplicationRecord,
    replay: boolean,
  ): void {
    if (failure?.mode === 'timeout_after_accept') {
      // Stored, but the caller never hears about it: the response stays open until the caller gives up.
      hanging.add(res);
      res.on('close', () => hanging.delete(res));
      return;
    }
    if (failure?.mode === 'accept_without_signal') {
      sendJson(res, 200, { message: 'Thank you for your application.' });
      return;
    }
    if (replay) sendJson(res, 200, { ...acceptedBody(record), idempotentReplay: true });
    else sendJson(res, 201, acceptedBody(record));
  }

  async function submitApplication(
    req: IncomingMessage,
    res: ServerResponse,
    tenant: TenantState | undefined,
    jobId: string,
  ): Promise<void> {
    counters.totalPosts += 1;
    const failure = failures.shift();

    if (failure?.mode === 'drop_connection_before_processing') {
      req.socket.destroy();
      return;
    }
    if (failure?.mode === 'http_500') {
      await discardBody(req);
      return sendJson(res, 500, { error: 'internal_error' });
    }
    if (failure?.mode === 'rate_limited') {
      await discardBody(req);
      return sendJson(
        res,
        429,
        { error: 'rate_limited', retryAfterSeconds: failure.retryAfterSeconds },
        { 'retry-after': String(failure.retryAfterSeconds) },
      );
    }

    // Everything below that answers before the body is read drains it first.
    const presented = bearer(req);
    const job = tenant?.jobs.get(jobId);
    const idempotencyKey = req.headers['idempotency-key'];
    if (presented === null || !sameSecret(presented, apiKey) || keyRevoked || !tenant || !job) {
      await discardBody(req);
      if (!authorized(req, res)) return;
      return notFound(res);
    }
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY.test(idempotencyKey)) {
      await discardBody(req);
      return validationFailed(res, [
        {
          field: 'headers.idempotency-key',
          code: idempotencyKey === undefined ? 'required' : 'invalid',
          message: 'Idempotency-Key must be 16 to 128 characters of A-Z, a-z, 0-9, "_" or "-".',
        },
      ]);
    }

    const body = await readBody(req, SAMPLE_EMPLOYER_MAX_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large' && !res.destroyed) {
        sendJson(res, 413, { error: 'payload_too_large', maxBytes: SAMPLE_EMPLOYER_MAX_BODY_BYTES });
      }
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.bytes.toString('utf8'));
    } catch {
      return sendJson(res, 400, { error: 'invalid_json' });
    }
    if (!isRecord(parsed)) {
      return validationFailed(res, [
        { field: 'body', code: 'invalid_type', message: 'The body must be a JSON object.' },
      ]);
    }

    // A key that was accepted before always gets its original receipt, whatever happened to the job since.
    const storeKey = applicationKey(tenant.tenant.id, idempotencyKey);
    const existing = applications.get(storeKey);
    if (existing) {
      if (existing.jobId !== job.job.id) {
        return validationFailed(res, [
          {
            field: 'headers.idempotency-key',
            code: 'key_reused',
            message: 'This Idempotency-Key was already used for an application to another job.',
          },
        ]);
      }
      counters.replays += 1;
      return answerAccepted(res, failure, existing, true);
    }

    if (job.status === 'closed') return sendJson(res, 410, { error: 'job_closed' });

    const formRevision = parsed['formRevision'];
    if (typeof formRevision !== 'string' || formRevision === '') {
      return validationFailed(res, [
        { field: 'formRevision', code: 'required', message: 'formRevision is required.' },
      ]);
    }
    if (formRevision !== job.formRevision) {
      return sendJson(res, 409, { error: 'form_revision_mismatch', currentRevision: job.formRevision });
    }

    const result = validateApplication(parsed, job.job.questions);
    if (!result.ok) return validationFailed(res, result.fields);
    if (applications.size >= MAX_STORED_APPLICATIONS) {
      return sendJson(res, 503, { error: 'unavailable' }, { 'retry-after': '60' });
    }

    const record: SampleEmployerApplicationRecord = {
      applicationId: `app_${randomBytes(12).toString('hex')}`,
      tenant: tenant.tenant.id,
      jobId: job.job.id,
      idempotencyKey,
      receipt: { id: `rcpt_${randomBytes(12).toString('hex')}`, acceptedAt: now().toISOString() },
      formRevision,
      questionIds: result.value.questionIds,
      resumeSha256: result.value.resume.sha256,
      resumeBytes: result.value.resume.bytes,
    };
    applications.set(storeKey, record);
    answerAccepted(res, failure, record, false);
  }

  // --- Control over HTTP -------------------------------------------------------------------

  async function controlRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // The configured key, even after `revokeKey`: the tests must be able to reset.
    const presented = bearer(req);
    if (presented === null || !sameSecret(presented, apiKey)) {
      await discardBody(req);
      return sendJson(res, 401, { error: 'invalid_key' }, { 'www-authenticate': 'Bearer' });
    }
    const body = await readBody(req, MAX_CONTROL_BODY_BYTES);
    if (!body.ok) {
      if (body.reason === 'too_large' && !res.destroyed) sendJson(res, 413, { error: 'payload_too_large' });
      return;
    }
    let command: unknown;
    try {
      command = JSON.parse(body.bytes.toString('utf8'));
    } catch {
      return sendJson(res, 400, { error: 'invalid_json' });
    }
    const invalid = (): void => sendJson(res, 400, { error: 'invalid_request' });
    if (!isRecord(command)) return invalid();

    let result: boolean | null = null;
    try {
      switch (command['action']) {
        case 'failNext': {
          const { mode, times, retryAfterSeconds } = command;
          if (!isFailureMode(mode)) return invalid();
          if (times !== undefined && typeof times !== 'number') return invalid();
          if (retryAfterSeconds !== undefined && typeof retryAfterSeconds !== 'number') return invalid();
          control.failNext(mode, {
            ...(times === undefined ? {} : { times }),
            ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
          });
          break;
        }
        case 'setFormRevision': {
          const { jobId, revision } = command;
          if (typeof jobId !== 'string' || typeof revision !== 'string') return invalid();
          result = control.setFormRevision(jobId, revision);
          break;
        }
        case 'closeJob':
          if (typeof command['jobId'] !== 'string') return invalid();
          result = control.closeJob(command['jobId']);
          break;
        case 'revokeKey':
          control.revokeKey();
          break;
        case 'disableReconcile':
          control.disableReconcile();
          break;
        case 'stats':
          break;
        case 'reset':
          control.reset();
          break;
        default:
          return invalid();
      }
    } catch (error) {
      if (error instanceof RangeError || error instanceof TypeError) return invalid();
      throw error;
    }
    sendJson(res, 200, { ok: result ?? true, stats: stats() });
  }

  // --- Careers pages -----------------------------------------------------------------------

  function pageContext(tenant: TenantState): PageContext {
    return {
      company: tenant.tenant.company,
      listUrl: `${base()}/careers/${encodeURIComponent(tenant.tenant.id)}`,
    };
  }

  function pageJob(tenant: TenantState, job: JobState): PageJob {
    return { job: job.job, status: job.status, ...urls(tenant.tenant.id, job.job.id) };
  }

  function closedPage(res: ServerResponse, tenant: TenantState): void {
    sendHtml(
      res,
      410,
      renderMessage(
        pageContext(tenant),
        'Position closed',
        'This position is closed and no longer accepts applications.',
      ),
    );
  }

  /** Turns the posted form fields into typed answers; anything unparsable is kept as text so validation names it. */
  function formAnswers(
    questions: readonly FormQuestion[],
    values: ReadonlyMap<string, readonly string[]>,
  ): Map<string, AnswerValue> {
    const answers = new Map<string, AnswerValue>();
    for (const question of questions) {
      const posted = values.get(question.id) ?? [];
      const first = posted[0]?.trim() ?? '';
      switch (question.type) {
        case 'file':
          break;
        case 'multi_select':
          if (posted.length > 0) answers.set(question.id, posted);
          break;
        case 'boolean':
          if (first === 'true' || first === 'false') answers.set(question.id, first === 'true');
          else if (mustBeAccepted(question)) answers.set(question.id, false);
          break;
        case 'number': {
          const value = first === '' ? Number.NaN : Number(first);
          if (first !== '') answers.set(question.id, Number.isFinite(value) ? value : first);
          break;
        }
        case 'text':
        case 'textarea':
        case 'single_select':
        case 'date':
          if (first !== '')
            answers.set(question.id, question.type === 'textarea' ? (posted[0] ?? '') : first);
      }
    }
    return answers;
  }

  async function submitForm(
    req: IncomingMessage,
    res: ServerResponse,
    tenant: TenantState,
    job: JobState,
  ): Promise<void> {
    const body = await readBody(req, MAX_FORM_BODY_BYTES);
    const context = pageContext(tenant);
    if (!body.ok) {
      if (body.reason === 'too_large' && !res.destroyed) {
        sendHtml(res, 413, renderMessage(context, 'File too large', 'The uploaded file is too large.'));
      }
      return;
    }
    if (job.status === 'closed') return closedPage(res, tenant);

    const contentType = req.headers['content-type'] ?? '';
    const form = /^multipart\/form-data/i.test(contentType)
      ? parseMultipart(contentType, body.bytes)
      : /^application\/x-www-form-urlencoded/i.test(contentType)
        ? parseUrlEncoded(body.bytes)
        : null;
    if (form === null) {
      return sendHtml(res, 400, renderMessage(context, 'Bad request', 'The form could not be read.'));
    }

    const { questions } = job.job;
    const values = new Map<string, readonly string[]>();
    for (const question of questions) {
      const posted = form.fields.get(fieldName(question.id));
      if (posted) values.set(question.id, posted);
    }
    const errors: FieldError[] = [];
    const fileQuestion = questions.find((question) => question.type === 'file');
    const file = fileQuestion ? form.files.get(fieldName(fileQuestion.id)) : undefined;
    if (fileQuestion && file) {
      const field = `answers.${fileQuestion.id}`;
      validateFilename(file.filename, field, errors);
      validateResumeBytes(file.bytes, field, errors);
    }
    validateAnswers(questions, formAnswers(questions, values), null, file !== undefined, errors);
    if (errors.length > 0) {
      return sendHtml(res, 422, renderApplyForm(context, pageJob(tenant, job), questions, values, errors));
    }

    // Nothing of a manual application is kept: the page only confirms that it arrived.
    counters.manualSubmissions += 1;
    const reference = `SE-M-${randomBytes(4).toString('hex').toUpperCase()}`;
    sendHtml(res, 200, renderConfirmation(context, pageJob(tenant, job), reference));
  }

  async function careers(
    req: IncomingMessage,
    res: ServerResponse,
    segments: readonly string[],
  ): Promise<void> {
    const method = req.method ?? 'GET';
    const [, tenantId, jobsWord, jobId, applyWord] = segments;
    const tenant = tenantId === undefined ? undefined : tenants.get(tenantId);
    const missing = (): void => sendJson(res, 404, { error: 'not_found' });
    if (!tenant) return missing();
    const context = pageContext(tenant);

    if (segments.length === 2) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const pages = [...tenant.jobs.values()].map((job) => pageJob(tenant, job));
      return sendHtml(res, 200, renderJobList(context, pages));
    }
    const job = jobsWord === 'jobs' && jobId !== undefined ? tenant.jobs.get(jobId) : undefined;
    if (!job) return missing();
    if (segments.length === 4) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      return sendHtml(res, 200, renderJobDetail(context, pageJob(tenant, job)));
    }
    if (segments.length === 5 && applyWord === 'apply') {
      if (method === 'POST') return submitForm(req, res, tenant, job);
      if (method !== 'GET') return methodNotAllowed(res, 'GET, POST');
      if (job.status === 'closed') return closedPage(res, tenant);
      return sendHtml(res, 200, renderApplyForm(context, pageJob(tenant, job), job.job.questions));
    }
    return missing();
  }

  // --- Routing -----------------------------------------------------------------------------

  async function route(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    const method = req.method ?? 'GET';
    const segments = pathSegments(pathname);
    if (segments === null) return notFound(res);

    if (enableControl && segments.length === 1 && segments[0] === '__control') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      return controlRequest(req, res);
    }
    if (segments[0] === 'careers') return careers(req, res, segments);

    const [api, version, tenantsWord, tenantId, resource, a, b] = segments;
    if (api !== 'api' || version !== 'v1' || tenantsWord !== 'tenants' || tenantId === undefined)
      return notFound(res);
    const tenant = tenants.get(tenantId);

    if (resource === 'jobs' && segments.length === 5) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      if (!tenant) return notFound(res);
      return listJobs(res, tenant);
    }
    if (resource === 'jobs' && segments.length === 7 && a !== undefined && b === 'form') {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      return readForm(req, res, tenant, a);
    }
    if (resource === 'jobs' && segments.length === 7 && a !== undefined && b === 'applications') {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      return submitApplication(req, res, tenant, a);
    }
    if (
      resource === 'applications' &&
      segments.length === 7 &&
      a === 'by-idempotency-key' &&
      b !== undefined
    ) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      return lookup(req, res, tenant, b);
    }
    return notFound(res);
  }

  const handler = (req: IncomingMessage, res: ServerResponse): boolean => {
    const pathname = requestPath(req);
    if (pathname === null) return false;
    if (prefix !== '' && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return false;
    route(req, res, pathname.slice(prefix.length)).catch(() => {
      // Never the error text: it could repeat what a caller sent.
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'internal_error' });
    });
    return true;
  };

  return Object.assign(handler, { control });
}
