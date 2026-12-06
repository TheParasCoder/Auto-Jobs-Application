// The route helpers and the error contract (30-api sections 1 and 2): envelopes, response parsing,
// idempotency keys, uploads, downloads, and the operational endpoints.
import { AUTH_BROWSER_ROUTES, ERROR_HTTP_STATUS, MAX_JSON_BODY_BYTES } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import { createTestContext, signInAs } from '@jaa/core/testing';
import type { SignedIn, TestContext } from '@jaa/core/testing';
import { idempotencyKeys } from '@jaa/db';
import { sha256Hex } from '@jaa/platform';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { hashRequest } from '../src/http/idempotency';
import { buildApp } from '../src/index';
import { FILE_BYTES, testExtraRoutes, testRoutes } from './routes';
import type { Counters } from './routes';
import {
  bearer,
  BUILD_SHA,
  errorOf,
  EXTENSION_ORIGIN,
  multipartFile,
  SOME_UUID,
  withConfig,
} from './support';

let t: TestContext;
let alice: SignedIn;
let bob: SignedIn;
const apps: FastifyInstance[] = [];
const counters: Counters = { creates: 0 };

function makeApp(ctx: AppContext = t.ctx): FastifyInstance {
  const app = buildApp(ctx, { build: BUILD_SHA, extraRoutes: testExtraRoutes(counters) });
  apps.push(app);
  return app;
}

beforeAll(async () => {
  t = await createTestContext();
  alice = await signInAs(t.ctx, 'demo-candidate-1');
  bob = await signInAs(t.ctx, 'demo-candidate-2');
});

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

afterAll(async () => {
  await t.close();
});

