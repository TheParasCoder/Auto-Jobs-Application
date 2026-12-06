// What the auto-run slice and the submit worker need from an application: everything about it in
// one read, its eligibility by the effective policy, and the request an adapter will be given.
import type {
  Capability,
  FormQuestion,
  ProfileData,
  ProviderSummary,
  ReceiptSummary,
  ResolvedAnswer,
} from '@jaa/contracts';
import { applicationAttempts } from '@jaa/db';
import type { Db } from '@jaa/db';
import {
  autoEligibility,
  idempotencyKeyFromHash,
  idempotencyKeyInput,
  summarizeResolution,
} from '@jaa/domain';
import type { AutoEligibilityResult, CapabilityEvaluation } from '@jaa/domain';
import { AppError, sha256Hex, stableHash } from '@jaa/platform';
import type { JobRef, SubmitRequest } from '@jaa/providers';
import { and, eq, inArray } from 'drizzle-orm';

import type { AppContext } from '../context';
import { effectiveJobStatus, isJobFresh, sourceRouteOf } from '../discovery';
import type { CanonicalJobRow, JobAliasRef } from '../discovery';
import { loadAliasRefs, loadVisibleJobs } from '../discovery/job-records';
import { evaluatePolicy } from '../policy';
import type { PolicyFacts } from '../policy';
import { currentDraft, findApplication, findCv, findReceipt } from './records';
import type { ApplicationCvRow, ApplicationDraftRow, ApplicationRow, ProviderReceiptRow } from './records';

/**
 * The posting an integration can act on: a listed (not missing) alias whose bundled adapter has the
 * capability. Null when no adapter of this build can do that for the job (feeds, manual entries).
 */
export function integrationAliasOf(
  ctx: Pick<AppContext, 'providers'>,
  aliases: readonly JobAliasRef[],
  capability: Capability,
): JobAliasRef | null {
  return (
    aliases.find(
      (alias) =>
        alias.missingSince === null &&
        (ctx.providers.get(alias.provider)?.capabilities.includes(capability) ?? false),
    ) ?? null
  );
}

export function jobRefOf(alias: JobAliasRef): JobRef {
  return { provider: alias.provider, tenant: alias.tenant, sourceJobId: alias.sourceJobId };
}

/** Everything step A of the submit pipeline reads about one application (the run, item and attempts are the run slice's). */
export interface ApplicationForRun {
  application: ApplicationRow;
  job: CanonicalJobRow;
  aliases: JobAliasRef[];
  /** Where an integration would send it; null when no bundled adapter can submit for this job. */
  source: JobAliasRef | null;
  /** The current draft (never a superseded one). */
  draft: ApplicationDraftRow | null;
  /** The draft's CV while it still exists (any status: check `status === 'parsed'` before sending). */
  cv: ApplicationCvRow | null;
  receipt: ProviderReceiptRow | null;
}

/**
 * One consistent read of an application for the run slice. Null when the application or its job is
 * gone (account deleted while a job was queued): the caller treats that as "nothing to do".
 * `db` may be a transaction handle.
 */
export async function loadApplicationForRun(
  ctx: Pick<AppContext, 'providers'>,
  db: Db,
  input: { applicationId: string; userId: string },
): Promise<ApplicationForRun | null> {
  const application = await findApplication(db, input.userId, input.applicationId);
  return application === null ? null : loadApplicationParts(ctx, db, application);
}

/** `loadApplicationForRun` for an application row the caller already holds. */
export async function loadApplicationParts(
  ctx: Pick<AppContext, 'providers'>,
  db: Db,
  application: ApplicationRow,
): Promise<ApplicationForRun | null> {
  const { userId } = application;
  const job = (await loadVisibleJobs(db, userId, [application.canonicalJobId])).get(
    application.canonicalJobId,
  );
  if (job === undefined) return null;
  const aliases = (await loadAliasRefs(db, [job.id])).get(job.id) ?? [];
  const draft = await currentDraft(db, application);
  const cv = draft === null || draft.cvAssetId === null ? null : await findCv(db, userId, draft.cvAssetId);
  return {
    application,
    job,
    aliases,
    source: integrationAliasOf(ctx, aliases, 'submit'),
    draft,
    cv,
    receipt: await findReceipt(db, userId, application.id),
  };
}

