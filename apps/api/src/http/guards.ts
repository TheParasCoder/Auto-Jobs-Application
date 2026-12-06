// The trust boundaries every request crosses before a handler runs (30-api section 3):
// response headers, Origin rules, rate limits and session authentication.
import { API_BASE_PATH, API_VERSION, API_VERSION_HEADER, REQUEST_ID_HEADER } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { authenticateAccessToken } from '@jaa/core';
import { AppError, rateLimited } from '@jaa/platform';
import type { RateLimitRule } from '@jaa/platform';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { API_CSP } from './html';
import type { RateLimiter } from './rate-limit';
import type { RouteSecurity } from './types';

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

// Shape check only, so junk never reaches the database lookup. The token itself is verified by the auth service.
const BEARER = /^Bearer ([A-Za-z0-9._~-]{16,512})$/;

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

export function isApiPath(url: string): boolean {
  return url === API_BASE_PATH || url.startsWith(`${API_BASE_PATH}/`) || url.startsWith(`${API_BASE_PATH}?`);
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== 'string') return null;
  return BEARER.exec(header)?.[1] ?? null;
}

/** Headers every response carries, errors and 404s included. */
export function applyResponseHeaders(ctx: AppContext, request: FastifyRequest, reply: FastifyReply): void {
  void reply.headers({
    [API_VERSION_HEADER]: String(API_VERSION),
    [REQUEST_ID_HEADER]: request.id,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': API_CSP,
    // Nothing this API returns may be stored by a browser or a proxy.
    'Cache-Control': 'no-store',
  });
  if (ctx.config.server.publicApiOrigin.startsWith('https://')) {
    void reply.header('Strict-Transport-Security', `max-age=${ONE_YEAR_SECONDS}`);
  }
}

export function installRequestGuards(app: FastifyInstance, ctx: AppContext, limiter: RateLimiter): void {
  const { config } = ctx;
  const allowedOrigins: ReadonlySet<string> = new Set(config.security.allowedOrigins);
  const rules = config.rateLimits;

  function enforce(scope: string, key: string, rule: RateLimitRule): void {
    const decision = limiter.consume(scope, key, rule);
    if (!decision.allowed) throw rateLimited(decision.retryAfterSeconds);
  }

  function checkOrigin(request: FastifyRequest, security: RouteSecurity | undefined): void {
    const origin = request.headers.origin;
    if (origin !== undefined) {
      // A browser says where the request comes from: anything but our extension builds is refused,
      // whatever the method. The one exception is our own sign-in form posting back to us.
      const ownForm = security?.sameOriginForm === true && origin === config.server.publicApiOrigin;
      if (!allowedOrigins.has(origin) && !ownForm) throw new AppError('origin_not_allowed');
      return;
    }
    if (
      config.security.requireOriginOnWrites &&
      !SAFE_METHODS.has(request.method) &&
      isApiPath(request.url)
    ) {
      throw new AppError('origin_not_allowed', 'This request must come from the extension.');
    }
  }

  async function authenticate(request: FastifyRequest, ipKey: string): Promise<void> {
    const token = bearerToken(request);
    if (token === null) {
      enforce('general', ipKey, rules.general);
      throw new AppError('unauthenticated');
    }
    // Failed attempts are counted per address; once that budget is spent, no more lookups are made.
    const budget = limiter.peek('general', ipKey, rules.general);
    if (!budget.allowed) throw rateLimited(budget.retryAfterSeconds);
    try {
      const session = await authenticateAccessToken(ctx, token);
      request.auth = { userId: session.userId, sessionId: session.sessionId };
    } catch (error) {
      limiter.consume('general', ipKey, rules.general);
      throw error;
    }
  }

  app.addHook('onRequest', async (request, reply) => {
    applyResponseHeaders(ctx, request, reply);
    const security = request.routeOptions.config.jaa;
    checkOrigin(request, security);

    const ipKey = `ip:${request.ip}`;
    if (security?.limit === 'auth') enforce('auth', ipKey, rules.auth);
    if (security?.auth !== 'session') {
      enforce('general', ipKey, rules.general);
      return;
    }

    await authenticate(request, ipKey);
    const auth = request.auth;
    if (auth === null) throw new AppError('unauthenticated');
    enforce('general', `session:${auth.sessionId}`, rules.general);
    if (security.limit === 'uploads') enforce('uploads', `user:${auth.userId}`, rules.uploads);
    if (security.limit === 'searchStarts') enforce('searchStarts', `user:${auth.userId}`, rules.searchStarts);
  });
}
