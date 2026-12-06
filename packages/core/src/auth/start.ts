import type { AuthProvider } from '@jaa/contracts';
import { randomToken } from '@jaa/platform';

import type { AppContext } from '../context';
import { devAuthAllowed, googleAuthAllowed } from './constants';
import { devNotOffered, renderDevChooser, requiredDevAccessCode } from './dev';
import { buildGoogleAuthorization, googleNotOffered } from './google';
import { createAuthTransaction, validateStartQuery } from './transactions';
import type { AuthStartInput, BindingCookie } from './transactions';

export type StartAuthResult =
  | { kind: 'redirect'; location: string; bindingCookie: BindingCookie }
  | { kind: 'html'; html: string; bindingCookie: BindingCookie };

/**
 * Begins a sign-in for the extension. Validates the request (exact allow-listed redirect, state, S256
 * challenge), stores the transaction and returns where the browser goes next plus the value of the
 * binding cookie the API must set (httpOnly, SameSite=Lax). Anything invalid throws: the API answers
 * with a plain error page and never redirects to an unvalidated address.
 */
export async function startAuth(
  ctx: AppContext,
  provider: AuthProvider,
  query: AuthStartInput,
): Promise<StartAuthResult> {
  switch (provider) {
    case 'google': {
      if (!googleAuthAllowed(ctx.config)) throw googleNotOffered();
      // Validate before anything else: a request with a foreign redirect never reaches the provider.
      const valid = validateStartQuery(ctx, query);
      const google = await buildGoogleAuthorization(ctx);
      const { state, bindingCookie } = await createAuthTransaction(ctx, 'google', valid, {
        nonce: google.nonce,
        codeVerifier: google.codeVerifier,
      });
      return { kind: 'redirect', location: google.authorizationUrl(state), bindingCookie };
    }
    case 'dev': {
      if (!devAuthAllowed(ctx.config)) throw devNotOffered();
      requiredDevAccessCode(ctx);
      const valid = validateStartQuery(ctx, query);
      // The dev leg has no identity provider; the column is NOT NULL, so it gets an unused random value.
      const { state, bindingCookie } = await createAuthTransaction(ctx, 'dev', valid, {
        nonce: randomToken(''),
        codeVerifier: null,
      });
      return { kind: 'html', html: await renderDevChooser(ctx, state), bindingCookie };
    }
  }
}
