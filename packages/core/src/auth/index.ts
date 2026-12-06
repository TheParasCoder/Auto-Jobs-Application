// Sign-in brokered by the backend (30-api section 4) and the opaque-token sessions behind it.
export {
  AUTH_BINDING_COOKIE,
  AUTH_BINDING_COOKIE_PATH,
  DEV_AUTH_ISSUER,
  DEV_LOGIN_FIELDS,
  devAuthAllowed,
  GOOGLE_ISSUER,
  googleAuthAllowed,
  googleRedirectUri,
} from './constants';
export { completeDevLogin } from './dev';
export type { DevLoginForm } from './dev';
export { completeGoogleCallback } from './google';
export type { GoogleCallbackQuery } from './google';
export { getMe, getOnboarding, listAuthProviders } from './me';
export { redeemHandoff } from './redeem';
export type { RedeemMeta } from './redeem';
export {
  authenticateAccessToken,
  createSession,
  logout,
  refreshSession,
  revokeAllSessions,
  SESSION_REVOKE_REASONS,
} from './sessions';
export type { RequestMeta } from './sessions';
export { startAuth } from './start';
export type { StartAuthResult } from './start';
export type { AuthStartInput, BindingCookie } from './transactions';
