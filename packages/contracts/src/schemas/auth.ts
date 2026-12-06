import { z } from 'zod';

import {
  AUTH_STATE_MAX_LENGTH,
  AUTH_STATE_MIN_LENGTH,
  DEV_ACCESS_CODE_MIN_LENGTH,
  MAX_COMPANY_NAME,
  MAX_EMAIL_LENGTH,
  MAX_ID_LENGTH,
  MAX_LINE_TEXT,
  MAX_SHORT_TEXT,
  MAX_TOKEN_LENGTH,
  MAX_URL_LENGTH,
  PKCE_CHALLENGE_LENGTH,
  PKCE_VERIFIER_MAX_LENGTH,
  PKCE_VERIFIER_MIN_LENGTH,
} from '../limits';
import { IsoDateTimeSchema, UuidSchema } from './common';
import { AppEnvSchema, AuthProviderSchema } from './enum-schemas';

const URL_SAFE = /^[A-Za-z0-9_-]+$/;

/** Opaque bearer token (`jaa_at_...` / `jaa_rt_...`). Never in URLs, HTML or logs. */
export const TokenSchema = z.string().min(16).max(MAX_TOKEN_LENGTH).regex(URL_SAFE);

export const UserSchema = z.object({
  id: UuidSchema,
  email: z.string().max(MAX_EMAIL_LENGTH),
  displayName: z.string().max(MAX_COMPANY_NAME).nullable(),
});
export type User = z.infer<typeof UserSchema>;

export const TokenPairSchema = z.object({
  accessToken: TokenSchema,
  accessExpiresAt: IsoDateTimeSchema,
  refreshToken: TokenSchema,
  refreshExpiresAt: IsoDateTimeSchema,
});
export type TokenPair = z.infer<typeof TokenPairSchema>;

/** `authRedeem` response. */
export const SessionTokensSchema = TokenPairSchema.extend({ user: UserSchema });
export type SessionTokens = z.infer<typeof SessionTokensSchema>;

export const AuthRedeemBodySchema = z.strictObject({
  /** The one-time handoff code from the extension redirect. */
  code: z.string().min(16).max(MAX_TOKEN_LENGTH).regex(URL_SAFE),
  codeVerifier: z
    .string()
    .min(PKCE_VERIFIER_MIN_LENGTH)
    .max(PKCE_VERIFIER_MAX_LENGTH)
    .regex(/^[A-Za-z0-9._~-]+$/),
});
export type AuthRedeemBody = z.infer<typeof AuthRedeemBodySchema>;

export const AuthRefreshBodySchema = z.strictObject({ refreshToken: TokenSchema });
export type AuthRefreshBody = z.infer<typeof AuthRefreshBodySchema>;

/** A sign-in option this server really offers. The panel shows nothing else. */
export const AuthProviderInfoSchema = z.object({
  id: AuthProviderSchema,
  displayName: z.string().max(MAX_SHORT_TEXT),
  /** Path of the start page (`/v1/auth/<id>/start`), so no client has to hard-code it. */
  startPath: z
    .string()
    .max(MAX_LINE_TEXT)
    .regex(/^\/v1\/auth\/[a-z]+\/start$/),
});
export type AuthProviderInfo = z.infer<typeof AuthProviderInfoSchema>;

export const AuthProvidersSchema = z.object({
  providers: z.array(AuthProviderInfoSchema).max(AuthProviderSchema.options.length),
});
export type AuthProviders = z.infer<typeof AuthProvidersSchema>;

// --- Browser-facing sign-in pages (redirects / HTML, not JSON routes) ----------------------

/** Query of `GET /v1/auth/<provider>/start`. Snake case: these are OAuth-style parameters. */
export const AuthStartQuerySchema = z.strictObject({
  /** Must equal one of the configured extension redirects exactly (checked by the service). */
  redirect_uri: z.string().min(1).max(MAX_URL_LENGTH),
  state: z.string().min(AUTH_STATE_MIN_LENGTH).max(AUTH_STATE_MAX_LENGTH).regex(URL_SAFE),
  code_challenge: z.string().length(PKCE_CHALLENGE_LENGTH).regex(URL_SAFE),
  code_challenge_method: z.literal('S256'),
});
export type AuthStartQuery = z.infer<typeof AuthStartQuerySchema>;

