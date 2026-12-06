import { MAX_COVERAGE_ENTRIES } from '@jaa/contracts';
import type { BoardCoverage, BoardSelection, SourceList } from '@jaa/contracts';
import { sourceBoards } from '@jaa/db';
import type { Db } from '@jaa/db';
import type { PolicyBoard } from '@jaa/domain';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { AppContext } from '../context';
import { DISCOVERY_SETTINGS } from './settings';

export type SourceBoardRow = typeof sourceBoards.$inferSelect;

/** The board facts the effective policy reads for `discover`. */
export function policyBoardOf(board: SourceBoardRow): PolicyBoard {
  return {
    enabled: board.enabled,
    allowedUseConfirmed: board.allowedUseConfirmedAt !== null,
    isFixture: board.isFixture,
  };
}

/**
 * How current a board's data is. `failed` = the latest attempt failed (older data may still be
 * shown, `lastSuccessAt` says how old); `stale` = no successful refresh within the freshness window.
 */
export function boardCoverage(board: SourceBoardRow, now: Date): BoardCoverage {
  const lastSuccessAt = board.lastRefreshSucceededAt?.toISOString() ?? null;
  if (board.consecutiveFailures > 0) {
    return { state: 'failed', lastSuccessAt, errorCode: board.lastErrorCode ?? 'upstream_error' };
  }
  if (board.lastRefreshSucceededAt === null) return { state: 'never', lastSuccessAt: null, errorCode: null };
  const age = now.getTime() - board.lastRefreshSucceededAt.getTime();
  return {
    state: age > DISCOVERY_SETTINGS.freshnessWindowMs ? 'stale' : 'fresh',
    lastSuccessAt,
    errorCode: null,
  };
}

/**
 * Is it time to ask the source again? A healthy board is due once its interval has passed; a failing
 * one is retried with a doubling pause that never exceeds its interval.
 */
export function isBoardDue(board: SourceBoardRow, now: Date): boolean {
  const intervalMs = board.refreshIntervalSeconds * 1_000;
  if (board.consecutiveFailures > 0 && board.lastRefreshFailedAt !== null) {
    const pause = Math.min(
      intervalMs,
      DISCOVERY_SETTINGS.failureBackoffBaseMs * 2 ** Math.min(board.consecutiveFailures - 1, 10),
    );
    return now.getTime() - board.lastRefreshFailedAt.getTime() >= pause;
  }
  if (board.lastRefreshSucceededAt === null) return true;
  return now.getTime() - board.lastRefreshSucceededAt.getTime() >= intervalMs;
}

export async function loadBoard(db: Db, boardId: string): Promise<SourceBoardRow | null> {
  const [row] = await db.select().from(sourceBoards).where(eq(sourceBoards.id, boardId)).limit(1);
  return row ?? null;
}

/** The enabled boards a selection names, in a stable order. Unknown and disabled ids are left out. */
export async function loadSelectedBoards(db: Db, selection: BoardSelection): Promise<SourceBoardRow[]> {
  if (selection !== 'all' && selection.length === 0) return [];
  return db
    .select()
    .from(sourceBoards)
    .where(
      and(
        eq(sourceBoards.enabled, true),
        selection === 'all' ? undefined : inArray(sourceBoards.id, [...selection]),
      ),
    )
    .orderBy(asc(sourceBoards.provider), asc(sourceBoards.tenant))
    .limit(MAX_COVERAGE_ENTRIES);
}

/** `sourcesList`: every configured board with its coverage. The same list for every signed-in user. */
export async function listSources(ctx: AppContext, _userId: string): Promise<SourceList> {
  const now = ctx.clock.now();
  const rows = await ctx.db
    .select()
    .from(sourceBoards)
    .orderBy(asc(sourceBoards.companyName), asc(sourceBoards.provider), asc(sourceBoards.tenant))
    .limit(MAX_COVERAGE_ENTRIES);
  return {
    boards: rows.map((board) => ({
      id: board.id,
      provider: board.provider,
      companyName: board.companyName,
      enabled: board.enabled,
      isFixture: board.isFixture,
      postingCount: board.postingCount,
      coverage: boardCoverage(board, now),
    })),
  };
}
