// Verified answers: one active record per (user, key, scope). A record is never edited in place:
// saving again supersedes the previous one, so what was approved when stays on record.
import { AnswerInputSchema, AnswerRecordSchema, MAX_ANSWERS_PER_USER } from '@jaa/contracts';
import type {
  AnswerInput,
  AnswerKey,
  AnswerList,
  AnswerRecord,
  AnswerScope,
  AnswerSource,
} from '@jaa/contracts';
import { isUniqueViolation, verifiedAnswers } from '@jaa/db';
import type { Db } from '@jaa/db';
import { canonicalScope, isCountryCode, isKnownCurrency, missingScopeFields } from '@jaa/domain';
import { AppError, sha256Hex } from '@jaa/platform';
import { and, asc, count, eq, isNull } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';

export const ANSWER_AUDIT_TYPES = { saved: 'answers.saved', deleted: 'answers.deleted' } as const;

type AnswerRow = typeof verifiedAnswers.$inferSelect;

/**
 * What "the same scope" means for the unique index: sha256 of the canonical scope text, in which
 * case, spacing and city aliases do not count ("Bangalore" and "Bengaluru" are one scope).
 */
export function answerScopeHash(key: AnswerKey, scope: AnswerScope): string {
  return sha256Hex(canonicalScope(key, scope));
}

/** A stored row as the contract record. Throws if the row does not satisfy the contract. */
export function toAnswerRecord(row: AnswerRow): AnswerRecord {
  return AnswerRecordSchema.parse({
    id: row.id,
    key: row.key,
    scope: row.scope,
    state: row.state,
    value: row.value ?? null,
    source: row.source,
    reusePermission: row.reusePermission,
    approvedAt: row.approvedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  });
}

/** The user's active (not superseded) records, oldest first. `db` may be a transaction handle. */
export async function loadActiveAnswers(db: Db, userId: string): Promise<AnswerRecord[]> {
  const rows = await db
    .select()
    .from(verifiedAnswers)
    .where(and(eq(verifiedAnswers.userId, userId), isNull(verifiedAnswers.supersededAt)))
    .orderBy(asc(verifiedAnswers.approvedAt), asc(verifiedAnswers.id))
    .limit(MAX_ANSWERS_PER_USER);
  return rows.map(toAnswerRecord);
}

/** `answersList` */
export async function listAnswers(ctx: AppContext, userId: string): Promise<AnswerList> {
  return { items: await loadActiveAnswers(ctx.db, userId) };
}

function invalid(path: string, code: string, message: string): AppError {
  return new AppError('validation_failed', 'This answer is not valid.', {
    details: { issues: [{ path, code, message }] },
  });
}

function tidyScope(scope: AnswerScope): AnswerScope {
  const out: AnswerScope = {};
  if (scope.country !== undefined) out.country = scope.country;
  if (scope.city !== undefined) {
    const city = scope.city.trim().replace(/\s+/g, ' ');
    if (city !== '') out.city = city;
  }
  if (scope.skillId !== undefined) out.skillId = scope.skillId;
  if (scope.fingerprint !== undefined) out.fingerprint = scope.fingerprint;
  return out;
}

/** Rules the contract schema cannot express: real codes, a usable expiry. */
function assertAnswerSemantics(input: AnswerInput, scope: AnswerScope, now: Date): void {
  const missing = missingScopeFields(input.key, scope);
  if (missing[0] !== undefined) {
    throw invalid(`scope.${missing[0]}`, 'scope_incomplete', 'This answer needs a scope.');
  }
  if (scope.country !== undefined && !isCountryCode(scope.country)) {
    throw invalid('scope.country', 'unknown_country', 'This is not a known country code.');
  }
  if (
    (input.key === 'compensation.expected' || input.key === 'compensation.current') &&
    input.value !== null &&
    !isKnownCurrency(input.value.money.currency)
  ) {
    throw invalid('value.money.currency', 'unknown_currency', 'This is not a known currency code.');
  }
  if (input.expiresAt !== null && new Date(input.expiresAt).getTime() <= now.getTime()) {
    throw invalid('expiresAt', 'expiry_in_past', 'The expiry date must be in the future.');
  }
}

export interface SaveAnswerOptions {
  /** Where the value came from. Default `user` (the candidate typed or confirmed it). */
  source?: AnswerSource;
  requestId?: string | null;
}

/**
 * Saves an answer on the handle it is given (pass the transaction handle to commit it with the change
 * that produced it, e.g. approving the profile). The previous active record for the same key and
 * scope is superseded, never overwritten; `approvedAt` is the injected clock's now.
 */
