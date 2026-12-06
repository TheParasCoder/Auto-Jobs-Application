// The one way a contract route is mounted: parse params/query/body with the route's schemas, hand the
// handler the session from the guard, and parse the handler's result with the response schema before
// anything is sent, so a field that is not in the contract can never leave the server.
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import { RESUME_UPLOAD_FIELD } from '@jaa/contracts';
import type { RouteDef } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { AppError, contentDisposition } from '@jaa/platform';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { z } from 'zod';

import { RequestValidationError, ResponseContractError } from './errors';
import type { RequestPart } from './errors';
import { hashRequest, readIdempotencyKey, withIdempotency } from './idempotency';
import type { RateLimitClass, RouteSecurity, SessionAuth } from './types';

type PartOf<R, P extends RequestPart> =
  R extends Record<P, infer S extends z.ZodType> ? z.output<S> : undefined;
type AuthOf<R> = R extends { readonly auth: 'session' } ? SessionAuth : null;

/** What a handler returns: anything the route's response schema accepts (`void` for 204 routes). */
export type RouteResult<R extends RouteDef> = z.input<R['response']>;

export interface RouteHandlerInput<R extends RouteDef> {
  params: PartOf<R, 'params'>;
  query: PartOf<R, 'query'>;
  body: PartOf<R, 'body'>;
  /** The verified session on `auth: 'session'` routes, null otherwise. Never read the user from anywhere else. */
  auth: AuthOf<R>;
  request: FastifyRequest;
  reply: FastifyReply;
}

export type RouteHandler<R extends RouteDef> = (
  input: RouteHandlerInput<R>,
) => RouteResult<R> | Promise<RouteResult<R>>;

export interface UploadedFile {
  /** As sent by the client. Display only: never a storage key, never logged. */
  filename: string;
  /** The part's declared Content-Type. Informational: the type is decided by sniffing the bytes. */
  declaredMime: string;
  bytes: Buffer;
  sha256: string;
  /** Always false here: an upload over the limit is refused with `file_too_large` before the handler runs. */
  truncated: boolean;
}

export interface UploadHandlerInput<R extends RouteDef> {
  params: PartOf<R, 'params'>;
  auth: AuthOf<R>;
  file: UploadedFile;
  request: FastifyRequest;
  reply: FastifyReply;
}

export type UploadHandler<R extends RouteDef> = (
  input: UploadHandlerInput<R>,
) => RouteResult<R> | Promise<RouteResult<R>>;

export interface DownloadResult {
  body: Readable | Uint8Array;
  contentType: string;
  /** Offered to the browser as the file name (sanitised into the Content-Disposition header). */
  filename: string;
  /** Byte length, when known. */
  size?: number;
}

/**
 * A download whose content is a JSON document described by the route's response schema (the account
 * export): it is parsed with that schema like any JSON response, then sent as an attached file.
 */
export interface JsonDownloadResult<R extends RouteDef> {
  json: RouteResult<R>;
  filename: string;
}

export type DownloadHandler<R extends RouteDef> = (
  input: RouteHandlerInput<R>,
) => DownloadResult | JsonDownloadResult<R> | Promise<DownloadResult | JsonDownloadResult<R>>;

// Extra rate limits by route id (30-api section 3). Everything also counts against the general limit.
const RATE_LIMIT_CLASS: Readonly<Record<string, RateLimitClass>> = {
  authRedeem: 'auth',
  authRefresh: 'auth',
  resumeUpload: 'uploads',
  searchStart: 'searchStarts',
};

/** Slack for the multipart framing around the file when checking Content-Length up front. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

export function routeSecurity(route: RouteDef): RouteSecurity {
  return {
    routeId: route.id,
    auth: route.auth,
    limit: RATE_LIMIT_CLASS[route.id] ?? null,
    responds: 'json',
    sameOriginForm: false,
  };
}

function parsePart(part: RequestPart, schema: z.ZodType | undefined, value: unknown): unknown {
  if (schema === undefined) return undefined;
  const result = schema.safeParse(value);
  if (!result.success) throw new RequestValidationError(part, result.error);
  return result.data;
}

function parseResponse(route: RouteDef, value: unknown): unknown {
  const result = route.response.safeParse(value);
  if (!result.success) {
    throw new AppError('internal_error', undefined, {
      cause: new ResponseContractError(route.id, result.error),
    });
  }
  return result.data;
}

function sessionOf(route: RouteDef, request: FastifyRequest): SessionAuth | null {
  if (route.auth !== 'session') return null;
  // The guard has already rejected the request; this only keeps a wiring mistake from running a handler.
  if (request.auth === null) throw new AppError('unauthenticated');
  return request.auth;
}

function isJsonRequest(request: FastifyRequest): boolean {
  const type = request.headers['content-type'];
  return typeof type === 'string' && /^application\/json\s*(;|$)/i.test(type);
}

function assertKind(route: RouteDef, kind: RouteDef['kind']): void {
  if (route.kind !== kind) {
    throw new Error(`Route ${route.id} is of kind "${route.kind}", not "${kind}"`);
  }
}

function sendBody(reply: FastifyReply, status: number, body: unknown): FastifyReply {
  void reply.code(status);
  return status === 204 || body === undefined ? reply.send() : reply.send(body);
}

/**
 * Mounts a JSON route of the contract table. The handler gets parsed input and returns the response
 * body. Routes with `idempotencyKey: 'required'` go through the idempotency store automatically.
 */
