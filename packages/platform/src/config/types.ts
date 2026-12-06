import type { AppEnv } from '@jaa/contracts';

import type { LogLevel } from '../logger';
import type { StorageConfig } from '../storage/index';

export interface RateLimitRule {
  readonly max: number;
  readonly windowSeconds: number;
}

/** Validated, immutable configuration. Built once per process by `loadConfig`. */
export interface AppConfig {
  readonly env: AppEnv;
  readonly server: {
    readonly host: string;
    readonly port: number;
    /** Bare origin without a trailing slash, e.g. https://api.example.org */
    readonly publicApiOrigin: string;
  };
  readonly database: {
    readonly url: string;
    readonly driver: 'postgres' | 'pglite';
    readonly poolMax: number;
  };
  readonly storage: StorageConfig;
  readonly auth: {
    /** null = Google sign-in is not offered by this server. */
    readonly google: { readonly clientId: string; readonly clientSecret: string } | null;
    /** Development and test only: points OIDC discovery at the mock provider. */
    readonly oidcIssuerOverride: string | null;
    readonly devEnabled: boolean;
    /** Required by the dev sign-in form in staging. */
    readonly devAccessCode: string | null;
    /** Exact `https://<extension id>.chromiumapp.org/auth` values a sign-in may hand off to. */
    readonly allowedExtensionRedirects: readonly string[];
    readonly accessTokenTtlSeconds: number;
    /** Idle lifetime of a refresh token. */
    readonly refreshTokenTtlSeconds: number;
    /** Absolute lifetime of a session. */
    readonly sessionTtlSeconds: number;
    readonly transactionTtlSeconds: number;
    readonly handoffCodeTtlSeconds: number;
  };
  readonly security: {
    readonly allowedExtensionIds: readonly string[];
    /** Exact `chrome-extension://<id>` origins. */
    readonly allowedOrigins: readonly string[];
    /** staging/production: every non-GET /v1 request must carry an allowed Origin. */
    readonly requireOriginOnWrites: boolean;
  };
  readonly limits: {
    readonly maxCvBytes: number;
    readonly maxJsonBodyBytes: number;
    /** Upper bounds a candidate's auto-apply caps are clamped to. */
    readonly autoApplyMaxPerRun: number;
    readonly autoApplyMaxPerDay: number;
  };
  readonly features: {
    readonly submissionsEnabled: boolean;
    /** staging: submissions may only go to fixture providers. */
    readonly submissionsFixtureOnly: boolean;
    readonly writesKillSwitch: boolean;
    readonly operatorBoardsFile: string | null;
  };
  readonly retention: {
    readonly authTransactionsDays: number;
    readonly sessionsDays: number;
    readonly idempotencyKeysDays: number;
    readonly queueJobsDays: number;
    readonly searchRunsDays: number;
    readonly supersededDraftsDays: number;
    readonly expiredJobsDays: number;
    readonly auditEventsDays: number;
  };
  readonly rateLimits: {
    /** Per session or IP. */
    readonly general: RateLimitRule;
    /** Auth endpoints, per IP. */
    readonly auth: RateLimitRule;
    /** CV uploads, per user. */
    readonly uploads: RateLimitRule;
    /** Search starts, per user. */
    readonly searchStarts: RateLimitRule;
  };
  readonly fixtures: {
    readonly enabled: boolean;
    readonly baseUrl: string | null;
    /** `<baseUrl>/feeds`, or null. */
    readonly feedsBaseUrl: string | null;
    /** `<baseUrl>/sample-employer`, or null. */
    readonly sampleEmployerBaseUrl: string | null;
    readonly sampleEmployerApiKey: string | null;
    /**
     * Pass as `trustedInternalOrigins` to `safeFetch` / `assertSafeUrl` for every fixture request.
     * Holds the origin of `baseUrl` when that is a service name of the deployment's own private
     * network (`http://fixtures:8790` in the staging Compose stack); empty otherwise and always
     * empty in production.
     */
    readonly trustedInternalOrigins: readonly string[];
  };
  /** Tuning of the background worker process. */
  readonly worker: {
    /** Jobs run at the same time. */
    readonly concurrency: number;
    /** Pause between two looks at an empty queue, in milliseconds. */
    readonly pollMs: number;
  };
  readonly logging: {
    readonly level: LogLevel;
  };
}

export type DeepPartial<T> = T extends readonly (infer Item)[]
  ? readonly Item[]
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;
