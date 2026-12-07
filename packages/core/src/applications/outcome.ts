// What happened after an application was sent: the candidate's own report, one tap. A field of its
// own that never changes the submission status (10-domain section 8 is untouched).
import type { Application, ApplicationOutcomeBody } from '@jaa/contracts';
import { applications } from '@jaa/db';
import { canRecordOutcome, normalizeOutcomeNote } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';

import type { AppContext } from '../context';
import { buildApplication } from './detail';
import { requireApplication } from './records';
import { writeApplicationEvent } from './transition';

/**
 * `applicationOutcome`: records (or clears, with `outcome: null`) what happened after sending.
 * - only a sent (`submitted`) or applied (`submitted_manual`) application has an outcome, anything
 *   else is `invalid_transition` (`details.reason = 'not_sent'`);
 * - idempotent by nature: asking for what is already stored changes nothing and writes no event;
 * - `note` omitted keeps the stored note while the outcome stays the same, and is dropped when the
 *   outcome changes; `null` or blank clears it. The note is never written to an event or a log;
 * - writes one `outcome_recorded` event with the outcome codes only.
 */
export async function recordOutcome(
  ctx: AppContext,
  userId: string,
  applicationId: string,
  body: ApplicationOutcomeBody,
): Promise<Application> {
  const now = ctx.clock.now();
  const normalized = normalizeOutcomeNote(body.note);
  if (!normalized.ok) {
    throw new AppError('validation_failed', 'The note contains characters that cannot be saved.', {
      details: { part: 'body', issues: [{ path: 'note', code: normalized.reason }] },
    });
  }
  const row = await ctx.db.transaction(async (tx) => {
    const application = await requireApplication(tx, userId, applicationId);
    if (!canRecordOutcome(application.status)) {
      throw new AppError(
        'invalid_transition',
        'You can say what happened once the application was sent or you applied yourself.',
        { details: { from: application.status, action: 'outcome', reason: 'not_sent' } },
      );
    }
    const outcome = body.outcome;
    const note =
      outcome === null
        ? null
        : body.note === undefined
          ? outcome === application.outcome
            ? application.outcomeNote
            : null
          : normalized.note;
    if (outcome === application.outcome && note === application.outcomeNote) return application;

    const [updated] = await tx
      .update(applications)
      .set({
        outcome,
        // A new outcome is dated now; an edited note keeps the date of the outcome it belongs to.
        outcomeAt: outcome === null ? null : outcome === application.outcome ? application.outcomeAt : now,
        outcomeNote: note,
        version: application.version + 1,
        updatedAt: now,
      })
      .where(
        and(
          eq(applications.id, application.id),
          eq(applications.userId, userId),
          eq(applications.version, application.version),
        ),
      )
      .returning();
    if (updated === undefined) {
      throw new AppError('version_conflict', 'This application changed in the meantime. Reload it.');
    }
    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      type: 'outcome_recorded',
      detail: { outcome, previous: application.outcome, hasNote: note !== null },
      at: now,
    });
    return updated;
  });
  return buildApplication(ctx, ctx.db, row);
}
