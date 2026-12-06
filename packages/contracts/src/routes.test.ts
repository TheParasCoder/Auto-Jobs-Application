import { readFileSync } from 'node:fs';

import { describe, expect, expectTypeOf, test } from 'vitest';
import { z } from 'zod';

import {
  APPLICATION_EVENT_TYPES,
  APPLICATION_STATUSES,
  BUCKET_STATUSES,
  COUNTER_BUCKETS,
  EVENT_TYPES,
  RUN_EVENT_TYPES,
  STATUS_BUCKET,
} from './enums';
import { ERROR_CODES, ERROR_HTTP_STATUS, httpStatusForError, isErrorCode } from './errors';
import { ROUTE_IDS, ROUTE_META, buildPath, isIdempotencyKey, pathParamNames } from './route-meta';
import type {
  RouteBody,
  RouteId,
  RouteParams,
  RouteQuery,
  RouteQueryParsed,
  RouteResponse,
} from './route-types';
import type { RouteDef } from './routes';
import { AUTH_BROWSER_ROUTES, ROUTE_LIST, routes } from './routes';
import type { Application, SearchStartBody } from './schemas';

const table: Record<string, RouteDef> = routes;

/** A body schema is strict when every object it can resolve to rejects unknown keys. */
function isStrict(schema: z.ZodType): boolean {
  if (schema instanceof z.ZodObject) return schema.def.catchall instanceof z.ZodNever;
  if (schema instanceof z.ZodUnion) {
    return (schema.options as z.ZodType[]).every((option) => isStrict(option));
  }
  return false;
}

describe('route table', () => {
  test('every route id in ROUTE_META has a RouteDef and vice versa', () => {
    expect(Object.keys(routes).sort()).toEqual(Object.keys(ROUTE_META).sort());
    expect(ROUTE_LIST).toHaveLength(ROUTE_IDS.length);
    for (const id of ROUTE_IDS) {
      expect(ROUTE_META[id].id).toBe(id);
      expect(table[id]).toMatchObject(ROUTE_META[id]);
      expect(table[id]?.response).toBeInstanceOf(z.ZodType);
    }
  });

  test('method + path is unique', () => {
    const seen = new Set(ROUTE_LIST.map((route) => `${route.method} ${route.path}`));
    expect(seen.size).toBe(ROUTE_LIST.length);
  });

  test('every path is versioned and well formed', () => {
    for (const route of ROUTE_LIST) {
      expect(route.path).toMatch(/^\/v1(\/(:?[A-Za-z][A-Za-z0-9-]*))+$/);
    }
  });

  test('path params match the params schema', () => {
    for (const route of ROUTE_LIST) {
      const names = pathParamNames(route.path).sort();
      if (names.length === 0) {
        expect(route.params, route.id).toBeUndefined();
        continue;
      }
      expect(route.params, route.id).toBeInstanceOf(z.ZodObject);
      const shape = (route.params as z.ZodObject).shape;
      expect(Object.keys(shape).sort(), route.id).toEqual(names);
    }
  });

  test('request bodies are strict objects and only non-GET routes have one', () => {
    for (const route of ROUTE_LIST) {
      if (route.body === undefined) continue;
      expect(route.method, route.id).not.toBe('GET');
      expect(route.kind, route.id).toBe('json');
      expect(isStrict(route.body), route.id).toBe(true);
    }
  });

  test('204 routes answer with nothing and nothing else does', () => {
    for (const route of ROUTE_LIST) {
      const isVoid = route.response instanceof z.ZodVoid;
      expect(isVoid, route.id).toBe(route.successStatus === 204);
    }
  });

  test('the retryable writes require an idempotency key', () => {
    const required = ROUTE_LIST.filter((route) => route.idempotencyKey === 'required').map((r) => r.id);
    expect(required.sort()).toEqual(
      [
        'applicationCreate',
        'applicationManualReport',
        'autoRunStart',
        'jobImportManual',
        'searchStart',
      ].sort(),
    );
    for (const route of ROUTE_LIST) {
      if (route.idempotencyKey === 'required') expect(route.method, route.id).not.toBe('GET');
    }
  });

  test('only sign-in, token and meta routes are open', () => {
    const open = ROUTE_LIST.filter((route) => route.auth === 'none').map((route) => route.id);
    expect(open.sort()).toEqual(['authProviders', 'authRedeem', 'authRefresh', 'meta']);
  });

  test('browser sign-in routes are described separately and never in ROUTE_META', () => {
    const jsonPaths = new Set(ROUTE_LIST.map((route) => route.path));
    for (const [id, route] of Object.entries(AUTH_BROWSER_ROUTES)) {
      expect(route.id).toBe(id);
      expect(jsonPaths.has(route.path)).toBe(false);
      expect(route.devOnly).toBe(route.provider === 'dev');
    }
    const metaText = readFileSync(new URL('./route-meta.ts', import.meta.url), 'utf8');
    expect(metaText).not.toContain('/auth/dev');
  });

  test('the start query accepts a PKCE request and rejects a weak or extended one', () => {
    const query = AUTH_BROWSER_ROUTES.authGoogleStart.query;
    const valid = {
      redirect_uri: 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/auth',
      state: 'A'.repeat(32),
      code_challenge: 'b'.repeat(43),
      code_challenge_method: 'S256',
    };
    expect(query.safeParse(valid).success).toBe(true);
    expect(query.safeParse({ ...valid, code_challenge_method: 'plain' }).success).toBe(false);
    expect(query.safeParse({ ...valid, code_challenge: 'short' }).success).toBe(false);
    expect(query.safeParse({ ...valid, state: 'short' }).success).toBe(false);
    expect(query.safeParse({ ...valid, extra: '1' }).success).toBe(false);
  });
});

