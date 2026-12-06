// The one place an application's status changes, and the one place its events are written.
import { MAX_CODE_LENGTH, MAX_EVENT_DETAIL_KEYS, MAX_LINE_TEXT } from '@jaa/contracts';
import type { ApplicationEventType, ApplicationMode, ApplicationStatus, EventDetail } from '@jaa/contracts';
import { applicationEvents, applications, providerReceipts } from '@jaa/db';
import type { Db } from '@jaa/db';
import { assertTransition, isDomainError } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';

import { applicationNotFound } from './records';
import type { ApplicationRow } from './records';

/** A reason is a code (`form_changed`, `grant_revoked`, `missing_answer`), never a sentence or a value. */
const REASON_CODE = /^[a-z0-9][a-z0-9_.:-]*$/;

function assertReasonCode(reason: string | null): void {
  if (reason === null) return;
  if (reason.length > MAX_CODE_LENGTH || !REASON_CODE.test(reason)) {
    throw new AppError('internal_error', undefined, { details: { detail: 'status reason is not a code' } });
  }
}

/** Keeps a detail document inside the contract (`EventDetailSchema`): short strings, a bounded key count. */
function tidyDetail(detail: EventDetail | undefined): EventDetail {
  const out: EventDetail = {};
  if (detail === undefined) return out;
  for (const [key, value] of Object.entries(detail).slice(0, MAX_EVENT_DETAIL_KEYS)) {
    out[key.slice(0, 64)] = typeof value === 'string' ? value.slice(0, MAX_LINE_TEXT) : value;
  }
  return out;
}

export interface ApplicationEventInput {
  userId: string;
  applicationId: string;
  /** The run the event happened in, when there is one. */
  runId?: string | null;
  type: ApplicationEventType;
  fromStatus?: ApplicationStatus | null;
  toStatus?: ApplicationStatus | null;
  /** Redacted: codes, ids, counts and hostnames only. Never an answer value, a name or a link. */
  detail?: EventDetail;
  /** `ctx.clock.now()` of the caller. */
  at: Date;
}

/**
 * Appends one event to an application's feed. Write it late in the transaction: the row takes the
 * user's event lock until the transaction ends (see the note on `application_events`).
 */
export async function writeApplicationEvent(db: Db, input: ApplicationEventInput): Promise<void> {
  await db.insert(applicationEvents).values({
    userId: input.userId,
    applicationId: input.applicationId,
    runId: input.runId ?? null,
    type: input.type,
    fromStatus: input.fromStatus ?? null,
    toStatus: input.toStatus ?? null,
    detail: tidyDetail(input.detail),
    at: input.at,
    createdAt: input.at,
  });
}

export interface ApplicationTransitionInput {
  applicationId: string;
  userId: string;
  to: ApplicationStatus;
  /** Why: a code. Stored as `status_reason` (null clears it) and repeated in the event detail. */
  reason: string | null;
  /** `ctx.clock.now()` of the caller. */
  now: Date;
  /** Recorded on the EVENT. To change `applications.run_id` use `set.runId`. */
  runId?: string | null;
  /** Extra redacted facts for the event (codes, ids, counts, hostnames). */
  detail?: EventDetail;
  /** Refuse with `version_conflict` unless the row still has this version. */
  expectedVersion?: number;
  /** Columns that change together with the status. */
  set?: {
    mode?: ApplicationMode | null;
    currentDraftId?: string | null;
    runId?: string | null;
    submittedAt?: Date | null;
    manualReportedAt?: Date | null;
  };
}

/**
 * THE ONLY WAY A STATUS CHANGES. Checks the move against the domain state machine, updates the row
 * under its optimistic version (`WHERE version = <read>`, then `version + 1`) and appends one
 * `status_changed` event, all or nothing. `db` may be the root handle or a transaction handle; pass
 * the transaction handle when the move belongs to a larger change.
 *
 * - a move the table does not allow: `invalid_transition` (409), `details { from, to }`;
 * - the row changed underneath (or `expectedVersion` is stale): `version_conflict` (409);
 * - an application that is not this user's: `not_found`;
 * - `submitted` is refused unless a provider receipt for the application is already stored (insert
 *   the receipt first, in the same transaction); it sets `submitted_at` (default: `now`);
 * - `submitted_manual` sets `manual_reported_at` (default: `now`) and never touches `submitted_at`.
 */