/** Query of `GET /v1/auth/google/callback`. The provider may add parameters: unknown keys are dropped. */
export const AuthGoogleCallbackQuerySchema = z.object({
  state: z.string().min(1).max(512),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().max(MAX_ID_LENGTH).optional(),
});
export type AuthGoogleCallbackQuery = z.infer<typeof AuthGoogleCallbackQuerySchema>;

/** Form body of `POST /v1/auth/dev/callback` (never registered in production). */
export const AuthDevCallbackBodySchema = z.strictObject({
  /** The transaction state issued by the dev start page. */
  state: z.string().min(1).max(512),
  /** Subject of the seeded demo account the tester clicked. */
  subject: z.string().min(1).max(MAX_ID_LENGTH),
  /** Required in staging. */
  accessCode: z.string().min(DEV_ACCESS_CODE_MIN_LENGTH).max(MAX_TOKEN_LENGTH).optional(),
});
export type AuthDevCallbackBody = z.infer<typeof AuthDevCallbackBodySchema>;

/** Parameters of the redirect back to the extension. It carries nothing else: no tokens, no email. */
export const AuthExtensionRedirectSchema = z.union([
  z.object({ code: z.string().min(16).max(MAX_TOKEN_LENGTH), state: z.string().max(AUTH_STATE_MAX_LENGTH) }),
  z.object({ error: z.string().max(MAX_ID_LENGTH), state: z.string().max(AUTH_STATE_MAX_LENGTH) }),
]);
export type AuthExtensionRedirect = z.infer<typeof AuthExtensionRedirectSchema>;

// --- Me and meta ---------------------------------------------------------------------------

export const OnboardingSchema = z.object({
  hasParsedCv: z.boolean(),
  activeCvId: UuidSchema.nullable(),
  hasApprovedProfile: z.boolean(),
  questionnaireComplete: z.boolean(),
  /** All of the above: required before search, drafts and runs. */
  complete: z.boolean(),
});
export type Onboarding = z.infer<typeof OnboardingSchema>;

export const FeaturesSchema = z.object({ submissionsEnabled: z.boolean(), devAuth: z.boolean() });
export type Features = z.infer<typeof FeaturesSchema>;

export const MeSchema = z.object({
  user: UserSchema,
  onboarding: OnboardingSchema,
  env: AppEnvSchema,
  features: FeaturesSchema,
});
export type Me = z.infer<typeof MeSchema>;

export const MetaSchema = z.object({
  apiVersion: z.number().int().min(1),
  build: z.string().max(MAX_SHORT_TEXT),
  env: AppEnvSchema,
});
export type Meta = z.infer<typeof MetaSchema>;

/** `candidate_profiles.onboarding` jsonb: lightweight flags only. */
export const OnboardingFlagsSchema = z.record(
  z.string().max(64),
  z.union([z.boolean(), z.string().max(64), z.null()]),
);
export type OnboardingFlags = z.infer<typeof OnboardingFlagsSchema>;

/** `audit_events.meta` jsonb: ids and codes only, never PII. */
export const AuditMetaSchema = z.record(
  z.string().max(64),
  z.union([z.string().max(MAX_LINE_TEXT), z.number(), z.boolean(), z.null()]),
);
export type AuditMeta = z.infer<typeof AuditMetaSchema>;

export const HealthSchema = z.object({ status: z.literal('ok') });
export type Health = z.infer<typeof HealthSchema>;

export const ReadinessSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
  checks: z.object({
    database: z.boolean(),
    storage: z.boolean(),
    /** False while migrations are pending. */
    migrations: z.boolean(),
  }),
});
export type Readiness = z.infer<typeof ReadinessSchema>;