export function registerRoute<const R extends RouteDef>(
  app: FastifyInstance,
  ctx: AppContext,
  route: R,
  handler: RouteHandler<R>,
): void {
  assertKind(route, 'json');
  const idempotent = route.idempotencyKey === 'required';
  if (idempotent && route.auth !== 'session') {
    throw new Error(`Route ${route.id}: idempotency keys are stored per user and need a session route`);
  }

  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: routeSecurity(route) },
    handler: async (request, reply) => {
      const auth = sessionOf(route, request);
      // A cheap header check first: a retry storm without a key should not cost a body validation.
      const key = idempotent ? readIdempotencyKey(request) : null;
      if (route.body !== undefined && request.body !== undefined && !isJsonRequest(request)) {
        throw new AppError('unsupported_media_type', 'Send the request body as application/json.');
      }
      const params = parsePart('params', route.params, request.params);
      const query = parsePart('query', route.query, request.query);
      const body = parsePart('body', route.body, request.body);

      const execute = async (): Promise<{ status: number; body: unknown }> => {
        const input = { params, query, body, auth, request, reply } as RouteHandlerInput<R>;
        return { status: route.successStatus, body: parseResponse(route, await handler(input)) };
      };

      if (key === null || auth === null) {
        const result = await execute();
        return sendBody(reply, result.status, result.body);
      }
      const result = await withIdempotency(
        ctx,
        {
          userId: auth.userId,
          routeId: route.id,
          key,
          requestHash: hashRequest({ method: route.method, routeId: route.id, params, query, body }),
        },
        execute,
      );
      if (result.replayed) void reply.header('Idempotency-Replayed', 'true');
      return sendBody(reply, result.status, result.body);
    },
  });
}

async function readUpload(request: FastifyRequest, maxBytes: number): Promise<UploadedFile> {
  if (!request.isMultipart()) {
    throw new AppError('unsupported_media_type', 'Send the file as multipart/form-data.');
  }
  const tooLarge = (): AppError =>
    new AppError('file_too_large', 'The file is larger than the allowed size.', { details: { maxBytes } });

  // Refuse an obviously oversized request before reading any of it.
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes + MULTIPART_OVERHEAD_BYTES) throw tooLarge();

  // With request.file() the size limit does not throw: the stream ends after exactly `fileSize`
  // bytes and `truncated` is set. At most `maxBytes` are ever held in memory.
  const part = await request.file({
    limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 4096, parts: 12 },
    throwFileSizeLimit: false,
  });
  if (part === undefined) {
    throw new AppError('validation_failed', `Attach one file in the "${RESUME_UPLOAD_FIELD}" field.`);
  }
  if (part.fieldname !== RESUME_UPLOAD_FIELD) {
    part.file.resume();
    throw new AppError('validation_failed', `Attach one file in the "${RESUME_UPLOAD_FIELD}" field.`);
  }

  const hash = createHash('sha256');
  const chunks: Buffer[] = [];
  for await (const chunk of part.file as AsyncIterable<Buffer>) {
    hash.update(chunk);
    chunks.push(chunk);
  }
  if (part.file.truncated) throw tooLarge();
  return {
    filename: part.filename,
    declaredMime: part.mimetype,
    bytes: Buffer.concat(chunks),
    sha256: hash.digest('hex'),
    truncated: false,
  };
}

/**
 * Mounts the multipart route of the contract table (one file part). The file is read with a hard
 * byte limit (`config.limits.maxCvBytes`) and hashed while it is read.
 */
export function registerUpload<const R extends RouteDef>(
  app: FastifyInstance,
  ctx: AppContext,
  route: R,
  handler: UploadHandler<R>,
): void {
  assertKind(route, 'multipart');
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: routeSecurity(route) },
    handler: async (request, reply) => {
      const auth = sessionOf(route, request);
      const params = parsePart('params', route.params, request.params);
      const file = await readUpload(request, ctx.config.limits.maxCvBytes);
      const input = { params, auth, file, request, reply } as UploadHandlerInput<R>;
      return sendBody(reply, route.successStatus, parseResponse(route, await handler(input)));
    },
  });
}

/**
 * Mounts a download route of the contract table. The handler returns the bytes (or a stream) and how
 * to label them; the file is always sent as an attachment, never rendered by the browser.
 */
export function registerDownload<const R extends RouteDef>(
  app: FastifyInstance,
  _ctx: AppContext,
  route: R,
  handler: DownloadHandler<R>,
): void {
  assertKind(route, 'download');
  app.route({
    method: route.method,
    url: route.path,
    config: { jaa: routeSecurity(route) },
    handler: async (request, reply) => {
      const auth = sessionOf(route, request);
      const params = parsePart('params', route.params, request.params);
      const query = parsePart('query', route.query, request.query);
      const input = { params, query, body: undefined, auth, request, reply } as RouteHandlerInput<R>;
      const result = await handler(input);
      let file: DownloadResult;
      if ('json' in result) {
        const text = Buffer.from(JSON.stringify(parseResponse(route, result.json)), 'utf8');
        file = {
          body: text,
          contentType: 'application/json; charset=utf-8',
          filename: result.filename,
          size: text.length,
        };
      } else {
        file = result;
      }

      void reply
        .code(route.successStatus)
        .header('Content-Type', file.contentType)
        .header('Content-Disposition', contentDisposition(file.filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'no-store');
      if (file.size !== undefined) void reply.header('Content-Length', String(file.size));
      const body = file.body;
      return reply.send(
        body instanceof Uint8Array ? Buffer.from(body.buffer, body.byteOffset, body.byteLength) : body,
      );
    },
  });
}
