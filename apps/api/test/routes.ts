// Test-only routes that exercise the route helpers (parsing, sessions, idempotency, uploads,
// downloads, error mapping) without depending on any business service.
import type { RouteDef } from '@jaa/contracts';
import { AppError } from '@jaa/platform';
import { z } from 'zod';

import { registerDownload, registerRoute, registerUpload } from '../src/index';
import type { BuildAppOptions } from '../src/index';

const base = { kind: 'json', successStatus: 200, idempotencyKey: 'none' } as const;

export const testRoutes = {
  boom: {
    ...base,
    id: 'testBoom',
    method: 'GET',
    path: '/v1/test/boom',
    auth: 'none',
    response: z.object({}),
  },
  appError: {
    ...base,
    id: 'testAppError',
    method: 'GET',
    path: '/v1/test/app-error',
    auth: 'none',
    response: z.object({}),
  },
  extra: {
    ...base,
    id: 'testExtra',
    method: 'GET',
    path: '/v1/test/extra',
    auth: 'none',
    response: z.object({ kept: z.string(), nested: z.object({ kept: z.number() }) }),
  },
  wrongShape: {
    ...base,
    id: 'testWrongShape',
    method: 'GET',
    path: '/v1/test/wrong-shape',
    auth: 'none',
    response: z.object({ count: z.number() }),
  },
  echo: {
    ...base,
    id: 'testEcho',
    method: 'POST',
    path: '/v1/test/echo/:itemId',
    auth: 'none',
    params: z.object({ itemId: z.uuid() }),
    query: z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(25) }),
    body: z.strictObject({ label: z.string().min(1).max(20) }),
    response: z.object({ itemId: z.string(), limit: z.number(), label: z.string() }),
  },
  whoami: {
    ...base,
    id: 'testWhoami',
    method: 'GET',
    path: '/v1/test/whoami',
    auth: 'session',
    response: z.object({ userId: z.string(), sessionId: z.string() }),
  },
  noContent: {
    ...base,
    id: 'testNoContent',
    method: 'POST',
    path: '/v1/test/no-content',
    auth: 'none',
    successStatus: 204,
    response: z.void(),
  },
  create: {
    ...base,
    id: 'testCreate',
    method: 'POST',
    path: '/v1/test/create',
    auth: 'session',
    successStatus: 201,
    idempotencyKey: 'required',
    body: z.strictObject({ n: z.number().int(), fail: z.boolean().optional() }),
    response: z.object({ n: z.number(), calls: z.number() }),
  },
  upload: {
    ...base,
    id: 'testUpload',
    method: 'POST',
    path: '/v1/test/upload',
    auth: 'session',
    kind: 'multipart',
    successStatus: 202,
    response: z.object({ size: z.number(), sha256: z.string(), filename: z.string(), mime: z.string() }),
  },
  download: {
    ...base,
    id: 'testDownload',
    method: 'GET',
    path: '/v1/test/download',
    auth: 'session',
    kind: 'download',
    response: z.instanceof(Uint8Array),
  },
  exportDocument: {
    ...base,
    id: 'testExport',
    method: 'GET',
    path: '/v1/test/export',
    auth: 'session',
    kind: 'download',
    response: z.object({ userId: z.string(), items: z.array(z.object({ id: z.number() })) }),
  },
} as const satisfies Record<string, RouteDef>;

/** The message of the "unknown" failure: it must never reach a client or a log line. */
export const SECRET_TEXT = 'relation "users" row for asha.verma@example.com';
export const FILE_BYTES = Buffer.from('%PDF-1.7 synthetic test bytes');
export const DOWNLOAD_FILENAME = 'Asha "CV" résumé.pdf';

export interface Counters {
  /** How many times the idempotent test handler really ran. */
  creates: number;
}

export function testExtraRoutes(counters: Counters): NonNullable<BuildAppOptions['extraRoutes']> {
  return (app, ctx) => {
    registerRoute(app, ctx, testRoutes.boom, () => {
      throw new Error(SECRET_TEXT);
    });
    registerRoute(app, ctx, testRoutes.appError, () => {
      throw new AppError('cv_not_ready', 'The CV is still being processed.', {
        details: { status: 'parsing' },
      });
    });
    registerRoute(app, ctx, testRoutes.extra, () => ({
      kept: 'yes',
      leaked: 'internal note',
      nested: { kept: 1, passwordHash: 'never' },
    }));
    registerRoute(
      app,
      ctx,
      testRoutes.wrongShape,
      () => ({ count: 'three' }) as unknown as { count: number },
    );
    registerRoute(app, ctx, testRoutes.echo, ({ params, query, body }) => ({
      itemId: params.itemId,
      limit: query.limit,
      label: body.label,
    }));
    registerRoute(app, ctx, testRoutes.whoami, ({ auth }) => ({
      userId: auth.userId,
      sessionId: auth.sessionId,
    }));
    registerRoute(app, ctx, testRoutes.noContent, () => undefined);
    registerRoute(app, ctx, testRoutes.create, ({ body }) => {
      counters.creates += 1;
      if (body.fail === true) throw new AppError('conflict', 'Not this time.');
      return { n: body.n, calls: counters.creates };
    });
    registerUpload(app, ctx, testRoutes.upload, ({ file }) => ({
      size: file.bytes.length,
      sha256: file.sha256,
      filename: file.filename,
      mime: file.declaredMime,
    }));
    registerDownload(app, ctx, testRoutes.download, () => ({
      body: new Uint8Array(FILE_BYTES),
      contentType: 'application/pdf',
      filename: DOWNLOAD_FILENAME,
      size: FILE_BYTES.length,
    }));
    registerDownload(app, ctx, testRoutes.exportDocument, ({ auth }) => ({
      json: { userId: auth.userId, items: [{ id: 1, internal: 'dropped' }], alsoDropped: true },
      filename: 'export.json',
    }));
  };
}