describe('buildPath', () => {
  test('fills and encodes parameters', () => {
    expect(buildPath(ROUTE_META.resumeGet.path, { resumeId: 'abc' })).toBe('/v1/resumes/abc');
    expect(buildPath(ROUTE_META.applicationAnswer.path, { applicationId: 'a1', questionId: 'q/1?x=2' })).toBe(
      '/v1/applications/a1/draft/answers/q%2F1%3Fx%3D2',
    );
    expect(buildPath(ROUTE_META.me.path)).toBe('/v1/me');
  });

  test('throws on a missing or empty parameter', () => {
    expect(() => buildPath(ROUTE_META.resumeGet.path, {})).toThrow(/resumeId/);
    expect(() => buildPath(ROUTE_META.resumeGet.path, { resumeId: '' })).toThrow(/resumeId/);
  });

  test('idempotency keys are 16 to 128 url-safe characters', () => {
    expect(isIdempotencyKey('a'.repeat(16))).toBe(true);
    expect(isIdempotencyKey('a'.repeat(15))).toBe(false);
    expect(isIdempotencyKey('a'.repeat(129))).toBe(false);
    expect(isIdempotencyKey('has space 0123456789')).toBe(false);
  });
});

describe('error codes', () => {
  test('every error code has an HTTP status', () => {
    expect(ERROR_CODES.length).toBeGreaterThan(40);
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
    for (const code of ERROR_CODES) {
      const status = httpStatusForError(code);
      expect(status, code).toBeGreaterThanOrEqual(400);
      expect(status, code).toBeLessThan(600);
    }
  });

  test('statuses follow the API spec', () => {
    expect(ERROR_HTTP_STATUS.validation_failed).toBe(400);
    expect(ERROR_HTTP_STATUS.refresh_reuse_detected).toBe(401);
    expect(ERROR_HTTP_STATUS.not_found).toBe(404);
    expect(ERROR_HTTP_STATUS.invalid_transition).toBe(409);
    expect(ERROR_HTTP_STATUS.grant_revoked).toBe(403);
    expect(ERROR_HTTP_STATUS.kill_switch_engaged).toBe(503);
    expect(ERROR_HTTP_STATUS.file_too_large).toBe(413);
    expect(ERROR_HTTP_STATUS.file_unrecognized).toBe(415);
    expect(ERROR_HTTP_STATUS.idempotency_key_reuse).toBe(422);
    expect(ERROR_HTTP_STATUS.rate_limited).toBe(429);
    expect(ERROR_HTTP_STATUS.auth_provider_error).toBe(502);
    expect(ERROR_HTTP_STATUS.internal_error).toBe(500);
  });

  test('isErrorCode narrows only known codes', () => {
    expect(isErrorCode('not_found')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode(404)).toBe(false);
  });
});

