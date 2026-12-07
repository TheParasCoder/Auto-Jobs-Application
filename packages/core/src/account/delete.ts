// Account deletion: one transaction removes every row the user owns (the `users` row cascades) and
// queues the purge of their CV files; shared feed jobs are not theirs and are left alone.
import { ACCOUNT_DELETE_CONFIRMATION, MAX_PURGE_KEYS, OPEN_RUN_STATUSES } from '@jaa/contracts';
import {
  accountDeletions,
  applicationAttempts,
  applications,
  autoRunItems,
  autoRuns,
  cvAssets,
  jobs,
  searchRuns,
  users,
} from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError, cvObjectPrefix, sha256Hex } from '@jaa/platform';
import { and, count, eq, inArray, sql } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { ACCOUNT_AUDIT_TYPES } from './export';

/** The tombstone's reference to the deleted account: a hash, so the row holds nothing personal. */
export function accountUserRefHash(userId: string): string {
  return sha256Hex(`user:${userId}`);
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}

async function enqueuePurge(ctx: AppContext, db: Db, keys: readonly string[]): Promise<void> {
  for (const part of chunk(keys, MAX_PURGE_KEYS)) {
    await ctx.queue.enqueue(db, { kind: 'storage.purge', payload: { keys: part } });
  }
}

/**
 * Stops whatever is still queued for the user: the open run and its pending items, and queued jobs
 * that name one of their rows. A job a worker is already running is left to finish; it will find its
 * rows gone.
 */
async function stopPendingWork(db: Db, userId: string, now: Date): Promise<{ runsStopped: number }> {
  const stopped = await db
    .update(autoRuns)
    .set({ status: 'stopped', stoppedAt: now, updatedAt: now })
    .where(and(eq(autoRuns.userId, userId), inArray(autoRuns.status, OPEN_RUN_STATUSES)))
    .returning({ id: autoRuns.id });
  if (stopped.length > 0) {
    await db
      .update(autoRunItems)
      .set({ state: 'cancelled', updatedAt: now })
      .where(
        and(
          inArray(
            autoRunItems.runId,
            stopped.map((run) => run.id),
          ),
          eq(autoRunItems.state, 'pending'),
        ),
      );
  }
  const owned = (kind: string, field: string, ids: ReturnType<typeof sql>) =>
    sql`(${jobs.kind} = ${kind} and ${jobs.payload} ->> ${field} in (${ids}))`;
  await db
    .delete(jobs)
    .where(
      and(
        eq(jobs.status, 'queued'),
        sql`(${sql.join(
          [
            owned(
              'cv.process',
              'cvAssetId',
              sql`select ${cvAssets.id}::text from ${cvAssets} where ${cvAssets.userId} = ${userId}`,
            ),
            owned(
              'search.execute',
              'runId',
              sql`select ${searchRuns.id}::text from ${searchRuns} where ${searchRuns.userId} = ${userId}`,
            ),
            owned(
              'application.submit',
              'applicationId',
              sql`select ${applications.id}::text from ${applications} where ${applications.userId} = ${userId}`,
            ),
            owned(
              'application.prepare',
              'applicationId',
              sql`select ${applications.id}::text from ${applications} where ${applications.userId} = ${userId}`,
            ),
            owned(
              'application.reconcile',
              'attemptId',
              sql`select ${applicationAttempts.id}::text from ${applicationAttempts} where ${applicationAttempts.userId} = ${userId}`,
            ),
          ],
          sql` or `,
        )})`,
      ),
    );
  return { runsStopped: stopped.length };
}

/** Objects under the user's storage prefixes that no row named (an interrupted upload, a moved file). */
async function findStrayObjects(
  ctx: AppContext,
  userId: string,
  known: ReadonlySet<string>,
): Promise<string[]> {
  const stray: string[] = [];
  for (const stage of ['quarantine', 'clean'] as const) {
    for (const key of await ctx.storage.list(cvObjectPrefix(stage, userId))) {
      if (!known.has(key)) stray.push(key);
    }
  }
  return stray;
}

export interface DeleteAccountInput {
  /** Must be exactly `ACCOUNT_DELETE_CONFIRMATION`: the route checks it, and so does this service. */
  confirm: string;
  requestId?: string | null;
}

/**
 * `accountDelete`. In one transaction: stop the open run and queued work, collect the storage keys of
 * the user's CVs, delete the `users` row (every owned row cascades, sessions and tokens included, so
 * the old tokens name nothing), write the tombstone and enqueue `storage.purge`. Either all of it
 * happens or none of it.
 */
export async function deleteAccount(
  ctx: AppContext,
  userId: string,
  input: DeleteAccountInput,
): Promise<void> {
  if (input.confirm !== ACCOUNT_DELETE_CONFIRMATION) {
    throw new AppError('validation_failed', 'Type the confirmation phrase exactly to delete your account.', {
      details: { issues: [{ path: 'confirm', code: 'confirmation_mismatch', message: 'Does not match.' }] },
    });
  }
  const now = ctx.clock.now();

  const keys = await ctx.db.transaction(async (tx) => {
    const [marked] = await tx
      .update(users)
      .set({ status: 'deleting', updatedAt: now })
      .where(eq(users.id, userId))
      .returning({ id: users.id });
    if (marked === undefined) throw new AppError('unauthenticated');

    const [inFlight] = await tx
      .select({ total: count() })
      .from(applicationAttempts)
      .where(and(eq(applicationAttempts.userId, userId), eq(applicationAttempts.status, 'sending')));
    const { runsStopped } = await stopPendingWork(tx, userId, now);

    const assetRows = await tx
      .select({ storageKey: cvAssets.storageKey })
      .from(cvAssets)
      .where(eq(cvAssets.userId, userId));
    const storageKeys = [...new Set(assetRows.map((row) => row.storageKey))];

    // Runs first: their consent receipt is referenced with ON DELETE RESTRICT.
    await tx.delete(autoRuns).where(eq(autoRuns.userId, userId));
    await tx.delete(users).where(eq(users.id, userId));

    const [tombstone] = await tx
      .insert(accountDeletions)
      .values({
        userRefHash: accountUserRefHash(userId),
        requestedAt: now,
        completedAt: now,
        objectsPurged: storageKeys.length,
        createdAt: now,
      })
      .returning({ id: accountDeletions.id });
    await enqueuePurge(ctx, tx, storageKeys);
    await writeAudit(tx, {
      // The account is gone: the event belongs to no user and carries counts only.
      userId: null,
      type: ACCOUNT_AUDIT_TYPES.deleted,
      meta: {
        tombstoneId: tombstone?.id ?? null,
        objects: storageKeys.length,
        runsStopped,
        attemptsInFlight: inFlight?.total ?? 0,
      },
      requestId: input.requestId ?? null,
      at: now,
    });
    return storageKeys;
  });

  // After the commit nothing can be uploaded for this user any more. Anything under their prefixes
  // that no row named is purged too; a failure here leaves the account deleted and is only logged.
  try {
    const stray = await findStrayObjects(ctx, userId, new Set(keys));
    if (stray.length > 0) await enqueuePurge(ctx, ctx.db, stray);
  } catch {
    ctx.logger.warn('account deletion: could not list stored objects', {
      tombstone: accountUserRefHash(userId),
    });
  }
}