describe('error envelope', () => {
  it('describes a validation failure by field path without echoing values', async () => {
    const app = makeApp();
    const badParams = await app.inject({
      method: 'POST',
      url: '/v1/test/echo/not-a-uuid?limit=5',
      payload: { label: 'ok' },
    });
    expect(badParams.statusCode).toBe(400);
    const error = errorOf(badParams);
    expect(error.code).toBe('validation_failed');
    expect(error.details).toMatchObject({ part: 'params' });
    expect(JSON.stringify(error.details)).toContain('params.itemId');
    expect(badParams.body).not.toContain('not-a-uuid');

    const badBody = await app.inject({
      method: 'POST',
      url: `/v1/test/echo/${SOME_UUID}`,
      payload: { label: 'my-secret-value-that-is-too-long-for-the-field' },
    });
    expect(badBody.statusCode).toBe(400);
    expect(errorOf(badBody).details).toMatchObject({ part: 'body' });
    expect(JSON.stringify(errorOf(badBody).details)).toContain('body.label');
    expect(badBody.body).not.toContain('my-secret-value');

    const unknownKey = await app.inject({
      method: 'POST',
      url: `/v1/test/echo/${SOME_UUID}`,
      payload: { label: 'ok', surprise: 1 },
    });
    expect(unknownKey.statusCode).toBe(400);
    expect(errorOf(unknownKey).code).toBe('validation_failed');

    const badQuery = await app.inject({
      method: 'POST',
      url: `/v1/test/echo/${SOME_UUID}?limit=5000`,
      payload: { label: 'ok' },
    });
    expect(errorOf(badQuery).details).toMatchObject({ part: 'query' });

    const noBody = await app.inject({ method: 'POST', url: `/v1/test/echo/${SOME_UUID}` });
    expect(noBody.statusCode).toBe(400);
    expect(errorOf(noBody).code).toBe('validation_failed');
  });

  it('parses params, coerces the query and applies defaults for a valid request', async () => {
    const app = makeApp();
    const defaults = await app.inject({
      method: 'POST',
      url: `/v1/test/echo/${SOME_UUID}`,
      payload: { label: 'ok' },
    });
    expect(defaults.statusCode).toBe(200);
    expect(defaults.json()).toEqual({ itemId: SOME_UUID, limit: 25, label: 'ok' });

    const coerced = await app.inject({
      method: 'POST',
      url: `/v1/test/echo/${SOME_UUID}?limit=7`,
      payload: { label: 'ok' },
    });
    expect(coerced.json()).toMatchObject({ limit: 7 });
  });

  it('maps an AppError to its status, code, message and details', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: testRoutes.appError.path });
    expect(response.statusCode).toBe(ERROR_HTTP_STATUS.cv_not_ready);
    expect(response.json()).toEqual({
      error: {
        code: 'cv_not_ready',
        message: 'The CV is still being processed.',
        details: { status: 'parsing' },
        requestId: response.headers['x-request-id'],
      },
    });
  });

  it('never leaks the message of an unknown error, to the client or to the log', async () => {
    const app = makeApp();
    t.logger.clear();
    const response = await app.inject({ method: 'GET', url: testRoutes.boom.path });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: {
        code: 'internal_error',
        message: 'Something went wrong.',
        requestId: response.headers['x-request-id'],
      },
    });
    const failure = t.logger.rawEntries.find((entry) => entry.message === 'request failed');
    expect(failure?.level).toBe('error');
    expect(failure?.fields).toMatchObject({ routeId: 'testBoom', code: 'internal_error' });
    // Not even attempted: the raw (pre-redaction) log has no trace of the message.
    expect(t.logger.rawText()).not.toContain('asha.verma');
    expect(t.logger.rawText()).not.toContain('relation');
  });

  it('answers unknown paths and methods with a 404 envelope and the standard headers', async () => {
    const app = makeApp();
    for (const request of [
      { method: 'GET', url: '/v1/nope' },
      { method: 'GET', url: '/' },
      { method: 'PATCH', url: '/v1/me' },
    ] as const) {
      const response = await app.inject(request);
      expect(response.statusCode).toBe(404);
      expect(errorOf(response).code).toBe('not_found');
      expect(errorOf(response).requestId).toBe(response.headers['x-request-id']);
      expect(response.headers['x-api-version']).toBe('1');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('maps malformed JSON, oversized bodies and other media types', async () => {
    const app = makeApp();
    const url = `/v1/test/echo/${SOME_UUID}`;

    const malformed = await app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json' },
      payload: '{"label": ',
    });
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed).code).toBe('validation_failed');

    const huge = await app.inject({
      method: 'POST',
      url,
      payload: { label: 'x'.repeat(MAX_JSON_BODY_BYTES + 10) },
    });
    expect(huge.statusCode).toBe(413);
    expect(errorOf(huge).code).toBe('payload_too_large');

    const xml = await app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/xml' },
      payload: '<label>ok</label>',
    });
    expect(xml.statusCode).toBe(415);
    expect(errorOf(xml).code).toBe('unsupported_media_type');

    // A form post is only understood by the sign-in form route.
    const form = await app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'label=ok',
    });
    expect(form.statusCode).toBe(415);
    expect(errorOf(form).code).toBe('unsupported_media_type');
  });

  it('answers a malformed URL with the envelope', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: '/v1/jobs/%E0%A4%A' });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response).code).toBe('validation_failed');
    expect(errorOf(response).requestId).toBeTruthy();
  });

  it('uses a server-side request id and ignores one sent by the client', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: '/v1/meta',
      headers: { 'x-request-id': 'client-chosen' },
    });
    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('sends 204 without a body', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'POST', url: testRoutes.noContent.path });
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  });
});

describe('response schema', () => {
  it('strips fields that are not in the contract', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: testRoutes.extra.path });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ kept: 'yes', nested: { kept: 1 } });
    expect(response.body).not.toContain('internal note');
    expect(response.body).not.toContain('passwordHash');
  });

  it('turns a response that breaks the contract into a logged 500', async () => {
    const app = makeApp();
    t.logger.clear();
    const response = await app.inject({ method: 'GET', url: testRoutes.wrongShape.path });
    expect(response.statusCode).toBe(500);
    expect(errorOf(response).code).toBe('internal_error');
    expect(response.body).not.toContain('three');
    expect(t.logger.text()).toContain('testWrongShape');
  });
});

