// Shared helpers of the API integration tests. One createTestContext() (one database) per test file;
// configuration variants reuse its database through `withConfig`.
import { buildPath, pathParamNames } from '@jaa/contracts';
import type { RouteDef } from '@jaa/contracts';
import type { AppContext } from '@jaa/core';
import type { AppConfig, DeepPartial } from '@jaa/platform';
import { TEST_EXTENSION_ID } from '@jaa/platform/testing';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';

export const EXTENSION_ORIGIN = `chrome-extension://${TEST_EXTENSION_ID}`;
export const EXTENSION_REDIRECT = `https://${TEST_EXTENSION_ID}.chromiumapp.org/auth`;
export const FOREIGN_ORIGIN = 'https://evil.example';
/** A valid (RFC 9562) UUID that names nothing. */
export const SOME_UUID = '3f2b0c1e-8a4d-4c6b-9e2f-1a2b3c4d5e6f';
export const BUILD_SHA = '0123456789abcdef0123456789abcdef01234567';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function merge(base: unknown, override: unknown): unknown {
  if (override === undefined) return base;
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) out[key] = merge(base[key], value);
  return out;
}

/** The same context (database, storage, clock) under a different configuration. */
export function withConfig(ctx: AppContext, overrides: DeepPartial<AppConfig>): AppContext {
  return { ...ctx, config: merge(ctx.config, overrides) as AppConfig };
}

/** The route's path with every parameter filled with a syntactically valid value. */
export function concretePath(route: Pick<RouteDef, 'path'>): string {
  const params = Object.fromEntries(pathParamNames(route.path).map((name) => [name, SOME_UUID]));
  return buildPath(route.path, params);
}

export function bearer(accessToken: string): Record<string, string> {
  return { authorization: `Bearer ${accessToken}` };
}

export interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown>; requestId: string };
}

export function errorOf(response: LightMyRequestResponse): ErrorBody['error'] {
  return response.json<ErrorBody>().error;
}

export async function call(app: FastifyInstance, options: InjectOptions): Promise<LightMyRequestResponse> {
  return app.inject(options);
}

/** A multipart/form-data body with one file part. */
export function multipartFile(
  field: string,
  filename: string,
  content: Uint8Array,
  type = 'application/pdf',
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = '----jaa-test-boundary-7d9f2c';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
      `Content-Type: ${type}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return {
    payload: Buffer.concat([head, content, tail]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}
