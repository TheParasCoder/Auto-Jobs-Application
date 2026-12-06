// Drafts: what the destination is expected to ask, what would be sent for each question and why,
// and the candidate's own job-specific confirmations. A draft never sends anything.
import { FormSchemaSchema } from '@jaa/contracts';
import type {
  ApplicationAnswerBody,
  ApplicationDetail,
  ApplicationPrepareDraftBody,
  ApplicationStatus,
  ConsentChecklist,
  DraftConfirmation,
  EventDetail,
  FormQuestion,
  FormSchema,
  QuestionValue,
  ResolvedAnswer,
} from '@jaa/contracts';
import { applicationDrafts, isUniqueViolation } from '@jaa/db';
import type { Db } from '@jaa/db';
import {
  applyCandidateConfirmation,
  canTransition,
  effectiveSensitivity,
  GENERIC_EXPECTED_FIELDS,
  isSensitiveQuestion,
  resolveForm,
  summarizeResolution,
  validateCandidateValue,
} from '@jaa/domain';
import { AppError, stableHash } from '@jaa/platform';
import { and, eq, max, ne } from 'drizzle-orm';

import { loadActiveAnswers, saveVerifiedAnswer } from '../answers';
import type { AppContext } from '../context';
import { CV_USABLE_STATUSES, getActiveResume } from '../cv';
import { effectiveJobStatus, loadVisibleJob } from '../discovery';
import type { CanonicalJobRow, JobAliasRef } from '../discovery';
import { loadAliasRefs } from '../discovery/job-records';
import { evaluatePolicy, loadPolicyFacts } from '../policy';
import { loadPreferences } from '../preferences';
import { loadApprovedProfile } from '../profile';
import { assertOnboardingComplete } from '../questionnaire';
import { buildApplicationDetail } from './detail';
import { currentDraft, findCv, requireApplication } from './records';
import type { ApplicationCvRow, ApplicationDraftRow, ApplicationRow } from './records';
import { reusableAnswerInput } from './reuse';
import { integrationAliasOf, jobRefOf } from './run-support';
import { touchApplication, transitionApplication, writeApplicationEvent } from './transition';

/** Statuses from which a (new) draft may be prepared. Anything queued, sent or closed is left alone. */
const PREPARABLE: readonly ApplicationStatus[] = [
  'discovered',
  'shortlisted',
  'draft_ready',
  'needs_review',
  'failed_final',
];
/** Statuses in which the candidate may still change the current draft. */
const EDITABLE: readonly ApplicationStatus[] = ['draft_ready', 'needs_review'];

type DraftTarget = 'draft_ready' | 'needs_review';

function refuseStatus(application: ApplicationRow, action: string, message: string): AppError {
  return new AppError('invalid_transition', message, { details: { from: application.status, action } });
}

function noDraft(): AppError {
  return new AppError('conflict', 'Prepare a draft for this application first.', {
    details: { reason: 'no_draft' },
  });
}

// --- The form ------------------------------------------------------------------------------------

type FormRead =
  /** Read through the integration, with the provider's revision. */
  | { source: 'provider_form'; form: FormSchema; outcome: 'ok' }
  /** The generic expected-field list; `outcome` is a code saying why no form was read. */
  | { source: 'generic'; outcome: string };

/**
 * Reads the employer form through the adapter only when the effective policy allows `readQuestions`
 * for that tenant right now. Everything else (no integration, no grant, kill switch, provider
 * unreachable, an answer that fails the contract) falls back to the generic list, so a manual
 * application can always be prepared. A posting the provider reports as closed or gone is refused.
 */
