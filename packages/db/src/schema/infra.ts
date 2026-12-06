import { JOB_KINDS, QUEUE_JOB_STATUSES } from '@jaa/contracts/enums';
import type { QueueJob, QueueJobStatus } from '@jaa/contracts';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, unique, uniqueIndex } from 'drizzle-orm/pg-core';

import { createdAt, literalList, oneOf, pk, timestamptz, updatedAt } from './columns';
import { ownerId } from './identity';

/** Queue statuses in which a job is unfinished and therefore still holds its dedupe key. */
export const ACTIVE_JOB_STATUSES = ['queued', 'running'] as const satisfies readonly QueueJobStatus[];

/** The durable queue. Rows are claimed with a lease; `queue.ts` is the only code that writes them. */
export const jobs = pgTable(
  'jobs',
  {
    id: pk(),
    kind: text('kind', { enum: JOB_KINDS }).notNull(),
    /** Ids only. Handlers reload the rows and re-check ownership and state. */
    payload: jsonb('payload').$type<QueueJob['payload']>().notNull(),
    status: text('status', { enum: QUEUE_JOB_STATUSES }).notNull().default('queued'),
    priority: integer('priority').notNull().default(0),
    runAt: timestamptz('run_at').notNull(),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedBy: text('locked_by'),
    /** The lease: a running job whose lease has passed is claimable again. */
    lockedUntil: timestamptz('locked_until'),
    dedupeKey: text('dedupe_key'),
    /** An error code, never a message. */
    lastError: text('last_error'),
    finishedAt: timestamptz('finished_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Per kind: two kinds can never block each other with the same key. The name predates `kind`.
    uniqueIndex('jobs_dedupe_key_uq')
      .on(t.kind, t.dedupeKey)
      .where(sql`${t.status} in (${literalList(ACTIVE_JOB_STATUSES)})`),
    check('jobs_kind_ck', oneOf(t.kind, JOB_KINDS)),
    check('jobs_status_ck', oneOf(t.status, QUEUE_JOB_STATUSES)),
    check(
      'jobs_attempts_ck',
      sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1 and ${t.attempts} <= ${t.maxAttempts}`,
    ),
    // A running job always has a lease and a holder. Without a lease it could never be claimed again
    // (`locked_until < now` is NULL) and would keep its dedupe key for ever.
    check(
      'jobs_running_lease_ck',
      sql`(${t.status} = 'running') = (${t.lockedUntil} is not null and ${t.lockedBy} is not null)`,
    ),
    index('jobs_status_run_at_idx').on(t.status, t.runAt),
    index('jobs_finished_at_idx').on(t.finishedAt),
  ],
);

/** Stored responses of routes that require an `Idempotency-Key`, per user and route. */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    id: pk(),
    userId: ownerId(),
    routeId: text('route_id').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    /** NULL while the first request is still being handled. */
    responseStatus: integer('response_status'),
    /** NULL for a response without a body (204) and while the first request is still being handled. */
    responseBody: jsonb('response_body').$type<unknown>(),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('idempotency_keys_user_id_route_id_key_uq').on(t.userId, t.routeId, t.key),
    index('idempotency_keys_expires_at_idx').on(t.expiresAt),
  ],
);

/** Tombstone of a deleted account. No PII: only a hash of the user reference. */
export const accountDeletions = pgTable(
  'account_deletions',
  {
    id: pk(),
    userRefHash: text('user_ref_hash').notNull(),
    requestedAt: timestamptz('requested_at').notNull(),
    completedAt: timestamptz('completed_at'),
    objectsPurged: integer('objects_purged').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('account_deletions_user_ref_hash_idx').on(t.userRefHash)],
);
