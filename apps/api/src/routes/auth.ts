// Sign-in (30-api section 4). Two kinds of endpoints live here:
// - pages a browser visits inside the extension's sign-in window (start, callbacks): they redirect or
//   render HTML, and every failure is a plain error page, never a redirect to an unvalidated address;
// - JSON routes of the contract table (providers, redeem, refresh, logout, revoke-all, me).
import { AUTH_BROWSER_ROUTES, routes } from '@jaa/contracts';
import type { AuthBrowserRoute } from '@jaa/contracts';
import {
  completeDevLogin,
  completeGoogleCallback,
  devAuthAllowed,
  getMe,
  listAuthProviders,
  logout,
  redeemHandoff,
  refreshSession,
  revokeAllSessions,
  startAuth,
} from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { AppError } from '@jaa/platform';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { clearBindingCookie, readBindingCookie, setBindingCookie } from '../http/cookies';
import { SIGN_IN_PAGE_CSP } from '../http/html';
import { registerRoute } from '../http/route';
import type { RouteSecurity } from '../http/types';

const HTML_TYPE = 'text/html; charset=utf-8';

function browserSecurity(route: AuthBrowserRoute): RouteSecurity {
  return {
    routeId: route.id,
    auth: 'none',
    limit: 'auth',
    // Errors on these routes are rendered as a page by the shared error handler.
    responds: 'html',
    sameOriginForm: route.method === 'POST',
  };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function optionalText(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function redirect(reply: FastifyReply, location: string): FastifyReply {
  // 303 after the form post, so the browser follows with a GET; 302 for the GET legs.
  return reply
    .code(reply.request.method === 'POST' ? 303 : 302)
    .header('Location', location)
    .send();
}

function registerStart(app: FastifyInstance, ctx: AppContext, route: AuthBrowserRoute): void {
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: browserSecurity(route) },
    handler: async (request: FastifyRequest, reply: FastifyReply) => {
      const query = record(request.query);
      // The auth service validates these (exact redirect allow-list, state, S256 challenge).
      const result = await startAuth(ctx, route.provider, {
        redirect_uri: text(query['redirect_uri']),
        state: text(query['state']),
        code_challenge: text(query['code_challenge']),
        code_challenge_method: text(query['code_challenge_method']),
      });
      setBindingCookie(reply, ctx.config, result.bindingCookie);
      if (result.kind === 'redirect') return redirect(reply, result.location);
      return (
        reply
          .code(200)
          .type(HTML_TYPE)
          .header('Content-Security-Policy', SIGN_IN_PAGE_CSP)
          // Not `no-referrer`: with that policy the browser would send `Origin: null` with the form
          // post, and the Origin rule could not recognise our own page.
          .header('Referrer-Policy', 'same-origin')
          .send(result.html)
      );
    },
  });
}

function registerGoogleCallback(app: FastifyInstance, ctx: AppContext): void {
  const route = AUTH_BROWSER_ROUTES.authGoogleCallback;
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: browserSecurity(route) },
    handler: async (request, reply) => {
      const query = record(request.query);
      const binding = readBindingCookie(request);
      // One attempt per cookie: it is cleared whatever the outcome.
      clearBindingCookie(reply, ctx.config);
      const state = optionalText(query['state']);
      const code = optionalText(query['code']);
      const error = optionalText(query['error']);
      const iss = optionalText(query['iss']);
      const result = await completeGoogleCallback(
        ctx,
        {
          ...(state === undefined ? {} : { state }),
          ...(code === undefined ? {} : { code }),
          ...(error === undefined ? {} : { error }),
          ...(iss === undefined ? {} : { iss }),
        },
        binding,
      );
      return redirect(reply, result.location);
    },
  });
}

function registerDevCallback(app: FastifyInstance, ctx: AppContext): void {
  const route = AUTH_BROWSER_ROUTES.authDevCallback;
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: browserSecurity(route) },
    handler: async (request, reply) => {
      const binding = readBindingCookie(request);
      clearBindingCookie(reply, ctx.config);
      const form = route.form.safeParse(request.body);
      if (!form.success) {
        throw new AppError('auth_state_invalid', 'This sign-in attempt is no longer valid. Start again.');
      }
      const result = await completeDevLogin(
        ctx,
        {
          tx: form.data.state,
          subject: form.data.subject,
          ...(form.data.accessCode === undefined ? {} : { accessCode: form.data.accessCode }),
        },
        binding,
      );
      return redirect(reply, result.location);
    },
  });
}

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  // Browser pages. Google's are always mounted: when Google sign-in is not configured the service
  // answers with an error page. The dev pages do not exist at all unless configuration allows them.
  registerStart(app, ctx, AUTH_BROWSER_ROUTES.authGoogleStart);
  registerGoogleCallback(app, ctx);
  if (devAuthAllowed(ctx.config)) {
    registerStart(app, ctx, AUTH_BROWSER_ROUTES.authDevStart);
    registerDevCallback(app, ctx);
  }

  registerRoute(app, ctx, routes.authProviders, () => listAuthProviders(ctx));
  registerRoute(app, ctx, routes.authRedeem, ({ body, request }) =>
    redeemHandoff(ctx, body, { origin: request.headers.origin ?? null, requestId: request.id }),
  );
  registerRoute(app, ctx, routes.authRefresh, ({ body, request }) =>
    refreshSession(ctx, body.refreshToken, { requestId: request.id }),
  );
  registerRoute(app, ctx, routes.authLogout, ({ auth, request }) =>
    logout(ctx, auth.sessionId, { requestId: request.id }),
  );
  registerRoute(app, ctx, routes.authRevokeAll, ({ auth, request }) =>
    revokeAllSessions(ctx, auth.userId, { requestId: request.id }),
  );
  registerRoute(app, ctx, routes.me, ({ auth }) => getMe(ctx, auth.userId));
}