async function readJobForm(
  ctx: AppContext,
  aliases: readonly JobAliasRef[],
  signal: AbortSignal | undefined,
): Promise<FormRead> {
  const alias = integrationAliasOf(ctx, aliases, 'readQuestions');
  if (alias === null) return { source: 'generic', outcome: 'no_integration' };
  const adapter = ctx.providers.get(alias.provider);
  if (adapter === null || adapter.readQuestions === undefined) {
    return { source: 'generic', outcome: 'no_integration' };
  }
  const facts = await loadPolicyFacts(ctx.db, ctx, { provider: alias.provider, tenant: alias.tenant });
  const decision = evaluatePolicy(ctx, facts, {
    provider: alias.provider,
    tenant: alias.tenant,
    capability: 'readQuestions',
  });
  if (!decision.allowed) return { source: 'generic', outcome: `policy_${decision.reason}` };

  let result;
  try {
    result = await adapter.readQuestions(
      {
        clock: ctx.clock,
        logger: ctx.logger,
        environment: ctx.providerEnvironment,
        ...(signal === undefined ? {} : { signal }),
      },
      jobRefOf(alias),
    );
  } catch (error) {
    // An adapter rejects only before any request (not configured for this environment).
    const code = error instanceof AppError ? error.code : 'adapter_error';
    ctx.logger.warn('form read refused by the adapter', { provider: alias.provider, code });
    return { source: 'generic', outcome: code };
  }
  if (result.status === 'error') {
    if (result.code === 'job_closed' || result.code === 'not_found') {
      throw new AppError('job_expired', 'The employer no longer accepts applications for this posting.', {
        details: { reason: result.code },
      });
    }
    ctx.logger.warn('form read failed', { provider: alias.provider, code: result.code });
    return { source: 'generic', outcome: result.code };
  }
  // The form is provider text: it is re-checked against the contract before it is stored or shown.
  const parsed = FormSchemaSchema.safeParse(result.form);
  if (
    !parsed.success ||
    parsed.data.provider !== alias.provider ||
    parsed.data.tenant !== alias.tenant ||
    parsed.data.sourceJobId !== alias.sourceJobId ||
    new Set(parsed.data.questions.map((question) => question.id)).size !== parsed.data.questions.length
  ) {
    ctx.logger.warn('form read failed', { provider: alias.provider, code: 'invalid_response' });
    return { source: 'generic', outcome: 'invalid_response' };
  }
  return { source: 'provider_form', form: parsed.data, outcome: 'ok' };
}

// --- CV --------------------------------------------------------------------------------------------

function isUsableCv(cv: ApplicationCvRow): boolean {
  return (CV_USABLE_STATUSES as readonly string[]).includes(cv.status);
}

/** A CV the candidate named: it must be theirs, still exist and have been processed. */
async function requireUsableCv(db: Db, userId: string, cvAssetId: string): Promise<ApplicationCvRow> {
  const cv = await findCv(db, userId, cvAssetId);
  if (cv === null) throw new AppError('not_found', 'This CV was not found.');
  if (!isUsableCv(cv)) {
    throw new AppError('cv_not_ready', 'This CV cannot be used yet.', {
      details: { status: cv.status, statusReason: cv.statusReason },
    });
  }
  return cv;
}

/** The named CV, else the one the previous draft used (while still usable), else the active CV. */
async function chooseCv(
  db: Db,
  userId: string,
  explicitId: string | undefined,
  previous: ApplicationDraftRow | null,
): Promise<ApplicationCvRow | null> {
  if (explicitId !== undefined) return requireUsableCv(db, userId, explicitId);
  if (previous !== null && previous.cvAssetId !== null) {
    const kept = await findCv(db, userId, previous.cvAssetId);
    if (kept !== null && isUsableCv(kept)) return kept;
  }
  const active = await getActiveResume(db, userId);
  if (active === null) return null;
  const cv = await findCv(db, userId, active.id);
  return cv !== null && isUsableCv(cv) ? cv : null;
}

function cvAnswer(questionId: string, cv: ApplicationCvRow): ResolvedAnswer {
  return {
    questionId,
    status: 'resolved',
    value: cv.originalFilename,
    display: cv.originalFilename,
    source: { cvAssetId: cv.id },
    evidence: [],
    conversion: null,
  };
}

// --- Readiness -------------------------------------------------------------------------------------