/** True while an attempt may be on the wire or its outcome is not known ("awaiting confirmation"). */
export async function hasUnsettledAttempt(db: Db, userId: string, applicationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: applicationAttempts.id })
    .from(applicationAttempts)
    .where(
      and(
        eq(applicationAttempts.applicationId, applicationId),
        eq(applicationAttempts.userId, userId),
        inArray(applicationAttempts.status, ['sending', 'unknown']),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** Required questions of a draft that still have no answer the candidate approved. */
export function draftRequiredReviewCount(draft: ApplicationDraftRow): number {
  return summarizeResolution(draft.expectedFields, draft.answers.resolved).requiredReviewCount;
}

/**
 * Auto-submit eligibility of one APPLICATION with typed blockers (10-domain section 9): the job
 * facts and the effective policy as for a job, plus the application's own status, draft and CV.
 * A draft built from the generic field list was never read from the integration's form, so it
 * counts as "no draft" here. Pure apart from reading the adapter capability lists.
 */
export function evaluateApplicationEligibility(
  ctx: Pick<AppContext, 'providers'>,
  facts: PolicyFacts,
  loaded: ApplicationForRun,
  now: Date,
): AutoEligibilityResult {
  const { application, job, aliases, draft, cv, receipt } = loaded;
  const live = aliases.filter((alias) => alias.missingSince === null);
  const source = loaded.source ?? live[0] ?? aliases[0];
  const decide = (capability: 'submit' | 'readQuestions' | 'reconcile'): CapabilityEvaluation =>
    source === undefined
      ? { capability, allowed: false, reason: 'capability_not_supported' }
      : evaluatePolicy(ctx, facts, { provider: source.provider, tenant: source.tenant, capability });
  return autoEligibility({
    status: application.status,
    // The source route, never the candidate's own label.
    route: sourceRouteOf(job),
    capabilities: {
      submit: decide('submit'),
      readQuestions: decide('readQuestions'),
      reconcile: decide('reconcile'),
    },
    job: { status: effectiveJobStatus(job, now), fresh: isJobFresh(job, now) },
    draft:
      draft === null || draft.formRevision === null
        ? null
        : { requiredNeedsReview: draftRequiredReviewCount(draft) },
    cv: cv === null ? null : { status: cv.status },
    hasReceipt: receipt !== null || application.status === 'submitted' || application.submittedAt !== null,
    hasManualReport: application.status === 'submitted_manual' || application.manualReportedAt !== null,
  });
}

/** `jaa-` + 40 hex characters; identical for every attempt of one application (40-worker section 5). */
export function applicationIdempotencyKey(
  application: Pick<ApplicationRow, 'userId' | 'canonicalJobId'>,
  job: JobRef,
): string {
  return idempotencyKeyFromHash(
    sha256Hex(
      idempotencyKeyInput(
        application.userId,
        application.canonicalJobId,
        job.provider,
        job.tenant,
        job.sourceJobId,
      ),
    ),
  );
}

export interface SubmitCv {
  filename: string;
  /** Lower-case hex SHA-256 of `bytes`. */
  sha256: string;
  bytes: Uint8Array;
}

export interface SubmitTarget {
  job: JobRef;
  idempotencyKey: string;
  timeoutMs: number;
}

function notSendable(reason: string, message: string): AppError {
  return new AppError('conflict', message, { details: { reason } });
}

type Resolved = Extract<ResolvedAnswer, { status: 'resolved' }>;

function isFileQuestion(question: FormQuestion): boolean {
  return question.type === 'file' || question.semantic?.type === 'cv_file';
}

/**
 * The request for `adapter.submit`, built from the DRAFT alone: the values the candidate saw and
 * approved, in the form's order. Nothing is resolved again here and nothing is invented.
 *
 * - every question with an approved answer is sent, except the CV question (the file travels in
 *   `resume`); numbers stay numbers in the question's unit;
 * - `candidate` is the name, e-mail and phone approved in the draft for the form's contact
 *   questions, else the approved profile's;
 * - refuses with `conflict` (`details.reason`: `draft_not_ready`, `form_not_read`,
 *   `contact_missing`, `cv_missing`) instead of sending an incomplete application.
 */
export function buildSubmitRequest(
  draft: ApplicationDraftRow,
  profile: ProfileData,
  cv: SubmitCv,
  target: SubmitTarget,
): SubmitRequest {
  if (draft.formRevision === null) {
    throw notSendable('form_not_read', 'This draft was not prepared from the employer form.');
  }
  if (draft.status !== 'ready' || draftRequiredReviewCount(draft) > 0) {
    throw notSendable('draft_not_ready', 'Some required answers still need review.');
  }
  if (cv.bytes.byteLength === 0) throw notSendable('cv_missing', 'The selected CV has no content.');

  const answers: SubmitRequest['answers'] = [];
  const byId = new Map(draft.answers.resolved.map((answer) => [answer.questionId, answer]));
  for (const question of draft.expectedFields) {
    const answer = byId.get(question.id);
    if (answer?.status !== 'resolved') continue;
    const resolved: Resolved = answer;
    if (isFileQuestion(question)) continue;
    answers.push({
      questionId: question.id,
      value: Array.isArray(resolved.value) ? [...resolved.value] : resolved.value,
    });
  }

  const { fullName, email, phone } = submitContactOf(draft, profile);
  if (fullName === null || email === null) {
    throw notSendable('contact_missing', 'Your approved profile has no name or e-mail address.');
  }
  return {
    job: { ...target.job },
    idempotencyKey: target.idempotencyKey,
    formRevision: draft.formRevision,
    answers,
    candidate: { fullName, email, phone },
    resume: { filename: cv.filename, sha256: cv.sha256.toLowerCase(), bytes: cv.bytes },
    timeoutMs: target.timeoutMs,
  };
}

/** The contact an application carries: what the candidate approved in the draft, else the approved profile. */
export interface SubmitContact {
  fullName: string | null;
  email: string | null;
  phone: string | null;
}

/**
 * Name, e-mail and phone as `buildSubmitRequest` sends them: the values approved in the draft for
 * the form's contact questions, else the approved profile's. Null = nothing to send.
 */
export function submitContactOf(
  draft: Pick<ApplicationDraftRow, 'answers' | 'expectedFields'>,
  profile: ProfileData,
): SubmitContact {
  const byId = new Map(draft.answers.resolved.map((answer) => [answer.questionId, answer]));
  const contact: Partial<Record<'fullName' | 'email' | 'phone', string>> = {};
  for (const question of draft.expectedFields) {
    const answer = byId.get(question.id);
    if (answer?.status !== 'resolved' || isFileQuestion(question)) continue;
    if (question.semantic?.type === 'profile' && typeof answer.value === 'string') {
      const field = question.semantic.field;
      const text = answer.value.trim();
      if ((field === 'fullName' || field === 'email' || field === 'phone') && text !== '') {
        contact[field] = answer.value;
      }
    }
  }
  const fromProfile = (value: string | null): string | null => {
    const text = value?.trim() ?? '';
    return text === '' ? null : text;
  };
  return {
    fullName: contact.fullName ?? fromProfile(profile.contact.fullName.value),
    email: contact.email ?? fromProfile(profile.contact.email.value),
    phone: contact.phone ?? fromProfile(profile.contact.phone.value),
  };
}

/**
 * `application_attempts.request_hash`: a digest of what would be sent (never the content itself).
 * The CV is represented by its own digest; the timeout and the key are not part of it.
 */
export function hashSubmitRequest(request: SubmitRequest): string {
  return stableHash({
    job: request.job,
    formRevision: request.formRevision,
    answers: request.answers,
    candidate: request.candidate,
    resume: { filename: request.resume.filename, sha256: request.resume.sha256 },
  });
}

/**
 * `provider_receipts.summary`: ids, a revision and a digest composed from the draft, plus the
 * redacted facts the provider returned. No answer value and no CV content.
 */
export function buildReceiptSummary(
  draft: ApplicationDraftRow,
  input: { sourceJobId: string; cvSha256: string | null; provider: ProviderSummary },
): ReceiptSummary {
  const answered = new Set(
    draft.answers.resolved
      .filter((answer) => answer.status === 'resolved')
      .map((answer) => answer.questionId),
  );
  return {
    sourceJobId: input.sourceJobId,
    formRevision: draft.formRevision,
    questionIds: draft.expectedFields.filter((question) => answered.has(question.id)).map((q) => q.id),
    cvAssetId: draft.cvAssetId,
    cvSha256: input.cvSha256,
    provider: input.provider,
  };
}
