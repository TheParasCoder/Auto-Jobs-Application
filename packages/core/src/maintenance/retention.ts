// Retention deletes of `maintenance.sweep` (20-data-model, "Retention"). Every period comes from
// `config.retention`; every cut-off is computed from the injected clock and compared with a column
// the services write from that same clock, never with the database's `now()`.
import {
  applicationDrafts,
  applications,
  auditEvents,
  authRefreshTokens,
  authSessions,
  authTransactions,
  canonicalJobs,
  idempotencyKeys,
  purgeFinished,
  searchResults,
  searchRuns,
  userJobLinks,
} from '@jaa/db';
import { and, eq, inArray, isNotNull, isNull, lt, lte, notExists, or, sql } from 'drizzle-orm';

import type { AppContext } from '../context';

const DAY_MS = 86_400_000;

/** Rows deleted per table in one sweep. Counts only: nothing here identifies a person. */
export interface RetentionResult {
  authTransactions: number;
  sessions: number;
  refreshTokens: number;
  idempotencyKeys: number;
  queueJobs: number;
  searchRuns: number;
  supersededDrafts: number;
  expiredJobs: number;
  auditEvents: number;
}

export type RetentionStep = keyof RetentionResult;

function cutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/**
 * One delete per retention rule, keyed by the counter it fills. Each is a single statement, so a
 * failure of one rule leaves the others untouched and the sweep can report it by name.
 */
export const RETENTION_STEPS: Readonly<Record<RetentionStep, (ctx: AppContext, now: Date) => Promise<number>>> =
  {
    // Sign-in attempts: kept `authTransactionsDays` past their own expiry (they are refused from the
    // moment they expire; this removes the state, nonce and verifier they still hold).
    authTransactions: async (ctx, now) => {
      const rows = await ctx.db
        .delete(authTransactions)
        .where(lt(authTransactions.expiresAt, cutoff(now, ctx.config.retention.authTransactionsDays)))
        .returning({ id: authTransactions.id });
      return rows.length;
    },

    // Sessions that ended (absolute expiry passed, or revoked) `sessionsDays` ago. Their refresh
    // tokens go with them (cascade).
    sessions: async (ctx, now) => {
      const before = cutoff(now, ctx.config.retention.sessionsDays);
      const rows = await ctx.db
        .delete(authSessions)
        .where(
          or(
            lt(authSessions.expiresAt, before),
            and(isNotNull(authSessions.revokedAt), lt(authSessions.revokedAt, before)),
          ),
        )
        .returning({ id: authSessions.id });
      return rows.length;
    },

    // Refresh tokens of sessions that are still kept: an expired token is refused either way.
    refreshTokens: async (ctx, now) => {
      const rows = await ctx.db
        .delete(authRefreshTokens)
        .where(lt(authRefreshTokens.expiresAt, cutoff(now, ctx.config.retention.sessionsDays)))
        .returning({ id: authRefreshTokens.id });
      return rows.length;
    },

    // The API stores `expires_at = created + idempotencyKeysDays`, so the period is already in the row.
    idempotencyKeys: async (ctx, now) => {
      const rows = await ctx.db
        .delete(idempotencyKeys)
        .where(lte(idempotencyKeys.expiresAt, now))
        .returning({ id: idempotencyKeys.id });
      return rows.length;
    },

    queueJobs: (ctx, now) =>
      purgeFinished(ctx.db, { before: cutoff(now, ctx.config.retention.queueJobsDays) }),

    // Finished searches with their results (cascade). A run that never finished is closed by the
    // sweep first and then ages like any other.
    searchRuns: async (ctx, now) => {
      const before = cutoff(now, ctx.config.retention.searchRunsDays);
      const rows = await ctx.db
        .delete(searchRuns)
        .where(
          and(
            inArray(searchRuns.status, ['completed', 'partial', 'failed']),
            or(
              lt(searchRuns.finishedAt, before),
              and(isNull(searchRuns.finishedAt), lt(searchRuns.updatedAt, before)),
            ),
          ),
        )
        .returning({ id: searchRuns.id });
      return rows.length;
    },

    // Replaced draft versions. The current draft of an application is never `superseded`; the
    // extra condition keeps it even if a status were ever wrong.
    supersededDrafts: async (ctx, now) => {
      const current = ctx.db
        .select({ one: sql`1` })
        .from(applications)
        .where(eq(applications.currentDraftId, applicationDrafts.id));
      const rows = await ctx.db
        .delete(applicationDrafts)
        .where(
          and(
            eq(applicationDrafts.status, 'superseded'),
            lt(applicationDrafts.updatedAt, cutoff(now, ctx.config.retention.supersededDraftsDays)),
            notExists(current),
          ),
        )
        .returning({ id: applicationDrafts.id });
      return rows.length;
    },

    // Shared feed postings that expired long ago and that nothing of any candidate points to any
    // more: no application (its history must stay readable), no merge / label / dismissal, no
    // result of a search that is still kept. Private manual jobs are never touched.
    expiredJobs: async (ctx, now) => {
      const hasApplication = ctx.db
        .select({ one: sql`1` })
        .from(applications)
        .where(eq(applications.canonicalJobId, canonicalJobs.id));
      const hasLink = ctx.db
        .select({ one: sql`1` })
        .from(userJobLinks)
        .where(
          or(
            eq(userJobLinks.canonicalJobId, canonicalJobs.id),
            eq(userJobLinks.mergedIntoJobId, canonicalJobs.id),
            eq(userJobLinks.dismissedDuplicateOf, canonicalJobs.id),
          ),
        );
      const hasResult = ctx.db
        .select({ one: sql`1` })
        .from(searchResults)
        .where(
          or(
            eq(searchResults.canonicalJobId, canonicalJobs.id),
            eq(searchResults.probableDuplicateOf, canonicalJobs.id),
          ),
        );
      const rows = await ctx.db
        .delete(canonicalJobs)
        .where(
          and(
            eq(canonicalJobs.sourceKind, 'feed'),
            isNull(canonicalJobs.ownerUserId),
            eq(canonicalJobs.status, 'expired'),
            lt(canonicalJobs.expiredAt, cutoff(now, ctx.config.retention.expiredJobsDays)),
            notExists(hasApplication),
            notExists(hasLink),
            notExists(hasResult),
          ),
        )
        .returning({ id: canonicalJobs.id });
      return rows.length;
    },

    auditEvents: async (ctx, now) => {
      const rows = await ctx.db
        .delete(auditEvents)
        .where(lt(auditEvents.at, cutoff(now, ctx.config.retention.auditEventsDays)))
        .returning({ id: auditEvents.id });
      return rows.length;
    },
  };

export const RETENTION_STEP_NAMES = Object.keys(RETENTION_STEPS) as RetentionStep[];

export function emptyRetentionResult(): RetentionResult {
  return {
    authTransactions: 0,
    sessions: 0,
    refreshTokens: 0,
    idempotencyKeys: 0,
    queueJobs: 0,
    searchRuns: 0,
    supersededDrafts: 0,
    expiredJobs: 0,
    auditEvents: 0,
  };
}