/** The consent checklist: facts the server can check, recomputed whenever the draft changes. */
function buildChecklist(
  questions: readonly FormQuestion[],
  resolved: readonly ResolvedAnswer[],
  cv: ApplicationCvRow | null,
): ConsentChecklist {
  const byId = new Map(resolved.map((answer) => [answer.questionId, answer]));
  const isResolved = (question: FormQuestion): boolean => byId.get(question.id)?.status === 'resolved';
  const sensitive = questions.filter((question) => isSensitiveQuestion(question));
  const longAnswers = questions.filter((question) => question.type === 'textarea');
  const checklist: ConsentChecklist = [
    {
      id: 'profile_approved',
      label: 'Answers come from the profile and answers you approved.',
      required: true,
      satisfied: true,
    },
    {
      id: 'cv_selected',
      label: 'A CV is selected for this application.',
      required: true,
      satisfied: cv !== null,
    },
    {
      id: 'required_answers',
      label: 'Every required question has an answer you approved.',
      required: true,
      satisfied: summarizeResolution(questions, resolved).ready,
    },
  ];
  if (sensitive.length > 0) {
    checklist.push({
      id: 'sensitive_confirmed',
      label: 'Declarations and attestations are confirmed by you for this job.',
      required: sensitive.some((question) => question.required),
      satisfied: sensitive.filter((question) => question.required).every(isResolved),
    });
  }
  if (longAnswers.length > 0) {
    checklist.push({
      id: 'long_answers_reviewed',
      label: 'Free-text answers were reviewed by you before use.',
      required: longAnswers.some((question) => question.required),
      satisfied: longAnswers.every((question) => byId.get(question.id)?.status !== 'needs_review'),
    });
  }
  return checklist;
}

/** Why a draft is not ready, as a code: the review reason of the first required open question. */
function blockingReason(questions: readonly FormQuestion[], resolved: readonly ResolvedAnswer[]): string {
  const byId = new Map(resolved.map((answer) => [answer.questionId, answer]));
  for (const question of questions) {
    if (!question.required) continue;
    const answer = byId.get(question.id);
    if (answer?.status === 'needs_review') return answer.reason;
    if (answer?.status !== 'resolved') return 'missing_answer';
  }
  return 'needs_review';
}

/**
 * Brings the application to the status its draft implies, by legal moves only. Returns the updated
 * row; when the status already fits, only the version (and the reason, draft pointer) change.
 */
async function settleStatus(
  db: Db,
  application: ApplicationRow,
  target: DraftTarget,
  reason: string | null,
  now: Date,
  options: { currentDraftId?: string; detail?: EventDetail } = {},
): Promise<ApplicationRow> {
  const from = application.status;
  const draftPointer = options.currentDraftId === undefined ? {} : { currentDraftId: options.currentDraftId };
  if (from === target) {
    return touchApplication(db, application, now, { statusReason: reason, ...draftPointer });
  }
  const path: { to: ApplicationStatus; reason: string | null }[] = [];
  if (canTransition(from, target)) path.push({ to: target, reason });
  else if (from === 'discovered') path.push({ to: 'shortlisted', reason: null }, { to: target, reason });
  else if (from === 'failed_final' && target === 'needs_review') {
    // Reopened by the candidate, and the new draft still needs them.
    path.push({ to: 'draft_ready', reason: 'reopened' }, { to: 'needs_review', reason });
  } else {
    throw refuseStatus(application, 'draft', 'A draft cannot be changed for this application right now.');
  }
  let row = application;
  for (const [index, step] of path.entries()) {
    row = await transitionApplication(db, {
      applicationId: row.id,
      userId: row.userId,
      to: step.to,
      reason: step.reason,
      now,
      expectedVersion: row.version,
      ...(options.detail === undefined ? {} : { detail: options.detail }),
      ...(index === path.length - 1 ? { set: draftPointer } : {}),
    });
  }
  return row;
}

/**
 * Confirmations of the previous draft that still apply: same form revision and a question that is
 * word for word the same. A changed form or question asks the candidate again.
 */
