import type { JobPayload } from '@jaa/contracts';
import { sourceBoards } from '@jaa/db';
import { AppError } from '@jaa/platform';
import { eq } from 'drizzle-orm';

import type { AppContext } from '../context';
import type { JobHandler } from '../jobs/types';
import { isBoardDue } from './boards';
import { executeSearch, failSearchRun } from './execute';
import { refreshSourceBoard } from './ingest';
import { DISCOVERY_SETTINGS } from './settings';

/**
 * `feed.refresh`. A source that fails is recorded on the board and the job ends: the next refresh
 * is the scheduler's decision, except for a short `Retry-After` the provider asked for.
 */
export const feedRefreshHandler: JobHandler = async (ctx, payload, meta) => {
  const { boardId } = payload as JobPayload<'feed.refresh'>;
  const outcome = await refreshSourceBoard(ctx, boardId, { signal: meta.signal });
  switch (outcome.status) {
    case 'not_found':
      throw new AppError('not_found', undefined, { details: { boardId } });
    case 'unavailable':
      if (outcome.code === 'feature_disabled') {
        // The provider is switched off in this deployment (a fixture board in production): nothing was
        // requested and retrying cannot help. An operator error, not a board failure.
        ctx.logger.error('feed refresh refused by the deployment', { boardId, code: outcome.code });
        return undefined;
      }
      // Any other refusal before a request (a malformed endpoint): retried, then left for an operator.
      throw new AppError('source_unavailable', undefined, { details: { boardId, code: outcome.code } });
    case 'denied':
      ctx.logger.info('feed refresh not allowed', { boardId, reason: outcome.reason });
      return undefined;
    case 'failed': {
      const waitMs = (outcome.retryAfterSeconds ?? 0) * 1_000;
      if (waitMs <= 0 || waitMs > DISCOVERY_SETTINGS.maxRetryAfterMs) return undefined;
      const [board] = await ctx.db
        .select({ failures: sourceBoards.consecutiveFailures })
        .from(sourceBoards)
        .where(eq(sourceBoards.id, boardId))
        .limit(1);
      if (board === undefined || board.failures > DISCOVERY_SETTINGS.maxRetryAfterFailures) return undefined;
      return { retryAt: new Date(ctx.clock.now().getTime() + waitMs) };
    }
    case 'ok':
    case 'not_modified':
      return undefined;
  }
};

/** `search.execute`. Safe to run twice; a run whose last attempt fails is closed as `failed`. */
export const searchExecuteHandler: JobHandler = async (ctx, payload, meta) => {
  const { runId } = payload as JobPayload<'search.execute'>;
  try {
    await executeSearch(ctx, runId, { signal: meta.signal });
  } catch (error) {
    if (meta.attempt >= meta.maxAttempts) await failSearchRun(ctx, runId, 'internal_error');
    throw error;
  }
};

/**
 * Enqueues a `feed.refresh` for every enabled board that is due (for the scheduler tick). One
 * unfinished job per board at most; returns how many were newly enqueued.
 */
export async function enqueueDueFeedRefreshes(ctx: AppContext): Promise<number> {
  const now = ctx.clock.now();
  const boards = await ctx.db.select().from(sourceBoards).where(eq(sourceBoards.enabled, true));
  let enqueued = 0;
  for (const board of boards) {
    if (board.allowedUseConfirmedAt === null || !isBoardDue(board, now)) continue;
    const result = await ctx.queue.enqueue(ctx.db, {
      kind: 'feed.refresh',
      payload: { boardId: board.id },
      dedupeKey: `feed.refresh:${board.id}`,
    });
    if (!result.deduped) enqueued += 1;
  }
  return enqueued;
}