describe('enums', () => {
  test('every application status maps to at most one counter bucket, consistently', () => {
    for (const status of APPLICATION_STATUSES) {
      const bucket = STATUS_BUCKET[status];
      const holders = COUNTER_BUCKETS.filter((b) => BUCKET_STATUSES[b].includes(status));
      expect(holders, status).toEqual(bucket === null ? [] : [bucket]);
    }
    expect(STATUS_BUCKET.unknown_outcome).toBe('needs_review');
    expect(STATUS_BUCKET.failed_retryable).toBe('in_progress');
    expect(STATUS_BUCKET.submitted_manual).toBe('manually_reported');
    expect(STATUS_BUCKET.failed_final).toBeNull();
  });

  test('EVENT_TYPES is exactly the application and run event names', () => {
    expect([...EVENT_TYPES]).toEqual([...APPLICATION_EVENT_TYPES, ...RUN_EVENT_TYPES]);
    expect(new Set(EVENT_TYPES).size).toBe(EVENT_TYPES.length);
  });
});

describe('Zod-free modules', () => {
  // The extension bundles these at runtime; a single Zod or schema import would pull Zod in.
  test.each(['enums.ts', 'errors.ts', 'route-meta.ts', 'limits.ts'])(
    '%s imports neither zod nor schemas',
    (file) => {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
      const specifiers = Array.from(
        text.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g),
        (m) => m[1] ?? '',
      );
      for (const specifier of specifiers) {
        expect(specifier, file).not.toMatch(/^zod(\/|$)/);
        expect(specifier, file).not.toMatch(/schemas|routes$|route-types$/);
        expect(specifier.startsWith('./'), `${file} imports ${specifier}`).toBe(true);
      }
      const valueImports = text.split('\n').filter((line) => /^import\s+(?!type\b)/.test(line));
      expect(valueImports, file).toEqual([]);
    },
  );

  test('enums.ts imports nothing at all', () => {
    const text = readFileSync(new URL('./enums.ts', import.meta.url), 'utf8');
    expect(text).not.toMatch(/^\s*import\s/m);
    expect(text).not.toMatch(/\brequire\(/);
  });
});

describe('route types', () => {
  test('are derived from the table', () => {
    expectTypeOf<RouteParams<'resumeGet'>>().toEqualTypeOf<{ resumeId: string }>();
    expectTypeOf<RouteParams<'me'>>().toEqualTypeOf<undefined>();
    expectTypeOf<RouteBody<'searchStart'>>().toEqualTypeOf<SearchStartBody>();
    expectTypeOf<RouteBody<'resumeSelect'>>().toEqualTypeOf<undefined>();
    expectTypeOf<RouteResponse<'applicationSkip'>>().toEqualTypeOf<Application>();
    expectTypeOf<RouteResponse<'resumeDelete'>>().toEqualTypeOf<void>();
    expectTypeOf<RouteQueryParsed<'applicationEvents'>>().toEqualTypeOf<{ after: number; limit: number }>();
    expectTypeOf<NonNullable<RouteQuery<'applicationEvents'>>['limit']>().toEqualTypeOf<
      number | string | undefined
    >();
    expectTypeOf<'searchStart'>().toExtend<RouteId>();
  });
});