function carryConfirmations(
  previous: ApplicationDraftRow | null,
  questions: readonly FormQuestion[],
  resolved: readonly ResolvedAnswer[],
  formRevision: string | null,
): { resolved: ResolvedAnswer[]; confirmations: DraftConfirmation[] } {
  const next = [...resolved];
  const confirmations: DraftConfirmation[] = [];
  if (previous === null || previous.formRevision !== formRevision) return { resolved: next, confirmations };
  for (const confirmation of previous.answers.confirmations) {
    const before = previous.expectedFields.find((question) => question.id === confirmation.questionId);
    const index = questions.findIndex((question) => question.id === confirmation.questionId);
    const question = questions[index];
    const answer = previous.answers.resolved.find((a) => a.questionId === confirmation.questionId);
    if (before === undefined || question === undefined || answer?.status !== 'resolved') continue;
    if (stableHash(before) !== stableHash(question)) continue;
    next[index] = answer;
    confirmations.push(confirmation);
  }
  return { resolved: next, confirmations };
}

// --- Services --------------------------------------------------------------------------------------

/**
 * `applicationPrepareDraft`: a new draft version. Reads the employer form when the policy allows
 * it for that tenant (else the generic expected-field list), resolves every question from the
 * APPROVED profile, the saved answers and the preferences, and moves the application to
 * `draft_ready` or `needs_review`. Nothing is sent and nothing is fetched from the posting link.
 */
export async function prepareDraft(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  body: ApplicationPrepareDraftBody = {},
  options: { signal?: AbortSignal } = {},
): Promise<ApplicationDetail> {
  const application = await requireApplication(ctx.db, userId, applicationId);
  if (!PREPARABLE.includes(application.status)) {
    throw refuseStatus(application, 'prepare_draft', 'A draft cannot be prepared for this application now.');
  }
  await assertOnboardingComplete(ctx, ctx.db, userId);
  const profile = await loadApprovedProfile(ctx.db, userId);
  if (profile === null) {
    throw new AppError('onboarding_incomplete', 'Approve your profile before preparing an application.', {
      details: { missing: ['profile'] },
    });
  }
  const job: CanonicalJobRow = await loadVisibleJob(ctx.db, userId, application.canonicalJobId);
  if (effectiveJobStatus(job, ctx.clock.now()) === 'expired') {
    throw new AppError('job_expired', 'This posting is no longer listed.');
  }
  const previous = await currentDraft(ctx.db, application);
  const cv = await chooseCv(ctx.db, userId, body.cvAssetId, previous);
  const aliases = (await loadAliasRefs(ctx.db, [job.id])).get(job.id) ?? [];

  // The only outbound call, and it happens outside any transaction.
  const read = await readJobForm(ctx, aliases, options.signal);
  const questions: FormQuestion[] =
    read.source === 'provider_form' ? read.form.questions : [...GENERIC_EXPECTED_FIELDS];
  const formRevision = read.source === 'provider_form' ? read.form.revision : null;

  const now = ctx.clock.now();
  const resolution = resolveForm(
    { questions },
    {
      profile: profile.data,
      answers: await loadActiveAnswers(ctx.db, userId),
      preferences: await loadPreferences(ctx.db, userId),
      job: { country: job.country, city: job.city, currency: job.compensation?.currency ?? null },
      now,
      cv: cv === null ? null : { cvAssetId: cv.id, filename: cv.originalFilename },
    },
  );
  const { resolved, confirmations } = carryConfirmations(
    previous,
    questions,
    resolution.answers,
    formRevision,
  );
  const summary = summarizeResolution(questions, resolved);

  const updated = await ctx.db
    .transaction(async (tx) => {
      const [last] = await tx
        .select({ version: max(applicationDrafts.version) })
        .from(applicationDrafts)
        .where(
          and(eq(applicationDrafts.applicationId, application.id), eq(applicationDrafts.userId, userId)),
        );
      const version = (last?.version ?? 0) + 1;
      await tx
        .update(applicationDrafts)
        .set({ status: 'superseded', updatedAt: now })
        .where(
          and(
            eq(applicationDrafts.applicationId, application.id),
            eq(applicationDrafts.userId, userId),
            ne(applicationDrafts.status, 'superseded'),
          ),
        );
      const [draft] = await tx
        .insert(applicationDrafts)
        .values({
          applicationId: application.id,
          userId,
          version,
          cvAssetId: cv?.id ?? null,
          profileRevisionId: profile.revisionId,
          postingRevision: job.postingRevision,
          formRevision,
          formSchema: read.source === 'provider_form' ? read.form : null,
          answers: { resolved, confirmations },
          expectedFields: questions,
          consentChecklist: buildChecklist(questions, resolved, cv),
          status: summary.ready ? 'ready' : 'needs_review',
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: applicationDrafts.id });
      if (draft === undefined) throw new AppError('internal_error');

      // `application` was read before the form was fetched: its version guards the whole change.
      const row = await settleStatus(
        tx,
        application,
        summary.ready ? 'draft_ready' : 'needs_review',
        summary.ready ? null : blockingReason(questions, resolved),
        now,
        { currentDraftId: draft.id, detail: { draftVersion: version } },
      );
      await writeApplicationEvent(tx, {
        userId,
        applicationId: application.id,
        type: 'draft_prepared',
        detail: {
          draftVersion: version,
          fieldsSource: read.source,
          formRead: read.outcome,
          questions: questions.length,
          reviewCount: summary.reviewCount,
          requiredReviewCount: summary.requiredReviewCount,
          carriedConfirmations: confirmations.length,
          cvSelected: cv !== null,
        },
        at: now,
      });
      return row;
    })
    .catch((error: unknown) => {
      if (isUniqueViolation(error, 'application_drafts_application_id_version_uq')) {
        throw new AppError(
          'conflict',
          'Another draft was prepared at the same time. Reload the application.',
        );
      }
      throw error;
    });
  return buildApplicationDetail(ctx, ctx.db, updated);
}

