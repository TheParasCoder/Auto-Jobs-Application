import { AppError, FakeClock } from '@jaa/platform';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { describeError, RequestValidationError, toErrorResponse } from './errors';
import { ERROR_PAGE_CSP, escapeHtml, renderErrorPage } from './html';
import { createRateLimiter } from './rate-limit';

describe('rate limiter', () => {
  const rule = { max: 2, windowSeconds: 10 };

  it('allows up to the limit per key and scope, then refuses until the window ends', () => {
    const clock = new FakeClock();
    const limiter = createRateLimiter(clock);
    expect(limiter.consume('general', 'a', rule).allowed).toBe(true);
    expect(limiter.consume('general', 'a', rule).allowed).toBe(true);
    const refused = limiter.consume('general', 'a', rule);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(10);

    // Other keys and other scopes are counted separately.
    expect(limiter.consume('general', 'b', rule).allowed).toBe(true);
    expect(limiter.consume('auth', 'a', rule).allowed).toBe(true);

    clock.advance(4_500);
    expect(limiter.consume('general', 'a', rule).retryAfterSeconds).toBe(6);
    clock.advance(5_500);
    expect(limiter.consume('general', 'a', rule).allowed).toBe(true);
  });

  it('peeks without counting', () => {
    const limiter = createRateLimiter(new FakeClock());
    for (let i = 0; i < 5; i += 1) expect(limiter.peek('general', 'a', rule).allowed).toBe(true);
    limiter.consume('general', 'a', rule);
    limiter.consume('general', 'a', rule);
    expect(limiter.peek('general', 'a', rule).allowed).toBe(false);
  });

  it('keeps its memory bounded when keys keep changing', () => {
    const clock = new FakeClock();
    const limiter = createRateLimiter(clock, { maxEntries: 100 });
    for (let i = 0; i < 1_000; i += 1) limiter.consume('general', `address-${i}`, rule);
    expect(limiter.size()).toBeLessThanOrEqual(100);
    // The newest keys are the ones that are kept.
    limiter.consume('general', 'address-999', rule);
    expect(limiter.consume('general', 'address-999', rule).allowed).toBe(false);
  });
});

describe('error mapping', () => {
  it('keeps AppError codes and adds Retry-After for rate limits', () => {
    const limited = toErrorResponse(
      new AppError('rate_limited', undefined, { details: { retryAfterSeconds: 12.2 } }),
    );
    expect(limited).toMatchObject({ status: 429, code: 'rate_limited', headers: { 'Retry-After': '13' } });
    expect(toErrorResponse(new AppError('not_found')).unexpected).toBe(false);
    expect(toErrorResponse(new AppError('service_unavailable')).unexpected).toBe(true);
  });

  it('maps framework errors by code and status, with our own wording', () => {
    const tooLarge = toErrorResponse({ statusCode: 413, code: 'FST_ERR_CTP_BODY_TOO_LARGE', message: 'x' });
    expect(tooLarge).toMatchObject({ status: 413, code: 'payload_too_large' });
    const fileTooLarge = toErrorResponse({ statusCode: 413, code: 'FST_REQ_FILE_TOO_LARGE', message: 'x' });
    expect(fileTooLarge.code).toBe('file_too_large');
    const media = toErrorResponse({
      statusCode: 415,
      code: 'FST_ERR_CTP_INVALID_MEDIA_TYPE',
      message: 'Unsupported Media Type: text/<b>evil</b>',
    });
    expect(media.code).toBe('unsupported_media_type');
    expect(media.message).not.toContain('evil');
    expect(toErrorResponse({ statusCode: 418, message: 'teapot' }).code).toBe('validation_failed');
  });

  it('treats everything else as an internal error without its message', () => {
    for (const thrown of [new Error('secret'), 'a string', null, { statusCode: 500, message: 'secret' }]) {
      const response = toErrorResponse(thrown);
      expect(response).toMatchObject({ status: 500, code: 'internal_error', unexpected: true });
      expect(response.message).not.toContain('secret');
    }
  });

  it('lists validation issues by path', () => {
    const parsed = z
      .strictObject({ a: z.number(), b: z.object({ c: z.string() }) })
      .safeParse({ a: 'x', b: {} });
    if (parsed.success) throw new Error('expected a failure');
    const error = new RequestValidationError('body', parsed.error);
    expect(error.issues.map((issue) => issue.path).sort()).toEqual(['body.a', 'body.b.c']);
    expect(toErrorResponse(error)).toMatchObject({ status: 400, code: 'validation_failed' });
  });

  it('describes foreign errors for the log without their message', () => {
    const driver = Object.assign(new Error('Failed query: select ... params: asha.verma@example.com'), {
      code: '23505',
      constraint: 'users_issuer_subject_uq',
    });
    const described = describeError(new AppError('internal_error', undefined, { cause: driver }));
    const text = JSON.stringify(described);
    expect(text).not.toContain('asha.verma');
    expect(text).not.toContain('Failed query');
    expect(described['cause']).toMatchObject({
      type: 'Error',
      code: '23505',
      constraint: 'users_issuer_subject_uq',
    });
  });
});

describe('error page', () => {
  it('escapes every dynamic value', () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
    const page = renderErrorPage({
      heading: 'Sign-in <failed>',
      message: '<script>alert(1)</script>',
      code: '"><img src=x>',
      requestId: 'abc',
    });
    expect(page).not.toContain('<script>');
    expect(page).not.toContain('<img');
    expect(page).toContain('&lt;script&gt;');
  });

  it('allows nothing but its own style block', () => {
    expect(ERROR_PAGE_CSP).toContain("default-src 'none'");
    expect(ERROR_PAGE_CSP).toMatch(/style-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(ERROR_PAGE_CSP).not.toContain('unsafe-inline');
    expect(ERROR_PAGE_CSP).not.toContain('script');
  });
});
