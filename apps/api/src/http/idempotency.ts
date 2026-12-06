// The Idempotency-Key store (30-api section 2): per user and route, the first request with a key
// runs and its response is kept; the same request again gets that response back; a different request
// under the same key is refused.
import { IDEMPOTENCY_KEY_HEADER, isIdempotencyKey } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { idempotencyKeys } from '@jaa/db';
import { AppError, stableHash } from '@jaa/platform';
import { and, eq, isNull, lte, or } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';

/** How long an unfinished first request blocks its key before a retry may take over (the process died). */
export const IDEMPOTENCY_IN_FLIGHT_MS = 2 * 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface IdempotencyScope {
  readonly userId: string;
  readonly routeId: string;
  readonly key: string;
  /** Hash of everything that makes two requests "the same request". */
  readonly requestHash: string;
}

export interface IdempotentResult {
  readonly status: number;
  /** undefined for a response without a body. */
  readonly body: unknown;
  /** True when the stored response of an earlier request is being sent again. */
  readonly replayed: boolean;
}

/** Reads and validates the header. Missing -> `idempotency_key_required`; malformed -> `validation_failed`. */
export function readIdempotencyKey(request: FastifyRequest): string {
  const header = request.headers[IDEMPOTENCY_KEY_HEADER.toLowerCase()];
  if (header === undefined || header === '') {
    throw new AppError('idempotency_key_required', `This request needs an ${IDEMPOTENCY_KEY_HEADER} header.`);
  }
  if (typeof header !== 'string' || !isIdempotencyKey(header)) {
    throw new AppError(
      'validation_failed',
      `${IDEMPOTENCY_KEY_HEADER} must be 16 to 128 characters: letters, digits, "-" or "_".`,
    );
  }
  return header;
}

export function hashRequest(parts: {
  method: string;
  routeId: string;
  params: unknown;
  query: unknown;
  body: unknown;
}): string {
  return stableHash(parts);
}

/**
 * Runs `execute` at most once per (user, route, key) and stores its response. `execute` returns the
 * final status and body (already parsed with the route's response schema).
 *
 * Not transactional with the handler: if the process dies after the handler committed and before
 * the response was stored, a retry runs the handler again after IDEMPOTENCY_IN_FLIGHT_MS. Services
 * behind idempotent routes must therefore tolerate a repeat (they do: they return the existing row).
 */
export async function withIdempotency(
  ctx: AppContext,
  scope: IdempotencyScope,
  execute: () => Promise<{ status: number; body: unknown }>,
): Promise<IdempotentResult> {
  const now = ctx.clock.now();
  const expiresAt = new Date(now.getTime() + ctx.config.retention.idempotencyKeysDays * DAY_MS);
  const match = and(
    eq(idempotencyKeys.userId, scope.userId),
    eq(idempotencyKeys.routeId, scope.routeId),
    eq(idempotencyKeys.key, scope.key),
  );

  const [inserted] = await ctx.db
    .insert(idempotencyKeys)
    .values({
      userId: scope.userId,
      routeId: scope.routeId,
      key: scope.key,
      requestHash: scope.requestHash,
      expiresAt,
      createdAt: now,
    })
    .onConflictDoNothing({ target: [idempotencyKeys.userId, idempotencyKeys.routeId, idempotencyKeys.key] })
    .returning({ id: idempotencyKeys.id });

  let rowId = inserted?.id;
  if (rowId === undefined) {
    // The key is known. Take it over when the old record has expired, or when its first request never
    // finished and is old enough to be presumed dead; the guarded UPDATE lets exactly one caller win.
    const staleBefore = new Date(now.getTime() - IDEMPOTENCY_IN_FLIGHT_MS);
    const [taken] = await ctx.db
      .update(idempotencyKeys)
      .set({
        requestHash: scope.requestHash,
        responseStatus: null,
        responseBody: null,
        expiresAt,
        createdAt: now,
      })
      .where(
        and(
          match,
          or(
            lte(idempotencyKeys.expiresAt, now),
            and(isNull(idempotencyKeys.responseStatus), lte(idempotencyKeys.createdAt, staleBefore)),
          ),
        ),
      )
      .returning({ id: idempotencyKeys.id });
    rowId = taken?.id;
  }

  if (rowId === undefined) {
    const [existing] = await ctx.db
      .select({
        requestHash: idempotencyKeys.requestHash,
        responseStatus: idempotencyKeys.responseStatus,
        responseBody: idempotencyKeys.responseBody,
      })
      .from(idempotencyKeys)
      .where(match)
      .limit(1);
    // Deleted between the two statements (a failed first request cleaning up): the client retries.
    if (existing === undefined) throw new AppError('conflict', 'Try the request again.');
    if (existing.requestHash !== scope.requestHash) {
      throw new AppError(
        'idempotency_key_reuse',
        `This ${IDEMPOTENCY_KEY_HEADER} was already used for a different request.`,
      );
    }
    if (existing.responseStatus === null) {
      throw new AppError('conflict', 'The first request with this key is still being processed.');
    }
    return {
      status: existing.responseStatus,
      body: existing.responseBody ?? undefined,
      replayed: true,
    };
  }

  const owned = eq(idempotencyKeys.id, rowId);
  let result: { status: number; body: unknown };
  try {
    result = await execute();
  } catch (error) {
    // Nothing is stored for a failed request: the same key may be used to try again.
    await ctx.db
      .delete(idempotencyKeys)
      .where(owned)
      .catch(() => undefined);
    throw error;
  }
  await ctx.db
    .update(idempotencyKeys)
    .set({ responseStatus: result.status, responseBody: result.body ?? null })
    .where(owned);
  return { status: result.status, body: result.body, replayed: false };
}
