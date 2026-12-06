// The cookie that binds a browser to its sign-in transaction (30-api section 4). It is the only
// cookie this API sets; sessions are bearer tokens.
import type { CookieSerializeOptions } from '@fastify/cookie';
import { AUTH_BINDING_COOKIE, AUTH_BINDING_COOKIE_PATH } from '@jaa/core';
import type { AppConfig } from '@jaa/platform';
import type { FastifyReply, FastifyRequest } from 'fastify';

const BINDING_VALUE = /^[A-Za-z0-9._~-]{16,512}$/;

function baseOptions(config: AppConfig): CookieSerializeOptions {
  return {
    // Sent only to the sign-in endpoints.
    path: AUTH_BINDING_COOKIE_PATH,
    httpOnly: true,
    // Lax: the provider's redirect back to us is a top-level GET navigation, which still carries it.
    sameSite: 'lax',
    // Plain http exists only for local development.
    secure: config.server.publicApiOrigin.startsWith('https://'),
  };
}

export function setBindingCookie(
  reply: FastifyReply,
  config: AppConfig,
  cookie: { value: string; maxAgeSeconds: number },
): void {
  void reply.setCookie(AUTH_BINDING_COOKIE, cookie.value, {
    ...baseOptions(config),
    maxAge: Math.max(1, Math.floor(cookie.maxAgeSeconds)),
  });
}

export function clearBindingCookie(reply: FastifyReply, config: AppConfig): void {
  void reply.clearCookie(AUTH_BINDING_COOKIE, baseOptions(config));
}

/** The binding value the browser presented, or null when it is absent or not shaped like one. */
export function readBindingCookie(request: FastifyRequest): string | null {
  const value = request.cookies[AUTH_BINDING_COOKIE];
  return typeof value === 'string' && BINDING_VALUE.test(value) ? value : null;
}
