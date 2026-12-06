// Operator board list (OPERATOR_BOARDS_FILE, format of config/boards.example.json) -> source_boards.
// Nothing is fetched from a board that is not listed here, enabled, and confirmed for allowed use.
import { MAX_COMPANY_NAME, MAX_COVERAGE_ENTRIES, MAX_LINE_TEXT } from '@jaa/contracts';
import type { ProviderId } from '@jaa/contracts';
import { sourceBoards } from '@jaa/db';
import { PUBLIC_BOARD_PROVIDERS } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';

/** One unfinished refresh per board at a time. */
function feedRefreshDedupeKey(boardId: string): string {
  return `feed.refresh:${boardId}`;
}

export const OPS_BOARD_AUDIT_TYPES = { synced: 'ops.boards_synced' } as const;

/** Shortest refresh interval an operator may configure (the providers ask for no more than hourly). */
export const MIN_BOARD_REFRESH_SECONDS = 3600;
export const MAX_BOARD_REFRESH_SECONDS = 7 * 24 * 3600;
export const DEFAULT_BOARD_REFRESH_SECONDS = 6 * 3600;

/** A board token / site / job-board name: it becomes part of a provider URL, so the alphabet is small. */
const TENANT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const LEVER_REGIONS = ['us', 'eu'] as const;

const OperatorBoardSchema = z.strictObject({
  provider: z.enum(['greenhouse', 'lever', 'ashby']),
  tenant: z
    .string()
    .regex(TENANT_PATTERN, 'Use the board token, site or job-board name as the provider spells it'),
  companyName: z.string().trim().min(1).max(MAX_COMPANY_NAME),
  region: z.enum(LEVER_REGIONS).nullable().default(null),
  enabled: z.boolean(),
  allowedUse: z.strictObject({
    confirmedAt: z.iso.datetime({ offset: true }).nullable(),
    note: z.string().trim().max(MAX_LINE_TEXT),
  }),
  refreshIntervalSeconds: z
    .number()
    .int()
    .min(MIN_BOARD_REFRESH_SECONDS)
    .max(MAX_BOARD_REFRESH_SECONDS)
    .default(DEFAULT_BOARD_REFRESH_SECONDS),
});

/** The operator boards file: `{ _comment?, boards: [...] }`. Unknown keys are rejected (typos must not pass). */
export const OperatorBoardsFileSchema = z.strictObject({
  _comment: z.string().optional(),
  boards: z.array(OperatorBoardSchema).max(MAX_COVERAGE_ENTRIES),
});
export type OperatorBoardsFile = z.infer<typeof OperatorBoardsFileSchema>;
export type OperatorBoard = OperatorBoardsFile['boards'][number];

export interface BoardsFileIssue {
  /** Where in the file, e.g. `boards.2.allowedUse.confirmedAt`. */
  path: string;
  message: string;
}

export interface BoardsSyncResult {
  created: number;
  updated: number;
  unchanged: number;
  /** Boards of an earlier file that are no longer listed: switched off, never deleted. */
  disabled: number;
  /** Listed boards that are enabled after the sync. */
  enabled: number;
  total: number;
}

function boardKey(board: { provider: string; tenant: string }): string {
  return `${board.provider}/${board.tenant.toLowerCase()}`;
}

/** Validates the parsed JSON of the operator file. Throws `validation_failed` listing every problem. */
export function parseOperatorBoardsFile(parsedFile: unknown, now: Date): OperatorBoardsFile {
  const parsed = OperatorBoardsFileSchema.safeParse(parsedFile);
  if (!parsed.success) {
    const issues: BoardsFileIssue[] = parsed.error.issues
      .slice(0, 50)
      .map((issue) => ({ path: issue.path.join('.'), message: issue.message }));
    throw new AppError('validation_failed', 'The boards file is not valid.', { details: { issues } });
  }
  const issues: BoardsFileIssue[] = [];
  const seen = new Set<string>();
  parsed.data.boards.forEach((board, index) => {
    const at = `boards.${String(index)}`;
    const key = boardKey(board);
    if (seen.has(key)) issues.push({ path: `${at}.tenant`, message: 'This board is listed twice.' });
    seen.add(key);
    if (board.provider === 'lever' ? board.region === null : board.region !== null) {
      issues.push({
        path: `${at}.region`,
        message: board.provider === 'lever' ? 'Lever needs a region: us or eu.' : 'Only Lever uses a region.',
      });
    }
    const confirmedAt = board.allowedUse.confirmedAt;
    if (confirmedAt !== null && new Date(confirmedAt).getTime() > now.getTime()) {
      issues.push({
        path: `${at}.allowedUse.confirmedAt`,
        message: 'The confirmation date is in the future.',
      });
    }
    if (board.enabled && confirmedAt === null) {
      issues.push({
        path: `${at}.allowedUse.confirmedAt`,
        message: 'A board without a confirmation date must stay disabled.',
      });
    }
    if (board.enabled && board.allowedUse.note === '') {
      issues.push({ path: `${at}.allowedUse.note`, message: 'Say on what basis this board may be read.' });
    }
  });
  if (issues.length > 0) {
    throw new AppError('validation_failed', 'The boards file is not valid.', { details: { issues } });
  }
  return parsed.data;
}

