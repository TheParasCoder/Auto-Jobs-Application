import { AUTH_BROWSER_ROUTES } from '@jaa/contracts';
import type { AppConfig } from '@jaa/platform';

/** The httpOnly, SameSite=Lax cookie that binds the browser to one sign-in transaction. */
export const AUTH_BINDING_COOKIE = 'jaa_auth_tx';
/** The cookie is only ever needed by the sign-in pages. */
export const AUTH_BINDING_COOKIE_PATH = '/v1/auth';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
/** Hosts the Google leg may call: discovery, token endpoint, JWKS. Nothing in a response can widen it. */
export const GOOGLE_OIDC_HOSTS = [
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.googleapis.com',
] as const;

/** Issuer of the seeded demo identities the dev sign-in offers. Never a real identity provider. */
export const DEV_AUTH_ISSUER = 'https://dev-auth.jaa.invalid';

/** Field names of the dev sign-in form (`AuthDevCallbackBodySchema`). `state` is passed to `completeDevLogin` as `tx`. */
export const DEV_LOGIN_FIELDS = {
  transaction: 'state',
  subject: 'subject',
  accessCode: 'accessCode',
} as const;

/** The one redirect URI registered with Google: built from configuration, never from request headers. */
export function googleRedirectUri(config: AppConfig): string {
  return `${config.server.publicApiOrigin}${AUTH_BROWSER_ROUTES.authGoogleCallback.path}`;
}

/** Dev sign-in exists only where configuration allows it, and never in production whatever it says. */
export function devAuthAllowed(config: AppConfig): boolean {
  return config.auth.devEnabled && config.env !== 'production';
}

export function googleAuthAllowed(config: AppConfig): boolean {
  return config.auth.google !== null;
}
