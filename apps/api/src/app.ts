// The HTTP application. It holds no business rules: a route validates, authenticates, calls one
// @jaa/core service and shapes the response (30-api). Everything here is about the boundary.
import { randomUUID } from 'node:crypto';

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import { API_VERSION_HEADER, IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER } from '@jaa/contracts';
import { devAuthAllowed } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import Fastify, { LogController } from 'fastify';
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';

import { describeError, errorEnvelope, toErrorResponse } from './http/errors';
import type { ErrorResponse } from './http/errors';
import { applyResponseHeaders, installRequestGuards } from './http/guards';
import { ERROR_PAGE_CSP, renderErrorPage } from './http/html';
import { toFastifyLogger } from './http/logger';
import { createRateLimiter } from './http/rate-limit';
import type { RateLimiter } from './http/rate-limit';
import { HEALTH_PATH, READY_PATH } from './routes/health';
import { registerRoutes } from './routes/index';

export interface BuildAppOptions {
  /** Build identifier reported by /readyz and /v1/meta. Default: the GIT_SHA environment variable, else "dev". */
  build?: string;
  /** Extra routes, mounted behind the same guards as everything else (tests, the local lite stack). */
  extraRoutes?: (app: FastifyInstance, ctx: AppContext) => void;
  /** Replace the request counters (tests). */
  rateLimiter?: RateLimiter;
}

const CORS_MAX_AGE_SECONDS = 600;
/** Path parameters are UUIDs or short external ids: nothing legitimate is longer. */
const MAX_PARAM_LENGTH = 200;

const SIGN_IN_ERROR_HEADING = 'Sign-in could not be completed';

// Same mechanism fastify-plugin uses: the function runs on the instance it is registered on instead
// of an encapsulated child, but still in registration order, i.e. AFTER the plugins before it. The
// guards must be added after the CORS hook, or an error from a guard would reach the extension
// without its Access-Control-Allow-Origin header and look like a network failure.
function rootScoped(plugin: FastifyPluginAsync): FastifyPluginAsync {
  (plugin as unknown as Record<symbol, boolean>)[Symbol.for('skip-override')] = true;
  return plugin;
}

function sendError(ctx: AppContext, request: FastifyRequest, reply: FastifyReply, response: ErrorResponse) {
  // Also set here: a failure before the guards ran must not answer without them.
  applyResponseHeaders(ctx, request, reply);
  void reply.code(response.status).headers(response.headers);
  if (request.routeOptions.config.jaa?.responds === 'html') {
    return reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', ERROR_PAGE_CSP)
      .send(
        renderErrorPage({
          heading: SIGN_IN_ERROR_HEADING,
          message: response.message,
          code: response.code,
          requestId: request.id,
        }),
      );
  }
  return reply.type('application/json; charset=utf-8').send(errorEnvelope(response, request.id));
}

function sendFrameworkError(error: unknown, requestId: string, reply: FastifyReply): FastifyReply {
  const response = toErrorResponse(error);
  return reply
    .code(response.status)
    .headers({
      [REQUEST_ID_HEADER]: requestId,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    .send(errorEnvelope(response, requestId));
}

/**
 * Builds the Fastify application around an AppContext. Nothing listens yet: call `listen()` (main.ts)
 * or `inject()` (tests). Plugins load on `ready()`, which both of those do.
 */
export function buildApp(ctx: AppContext, options: BuildAppOptions = {}): FastifyInstance {
  const { config } = ctx;
  const build = options.build ?? process.env['GIT_SHA'] ?? 'dev';
  const log = ctx.logger.child({ component: 'http' });
  const limiter = options.rateLimiter ?? createRateLimiter(ctx.clock);

  const app: FastifyInstance = Fastify({
    loggerInstance: toFastifyLogger(log),
    // The framework's request lines include the full URL; sign-in URLs carry one-time codes.
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: config.limits.maxJsonBodyBytes,
    // Behind the reverse proxy (same host or the container network): take the client address from
    // X-Forwarded-For only when the peer is one of those.
    trustProxy: ['loopback', 'uniquelocal'],
    // Never trust a client-supplied request id.
    requestIdHeader: false,
    genReqId: () => randomUUID(),
    routerOptions: { ignoreTrailingSlash: true, maxParamLength: MAX_PARAM_LENGTH },
    // Failures before routing (a malformed URL): the generic signature hides the plain reply type.
    frameworkErrors: (error, request, reply) =>
      sendFrameworkError(error, request.id, reply as unknown as FastifyReply),
  });

  app.decorateRequest('auth', null);

  app.setErrorHandler((error, request, reply) => {
    const response = toErrorResponse(error);
    const fields = {
      requestId: request.id,
      routeId: request.routeOptions.config.jaa?.routeId ?? null,
      code: response.code,
      status: response.status,
    };
    if (response.unexpected) log.error('request failed', { ...fields, failure: describeError(error) });
    else log.debug('request rejected', fields);
    return sendError(ctx, request, reply, response);
  });

  void app.register(cors, {
    // Exact strings only (`chrome-extension://<id>` of each build): no patterns, no reflection.
    origin: [...config.security.allowedOrigins],
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type', IDEMPOTENCY_KEY_HEADER],
    exposedHeaders: [
      REQUEST_ID_HEADER,
      API_VERSION_HEADER,
      'Retry-After',
      'Idempotency-Replayed',
      'Content-Disposition',
    ],
    // Bearer tokens, not cookies.
    credentials: false,
    maxAge: CORS_MAX_AGE_SECONDS,
  });
  void app.register(cookie);
  void app.register(multipart, {
    limits: { fileSize: config.limits.maxCvBytes, files: 1, fields: 10, fieldSize: 4096, parts: 12 },
  });
  // Form posts exist only for the dev sign-in page; elsewhere a form body is an unsupported media type.
  if (devAuthAllowed(ctx.config)) void app.register(formbody, { bodyLimit: 16 * 1024 });

  void app.register(
    rootScoped(async (root) => {
      installRequestGuards(root, ctx, limiter);

      root.addHook('onResponse', async (request, reply) => {
        const route = request.routeOptions.url ?? 'unmatched';
        const fields = {
          requestId: request.id,
          method: request.method,
          // The route pattern, never the URL: paths hold ids and query strings hold codes.
          route,
          status: reply.statusCode,
          durationMs: Math.round(reply.elapsedTime),
          ...(request.auth === null ? {} : { userId: request.auth.userId, sessionId: request.auth.sessionId }),
        };
        if (route === HEALTH_PATH || route === READY_PATH) log.debug('request completed', fields);
        else log.info('request completed', fields);
      });

      root.setNotFoundHandler((request, reply) =>
        sendError(ctx, request, reply, toErrorResponse({ statusCode: 404 })),
      );

      const missing = registerRoutes(root, ctx, {
        build,
        ...(options.extraRoutes === undefined ? {} : { extra: options.extraRoutes }),
      });
      if (missing.length > 0) log.warn('routes without an implementation answer 503', { count: missing.length });
    }),
  );

  return app;
}