/** Writes the changed content of the CURRENT draft and brings the application's status in line. */
async function saveDraftContent(
  db: Db,
  application: ApplicationRow,
  draft: ApplicationDraftRow,
  next: { resolved: ResolvedAnswer[]; confirmations: DraftConfirmation[]; cv: ApplicationCvRow | null },
  now: Date,
): Promise<ApplicationRow> {
  const questions = draft.expectedFields;
  const summary = summarizeResolution(questions, next.resolved);
  await db
    .update(applicationDrafts)
    .set({
      answers: { resolved: next.resolved, confirmations: next.confirmations },
      cvAssetId: next.cv?.id ?? null,
      consentChecklist: buildChecklist(questions, next.resolved, next.cv),
      status: summary.ready ? 'ready' : 'needs_review',
      updatedAt: now,
    })
    .where(and(eq(applicationDrafts.id, draft.id), eq(applicationDrafts.userId, application.userId)));
  return settleStatus(
    db,
    application,
    summary.ready ? 'draft_ready' : 'needs_review',
    summary.ready ? null : blockingReason(questions, next.resolved),
    now,
    { detail: { draftVersion: draft.version } },
  );
}

/** Characters no form field should carry; line breaks and tabs are fine in a text area. */
function hasControlCharacters(value: string, multiline: boolean): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x7f) return true;
    if (code >= 0x20) continue;
    if (multiline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
    return true;
  }
  return false;
}

function invalidValue(code: string, message: string): AppError {
  return new AppError('validation_failed', message, {
    details: { part: 'body', reason: code, issues: [{ path: 'value', code, message }] },
  });
}

function assertCandidateValue(question: FormQuestion, value: QuestionValue): void {
  const check = validateCandidateValue(question, value);
  if (!check.ok) throw invalidValue('invalid_value', check.message);
  const texts = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  if (texts.some((text) => hasControlCharacters(text, question.type === 'textarea'))) {
    throw invalidValue('invalid_value', 'The answer contains characters that cannot be sent.');
  }
  const sensitivity = effectiveSensitivity(question);
  if (
    question.type === 'boolean' &&
    question.required &&
    value === false &&
    (sensitivity === 'legal_declaration' || sensitivity === 'terms')
  ) {
    throw invalidValue(
      'must_be_accepted',
      'This statement must be accepted to apply. Skip the application if you do not agree with it.',
    );
  }
}