/**
 * Makes `source_boards` match the operator file: listed boards are created or updated, operator
 * boards that are no longer listed are disabled (their history stays), fixture boards are never
 * touched. A newly enabled board gets a `feed.refresh` job in the same transaction. All or nothing.
 */
export async function syncBoards(
  ctx: AppContext,
  parsedFile: unknown,
  options: { updatedBy?: string } = {},
): Promise<BoardsSyncResult> {
  const now = ctx.clock.now();
  const file = parseOperatorBoardsFile(parsedFile, now);
  const providers: readonly ProviderId[] = PUBLIC_BOARD_PROVIDERS;

  return ctx.db.transaction(async (tx) => {
    const existing = await tx.select().from(sourceBoards);
    const byKey = new Map(existing.map((row) => [boardKey(row), row]));
    const result: BoardsSyncResult = {
      created: 0,
      updated: 0,
      unchanged: 0,
      disabled: 0,
      enabled: 0,
      total: 0,
    };
    const listed = new Set<string>();

    for (const [index, board] of file.boards.entries()) {
      const key = boardKey(board);
      listed.add(key);
      const current = byKey.get(key);
      if (current?.isFixture === true) {
        throw new AppError('validation_failed', 'The boards file is not valid.', {
          details: {
            issues: [
              {
                path: `boards.${String(index)}.tenant`,
                message: 'This name belongs to a built-in test board.',
              },
            ],
          },
        });
      }
      const confirmedAt =
        board.allowedUse.confirmedAt === null ? null : new Date(board.allowedUse.confirmedAt);
      const values = {
        companyName: board.companyName,
        region: board.region,
        enabled: board.enabled,
        allowedUseNote: board.allowedUse.note,
        allowedUseConfirmedAt: confirmedAt,
        refreshIntervalSeconds: board.refreshIntervalSeconds,
      };
      result.total += 1;
      if (board.enabled) result.enabled += 1;

      let boardId: string;
      let newlyEnabled = false;
      if (current === undefined) {
        const [row] = await tx
          .insert(sourceBoards)
          .values({
            provider: board.provider,
            tenant: board.tenant,
            ...values,
            isFixture: false,
            createdAt: now,
            updatedAt: now,
          })
          .returning({ id: sourceBoards.id });
        if (row === undefined) throw new AppError('internal_error');
        boardId = row.id;
        newlyEnabled = board.enabled;
        result.created += 1;
      } else {
        boardId = current.id;
        const same =
          current.tenant === board.tenant &&
          current.companyName === values.companyName &&
          current.region === values.region &&
          current.enabled === values.enabled &&
          current.allowedUseNote === values.allowedUseNote &&
          (current.allowedUseConfirmedAt?.getTime() ?? null) === (confirmedAt?.getTime() ?? null) &&
          current.refreshIntervalSeconds === values.refreshIntervalSeconds;
        if (same) {
          result.unchanged += 1;
        } else {
          // The stored ETag pins postings mapped with the old company name or region: drop it, so the
          // next refresh reads the listing in full.
          const mappingInputChanged =
            current.tenant !== board.tenant ||
            current.companyName !== values.companyName ||
            current.region !== values.region;
          await tx
            .update(sourceBoards)
            .set({
              ...values,
              tenant: board.tenant,
              ...(mappingInputChanged ? { etag: null, etagMappingVersion: null } : {}),
              updatedAt: now,
            })
            .where(eq(sourceBoards.id, current.id));
          newlyEnabled = board.enabled && !current.enabled;
          result.updated += 1;
        }
      }
      if (newlyEnabled) {
        await ctx.queue.enqueue(tx, {
          kind: 'feed.refresh',
          payload: { boardId },
          dedupeKey: feedRefreshDedupeKey(boardId),
        });
      }
    }

    for (const row of existing) {
      if (row.isFixture || !providers.includes(row.provider) || listed.has(boardKey(row)) || !row.enabled) {
        continue;
      }
      await tx
        .update(sourceBoards)
        .set({ enabled: false, updatedAt: now })
        .where(eq(sourceBoards.id, row.id));
      result.disabled += 1;
    }

    await writeAudit(tx, {
      userId: null,
      type: OPS_BOARD_AUDIT_TYPES.synced,
      meta: { ...result, by: (options.updatedBy ?? 'operator').slice(0, 120) },
      at: now,
    });
    return result;
  });
}
