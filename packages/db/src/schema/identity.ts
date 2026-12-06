import { AUTH_PROVIDERS, USER_STATUSES } from '@jaa/contracts/enums';
import type { AuditMeta } from '@jaa/contracts';
import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';

import { createdAt, oneOf, pk, timestamptz, updatedAt } from './columns';

/** Accounts are keyed by issuer + subject, never by email. */
export const users = pgTable(
  'users',
  {
    id: pk(),
    issuer: text('issuer').notNull(),
    subject: text('subject').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    displayName: text('display_name'),
    status: text('status', { enum: USER_STATUSES }).notNull().default('active'),
    lastLoginAt: timestamptz('last_login_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('users_issuer_subject_uq').on(t.issuer, t.subject),
    check('users_status_ck', oneOf(t.status, USER_STATUSES)),
  ],
);

/** The owner column of every user-owned table: deleting the user deletes the row. */
export const ownerId = () =>
  uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' });

/** One row per sign-in attempt; short-lived. Only hashes of the state and the handoff code are stored. */
export const authTransactions = pgTable(
  'auth_transactions',
  {
    id: pk(),
    provider: text('provider', { enum: AUTH_PROVIDERS }).notNull(),
    stateHash: text('state_hash').notNull(),
    nonce: text('nonce').notNull(),
    idpCodeVerifier: text('idp_code_verifier'),
    extRedirectUri: text('ext_redirect_uri').notNull(),
    extState: text('ext_state').notNull(),
    extCodeChallenge: text('ext_code_challenge').notNull(),
    browserBindingHash: text('browser_binding_hash'),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    handoffCodeHash: text('handoff_code_hash'),
    handoffExpiresAt: timestamptz('handoff_expires_at'),
    stateConsumedAt: timestamptz('state_consumed_at'),
    redeemedAt: timestamptz('redeemed_at'),
    errorCode: text('error_code'),
    expiresAt: timestamptz('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('auth_transactions_state_hash_uq').on(t.stateHash),
    unique('auth_transactions_handoff_code_hash_uq').on(t.handoffCodeHash),
    check('auth_transactions_provider_ck', oneOf(t.provider, AUTH_PROVIDERS)),
    index('auth_transactions_user_id_idx').on(t.userId),
    index('auth_transactions_expires_at_idx').on(t.expiresAt),
  ],
);

export const authSessions = pgTable(
  'auth_sessions',
  {
    id: pk(),
    userId: ownerId(),
    accessTokenHash: text('access_token_hash').notNull(),
    accessExpiresAt: timestamptz('access_expires_at').notNull(),
    /** Absolute lifetime of the session, however often it is refreshed. */
    expiresAt: timestamptz('expires_at').notNull(),
    lastUsedAt: timestamptz('last_used_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    revokeReason: text('revoke_reason'),
    clientOrigin: text('client_origin'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('auth_sessions_access_token_hash_uq').on(t.accessTokenHash),
    index('auth_sessions_user_id_idx').on(t.userId),
    index('auth_sessions_expires_at_idx').on(t.expiresAt),
  ],
);

/** A used token presented again revokes the whole session (`refresh_reuse`). */
export const authRefreshTokens = pgTable(
  'auth_refresh_tokens',
  {
    id: pk(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => authSessions.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    replacedBy: uuid('replaced_by'),
    createdAt: createdAt(),
  },
  (t) => [
    unique('auth_refresh_tokens_token_hash_uq').on(t.tokenHash),
    index('auth_refresh_tokens_session_id_idx').on(t.sessionId),
    index('auth_refresh_tokens_expires_at_idx').on(t.expiresAt),
  ],
);

/** Survives the account (user_id becomes NULL), so `meta` holds ids and codes only, never PII. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: pk(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    type: text('type').notNull(),
    at: timestamptz('at').notNull(),
    requestId: text('request_id'),
    meta: jsonb('meta')
      .$type<AuditMeta>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    createdAt: createdAt(),
  },
  (t) => [index('audit_events_user_id_at_idx').on(t.userId, t.at), index('audit_events_at_idx').on(t.at)],
);