describe('idempotency keys', () => {
  const create = (token: string, key: string | undefined, body: Record<string, unknown>) => ({
    method: 'POST' as const,
    url: testRoutes.create.path,
    headers: { ...bearer(token), ...(key === undefined ? {} : { 'idempotency-key': key }) },
    payload: body,
  });

  it('requires the header and rejects a malformed one before running the handler', async () => {
    const app = makeApp();
    const before = counters.creates;
    const missing = await app.inject(create(alice.accessToken, undefined, { n: 1 }));
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing).code).toBe('idempotency_key_required');
    const malformed = await app.inject(create(alice.accessToken, 'too short', { n: 1 }));
    expect(malformed.statusCode).toBe(400);
    expect(errorOf(malformed).code).toBe('validation_failed');
    expect(counters.creates).toBe(before);
  });

  it('replays the stored response for the same key and request', async () => {
    const app = makeApp();
    const key = 'replay-key-0000000001';
    const before = counters.creates;
    const first = await app.inject(create(alice.accessToken, key, { n: 7 }));
    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotency-replayed']).toBeUndefined();

    const again = await app.inject(create(alice.accessToken, key, { n: 7 }));
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(first.json());
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(counters.creates).toBe(before + 1);
  });

  it('refuses the same key for a different request', async () => {
    const app = makeApp();
    const key = 'reuse-key-00000000001';
    expect((await app.inject(create(alice.accessToken, key, { n: 1 }))).statusCode).toBe(201);
    const before = counters.creates;
    const reuse = await app.inject(create(alice.accessToken, key, { n: 2 }));
    expect(reuse.statusCode).toBe(422);
    expect(errorOf(reuse).code).toBe('idempotency_key_reuse');
    expect(counters.creates).toBe(before);
  });

  it('scopes keys per user', async () => {
    const app = makeApp();
    const key = 'shared-key-0000000001';
    const mine = await app.inject(create(alice.accessToken, key, { n: 1 }));
    const theirs = await app.inject(create(bob.accessToken, key, { n: 2 }));
    expect(mine.statusCode).toBe(201);
    expect(theirs.statusCode).toBe(201);
    expect(theirs.headers['idempotency-replayed']).toBeUndefined();
    expect(theirs.json<{ n: number }>().n).toBe(2);
  });

  it('validates the request before a key is recorded', async () => {
    const app = makeApp();
    const key = 'invalid-body-key-0001';
    const invalid = await app.inject(create(alice.accessToken, key, { n: 'one' }));
    expect(invalid.statusCode).toBe(400);
    // The key is still free for the corrected request.
    expect((await app.inject(create(alice.accessToken, key, { n: 1 }))).statusCode).toBe(201);
  });

  it('stores nothing for a failed request, so the key can be retried', async () => {
    const app = makeApp();
    const key = 'retry-key-00000000001';
    const failed = await app.inject(create(alice.accessToken, key, { n: 3, fail: true }));
    expect(failed.statusCode).toBe(409);
    const before = counters.creates;
    const failedAgain = await app.inject(create(alice.accessToken, key, { n: 3, fail: true }));
    expect(failedAgain.statusCode).toBe(409);
    expect(counters.creates).toBe(before + 1);
  });

  it('answers conflict while the first request is unfinished and takes over once it is stale', async () => {
    const app = makeApp();
    const key = 'in-flight-key-0000001';
    const body = { n: 9 };
    // The row a request leaves behind when the process dies mid-flight.
    await t.ctx.db.insert(idempotencyKeys).values({
      userId: alice.userId,
      routeId: testRoutes.create.id,
      key,
      requestHash: hashRequest({
        method: 'POST',
        routeId: testRoutes.create.id,
        params: undefined,
        query: undefined,
        body,
      }),
      expiresAt: new Date(t.clock.now().getTime() + 86_400_000),
      createdAt: t.clock.now(),
    });
    const before = counters.creates;
    const waiting = await app.inject(create(alice.accessToken, key, body));
    expect(waiting.statusCode).toBe(409);
    expect(errorOf(waiting).code).toBe('conflict');
    expect(counters.creates).toBe(before);

    t.clock.advance(3 * 60_000);
    const takenOver = await app.inject(create(alice.accessToken, key, body));
    expect(takenOver.statusCode).toBe(201);
    expect(counters.creates).toBe(before + 1);
  });

  it('lets a key be used again after its record has expired', async () => {
    const app = makeApp();
    const key = 'expiring-key-00000001';
    expect((await app.inject(create(alice.accessToken, key, { n: 1 }))).statusCode).toBe(201);
    t.clock.advance((t.ctx.config.retention.idempotencyKeysDays + 1) * 86_400_000);
    // A new session: the old access token has long expired.
    const later = await signInAs(t.ctx, 'demo-candidate-1');
    const reused = await app.inject(create(later.accessToken, key, { n: 2 }));
    expect(reused.statusCode).toBe(201);
    expect(reused.json<{ n: number }>().n).toBe(2);
    alice = later;
    bob = await signInAs(t.ctx, 'demo-candidate-2');
  });
});