export async function transitionApplication(
  db: Db,
  input: ApplicationTransitionInput,
): Promise<ApplicationRow> {
  const { applicationId, userId, to, reason, now } = input;
  assertReasonCode(reason);
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)))
      .limit(1);
    if (current === undefined) throw applicationNotFound();
    if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      throw new AppError('version_conflict', 'This application changed in the meantime. Reload it.', {
        details: { currentVersion: current.version },
      });
    }
    try {
      assertTransition(current.status, to);
    } catch (error) {
      if (!isDomainError(error)) throw error;
      throw new AppError('invalid_transition', error.message, { details: { from: current.status, to } });
    }

    const set = input.set ?? {};
    const patch: Partial<typeof applications.$inferInsert> = {
      status: to,
      statusReason: reason,
      version: current.version + 1,
      updatedAt: now,
    };
    if (set.mode !== undefined) patch.mode = set.mode;
    if (set.currentDraftId !== undefined) patch.currentDraftId = set.currentDraftId;
    if (set.runId !== undefined) patch.runId = set.runId;
    if (to === 'submitted') {
      // "Confirmed submitted" means the provider's receipt is on record, nothing less.
      const [receipt] = await tx
        .select({ id: providerReceipts.id })
        .from(providerReceipts)
        .where(and(eq(providerReceipts.applicationId, applicationId), eq(providerReceipts.userId, userId)))
        .limit(1);
      if (receipt === undefined) {
        throw new AppError('invalid_transition', 'A confirmed submission needs a provider receipt.', {
          details: { from: current.status, to, reason: 'receipt_required' },
        });
      }
      patch.submittedAt = set.submittedAt ?? now;
    } else if (set.submittedAt !== undefined) {
      patch.submittedAt = set.submittedAt;
    }
    if (to === 'submitted_manual') patch.manualReportedAt = set.manualReportedAt ?? now;
    else if (set.manualReportedAt !== undefined) patch.manualReportedAt = set.manualReportedAt;

    const [updated] = await tx
      .update(applications)
      .set(patch)
      .where(
        and(
          eq(applications.id, applicationId),
          eq(applications.userId, userId),
          eq(applications.version, current.version),
        ),
      )
      .returning();
    if (updated === undefined) {
      throw new AppError('version_conflict', 'This application changed in the meantime. Reload it.');
    }

    await writeApplicationEvent(tx, {
      userId,
      applicationId,
      runId: input.runId ?? null,
      type: 'status_changed',
      fromStatus: current.status,
      toStatus: to,
      detail: { ...(input.detail ?? {}), ...(reason === null ? {} : { reason }) },
      at: now,
    });
    return updated;
  });
}

/**
 * A change to an application that leaves its status alone (a new draft, an edited answer): the same
 * optimistic version rule as a transition, no event. Throws `version_conflict` when the row moved.
 */
export async function touchApplication(
  db: Db,
  application: Pick<ApplicationRow, 'id' | 'userId' | 'version'>,
  now: Date,
  set: { statusReason?: string | null; currentDraftId?: string | null; mode?: ApplicationMode | null } = {},
): Promise<ApplicationRow> {
  if (set.statusReason !== undefined) assertReasonCode(set.statusReason);
  const [updated] = await db
    .update(applications)
    .set({ ...set, version: application.version + 1, updatedAt: now })
    .where(
      and(
        eq(applications.id, application.id),
        eq(applications.userId, application.userId),
        eq(applications.version, application.version),
      ),
    )
    .returning();
  if (updated === undefined) {
    throw new AppError('version_conflict', 'This application changed in the meantime. Reload it.');
  }
  return updated;
}