export async function saveVerifiedAnswer(
  ctx: Pick<AppContext, 'clock'>,
  db: Db,
  userId: string,
  input: AnswerInput,
  options: SaveAnswerOptions = {},
): Promise<AnswerRecord> {
  const parsed = AnswerInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError('validation_failed', 'This answer is not valid.', {
      details: {
        issues: parsed.error.issues.slice(0, 20).map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        })),
      },
    });
  }
  const answer = parsed.data;
  const now = ctx.clock.now();
  const scope = tidyScope(answer.scope);
  assertAnswerSemantics(answer, scope, now);
  const scopeHash = answerScopeHash(answer.key, scope);

  const superseded = await db
    .update(verifiedAnswers)
    .set({ supersededAt: now, updatedAt: now })
    .where(
      and(
        eq(verifiedAnswers.userId, userId),
        eq(verifiedAnswers.key, answer.key),
        eq(verifiedAnswers.scopeHash, scopeHash),
        isNull(verifiedAnswers.supersededAt),
      ),
    )
    .returning({ id: verifiedAnswers.id });

  if (superseded.length === 0) {
    const [active] = await db
      .select({ total: count() })
      .from(verifiedAnswers)
      .where(and(eq(verifiedAnswers.userId, userId), isNull(verifiedAnswers.supersededAt)));
    if ((active?.total ?? 0) >= MAX_ANSWERS_PER_USER) {
      throw new AppError('validation_failed', 'You have saved the maximum number of answers.', {
        details: { max: MAX_ANSWERS_PER_USER },
      });
    }
  }

  const [row] = await db
    .insert(verifiedAnswers)
    .values({
      userId,
      key: answer.key,
      scope,
      scopeHash,
      state: answer.state,
      value: answer.value,
      source: options.source ?? 'user',
      reusePermission: answer.reusePermission,
      approvedAt: now,
      expiresAt: answer.expiresAt === null ? null : new Date(answer.expiresAt),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (row === undefined) throw new AppError('internal_error');

  await writeAudit(db, {
    userId,
    type: ANSWER_AUDIT_TYPES.saved,
    // The key names the kind of fact, never its value.
    meta: { answerId: row.id, key: row.key, state: row.state, superseded: superseded.length },
    requestId: options.requestId ?? null,
    at: now,
  });
  return toAnswerRecord(row);
}

/** `answerPut` */
export async function putAnswer(
  ctx: AppContext,
  userId: string,
  input: AnswerInput,
  meta: { requestId?: string | null } = {},
): Promise<AnswerRecord> {
  try {
    return await ctx.db.transaction((tx) =>
      saveVerifiedAnswer(ctx, tx, userId, input, { requestId: meta.requestId ?? null }),
    );
  } catch (error) {
    // Two saves of the same key and scope at once: one wins, the other is asked to try again.
    if (isUniqueViolation(error, 'verified_answers_current_uq')) {
      throw new AppError('conflict', 'This answer was saved elsewhere at the same time. Try again.');
    }
    throw error;
  }
}

/**
 * `answerDelete`: removes the active record and the superseded history of the same key and scope
 * (the candidate asked for the fact to be gone, not for the latest edit to be undone). An id that
 * names nothing of this user, or a record that is no longer the active one, is `not_found`.
 */
export async function deleteAnswer(
  ctx: AppContext,
  userId: string,
  answerId: string,
  meta: { requestId?: string | null } = {},
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: verifiedAnswers.id, key: verifiedAnswers.key, scopeHash: verifiedAnswers.scopeHash })
      .from(verifiedAnswers)
      .where(
        and(
          eq(verifiedAnswers.id, answerId),
          eq(verifiedAnswers.userId, userId),
          isNull(verifiedAnswers.supersededAt),
        ),
      )
      .limit(1);
    if (row === undefined) throw new AppError('not_found', 'This answer does not exist.');
    const removed = await tx
      .delete(verifiedAnswers)
      .where(
        and(
          eq(verifiedAnswers.userId, userId),
          eq(verifiedAnswers.key, row.key),
          eq(verifiedAnswers.scopeHash, row.scopeHash),
        ),
      )
      .returning({ id: verifiedAnswers.id });
    await writeAudit(tx, {
      userId,
      type: ANSWER_AUDIT_TYPES.deleted,
      meta: { answerId: row.id, key: row.key, records: removed.length },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
}