describe('uploads and downloads', () => {
  const upload = (token: string, file: ReturnType<typeof multipartFile>) => ({
    method: 'POST' as const,
    url: testRoutes.upload.path,
    payload: file.payload,
    headers: { ...file.headers, ...bearer(token) },
  });

  it('hands the handler the bytes, their hash and the declared metadata', async () => {
    const app = makeApp();
    const response = await app.inject(
      upload(alice.accessToken, multipartFile('file', 'my cv.pdf', FILE_BYTES)),
    );
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({
      size: FILE_BYTES.length,
      sha256: sha256Hex(FILE_BYTES),
      filename: 'my cv.pdf',
      mime: 'application/pdf',
    });
  });

  it('accepts a file of exactly the limit and refuses one byte more', async () => {
    const limit = 2048;
    const app = makeApp(withConfig(t.ctx, { limits: { maxCvBytes: limit } }));
    const exact = await app.inject(
      upload(alice.accessToken, multipartFile('file', 'a.pdf', Buffer.alloc(limit, 1))),
    );
    expect(exact.statusCode).toBe(202);
    expect(exact.json<{ size: number }>().size).toBe(limit);

    const over = await app.inject(
      upload(alice.accessToken, multipartFile('file', 'a.pdf', Buffer.alloc(limit + 1, 1))),
    );
    expect(over.statusCode).toBe(413);
    expect(errorOf(over).code).toBe('file_too_large');
    expect(errorOf(over).details).toEqual({ maxBytes: limit });

    // Far over the limit: refused from the declared length alone.
    const huge = await app.inject(
      upload(alice.accessToken, multipartFile('file', 'a.pdf', Buffer.alloc(limit + 200_000, 1))),
    );
    expect(huge.statusCode).toBe(413);
    expect(errorOf(huge).code).toBe('file_too_large');
  });

  it('refuses a body that is not multipart, a missing file and a wrong field name', async () => {
    const app = makeApp();
    const json = await app.inject({
      method: 'POST',
      url: testRoutes.upload.path,
      headers: bearer(alice.accessToken),
      payload: { file: 'nope' },
    });
    expect(json.statusCode).toBe(415);
    expect(errorOf(json).code).toBe('unsupported_media_type');

    const wrongField = await app.inject(
      upload(alice.accessToken, multipartFile('document', 'a.pdf', FILE_BYTES)),
    );
    expect(wrongField.statusCode).toBe(400);
    expect(errorOf(wrongField).code).toBe('validation_failed');

    const boundary = 'only-a-field';
    const noFile = await app.inject({
      method: 'POST',
      url: testRoutes.upload.path,
      headers: {
        ...bearer(alice.accessToken),
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n--${boundary}--\r\n`,
    });
    expect(noFile.statusCode).toBe(400);
    expect(errorOf(noFile).code).toBe('validation_failed');
  });

  it('sends a download as an attachment that no browser will render or cache', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: testRoutes.download.path,
      headers: bearer(alice.accessToken),
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload.equals(FILE_BYTES)).toBe(true);
    expect(response.headers['content-type']).toBe('application/pdf');
    expect(response.headers['content-length']).toBe(String(FILE_BYTES.length));
    expect(String(response.headers['content-disposition'])).toMatch(/^attachment; filename="/);
    expect(String(response.headers['content-disposition'])).toContain("filename*=UTF-8''");
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['cache-control']).toBe('no-store');

    const signedOut = await app.inject({ method: 'GET', url: testRoutes.download.path });
    expect(signedOut.statusCode).toBe(401);
  });

  it('parses a JSON document download with the response schema and attaches it as a file', async () => {
    const app = makeApp();
    const response = await app.inject({
      method: 'GET',
      url: testRoutes.exportDocument.path,
      headers: bearer(alice.accessToken),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: alice.userId, items: [{ id: 1 }] });
    expect(response.headers['content-type']).toContain('application/json');
    expect(String(response.headers['content-disposition'])).toContain('attachment; filename="export.json"');
    expect(response.headers['content-length']).toBe(String(response.rawPayload.length));
  });
});

describe('dev sign-in routes', () => {
  const start = `${AUTH_BROWSER_ROUTES.authDevStart.path}?redirect_uri=x&state=y&code_challenge=z&code_challenge_method=S256`;
  const callback = {
    method: 'POST',
    url: AUTH_BROWSER_ROUTES.authDevCallback.path,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'state=a&subject=demo-candidate-1',
  } as const;
  const providerIds = async (app: FastifyInstance): Promise<string[]> => {
    const response = await app.inject({ method: 'GET', url: '/v1/auth/providers' });
    return response.json<{ providers: { id: string }[] }>().providers.map((provider) => provider.id);
  };

  it('exist when dev sign-in is enabled', async () => {
    const app = makeApp();
    expect((await app.inject({ method: 'GET', url: start })).statusCode).not.toBe(404);
    expect((await app.inject(callback)).statusCode).not.toBe(404);
    expect(await providerIds(app)).toContain('dev');
  });

  it('do not exist when dev sign-in is disabled', async () => {
    const app = makeApp(withConfig(t.ctx, { auth: { devEnabled: false } }));
    expect((await app.inject({ method: 'GET', url: start })).statusCode).toBe(404);
    const post = await app.inject(callback);
    // No route and no form parser: the request ends before any handler.
    expect([404, 415]).toContain(post.statusCode);
    expect(post.headers.location).toBeUndefined();
    expect(await providerIds(app)).not.toContain('dev');
  });

  it('do not exist in production, whatever the flag says', async () => {
    const production = withConfig(t.ctx, { env: 'production', auth: { devEnabled: true } });
    const app = makeApp(production);
    expect((await app.inject({ method: 'GET', url: start })).statusCode).toBe(404);
    const post = await app.inject({
      ...callback,
      headers: { ...callback.headers, origin: EXTENSION_ORIGIN },
    });
    expect([404, 415]).toContain(post.statusCode);
    expect(await providerIds(app)).not.toContain('dev');
  });
});

describe('operational endpoints', () => {
  it('reports liveness', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('reports readiness with the build it runs', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'ok',
      checks: { database: true, storage: true, migrations: true },
      build: BUILD_SHA,
      env: 'test',
    });
    // The deploy script looks for the full commit sha in the body.
    expect(response.body).toContain(BUILD_SHA);
  });

  it('answers 503 when a dependency is unreachable, without saying why', async () => {
    const storage = Object.create(t.ctx.storage) as AppContext['storage'];
    storage.head = async () => {
      throw new Error('connect ECONNREFUSED 10.0.0.5:7070');
    };
    const app = makeApp({ ...t.ctx, storage });
    const response = await app.inject({ method: 'GET', url: '/readyz' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      status: 'unavailable',
      checks: { database: true, storage: false, migrations: true },
    });
    expect(response.body).not.toContain('ECONNREFUSED');
    // Liveness does not depend on anything else.
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });

  it('reports the API version, build and environment', async () => {
    const app = makeApp();
    const response = await app.inject({ method: 'GET', url: '/v1/meta' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ apiVersion: 1, build: BUILD_SHA, env: 'test' });
    expect(response.headers['x-api-version']).toBe('1');
  });

  it('logs the route pattern and ids, never the URL', async () => {
    const app = makeApp();
    t.logger.clear();
    await app.inject({ method: 'GET', url: `/v1/applications/${SOME_UUID}?probe=sensitive-value` });
    const line = t.logger.rawEntries.find((entry) => entry.message === 'request completed');
    expect(line?.fields).toMatchObject({
      method: 'GET',
      route: '/v1/applications/:applicationId',
      status: 401,
    });
    expect(t.logger.rawText()).not.toContain('sensitive-value');
    expect(t.logger.rawText()).not.toContain(SOME_UUID);
  });
});