/**
 * `applicationAnswer`: the candidate's own answer to one question of the current draft, for this
 * application only. It may also be saved for reuse, except for sensitive questions (refused, and
 * then nothing is recorded at all). Readiness and the application status are re-evaluated.
 */
export async function answerDraftQuestion(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  questionId: string,
  body: ApplicationAnswerBody,
  meta: { requestId?: string | null } = {},
): Promise<ApplicationDetail> {
  const now = ctx.clock.now();
  const updated = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    const draft = await currentDraft(tx, application);
    if (draft === null) throw noDraft();
    if (!EDITABLE.includes(application.status)) {
      throw refuseStatus(application, 'answer', 'Answers of this application can no longer be changed.');
    }
    const question = draft.expectedFields.find((candidate) => candidate.id === questionId);
    if (question === undefined) throw new AppError('not_found', 'This question is not part of the draft.');
    assertCandidateValue(question, body.value);
    const sensitive = isSensitiveQuestion(question);

    let savedAnswerId: string | null = null;
    if (body.saveForReuse !== undefined) {
      // `reusableAnswerInput` refuses a sensitive question before anything else (the one place that rule lives).
      const job = await loadVisibleJob(tx, userId, application.canonicalJobId);
      const record = await saveVerifiedAnswer(
        ctx,
        tx,
        userId,
        reusableAnswerInput(question, body.value, job, body.saveForReuse.reusePermission),
        { requestId: meta.requestId ?? null },
      );
      savedAnswerId = record.id;
    }

    const resolved = applyCandidateConfirmation(draft.answers.resolved, questionId, body.value, question).map(
      (answer): ResolvedAnswer =>
        answer.questionId === questionId && answer.status === 'resolved' && savedAnswerId !== null
          ? { ...answer, source: { answerId: savedAnswerId } }
          : answer,
    );
    const confirmations: DraftConfirmation[] = [
      ...draft.answers.confirmations.filter((confirmation) => confirmation.questionId !== questionId),
      { questionId, confirmedAt: now.toISOString(), savedAnswerId },
    ];
    const cv = draft.cvAssetId === null ? null : await findCv(tx, userId, draft.cvAssetId);
    const row = await saveDraftContent(tx, application, draft, { resolved, confirmations, cv }, now);
    // The event names the question and what kind it is. Never the value.
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      type: 'answer_confirmed',
      detail: { questionId, draftVersion: draft.version, sensitive, savedForReuse: savedAnswerId !== null },
      at: now,
    });
    return row;
  });
  return buildApplicationDetail(ctx, ctx.db, updated);
}

/**
 * Chooses the CV version the current draft will use (one of the candidate's processed CVs). The CV
 * question of the draft is answered with it and readiness is re-evaluated.
 */
export async function selectDraftCv(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  cvAssetId: string,
): Promise<ApplicationDetail> {
  const now = ctx.clock.now();
  const updated = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    const draft = await currentDraft(tx, application);
    if (draft === null) throw noDraft();
    if (!EDITABLE.includes(application.status)) {
      throw refuseStatus(application, 'select_cv', 'The CV of this application can no longer be changed.');
    }
    const cv = await requireUsableCv(tx, userId, cvAssetId);
    const fileQuestions = new Set(
      draft.expectedFields
        .filter((question) => question.semantic?.type === 'cv_file')
        .map((question) => question.id),
    );
    const resolved = draft.answers.resolved.map((answer) =>
      fileQuestions.has(answer.questionId) ? cvAnswer(answer.questionId, cv) : answer,
    );
    const row = await saveDraftContent(
      tx,
      application,
      draft,
      { resolved, confirmations: draft.answers.confirmations, cv },
      now,
    );
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      type: 'draft_prepared',
      detail: { draftVersion: draft.version, change: 'cv_selected', cvAssetId: cv.id },
      at: now,
    });
    return row;
  });
  return buildApplicationDetail(ctx, ctx.db, updated);
}
