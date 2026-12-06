import { describe, expect, it } from 'vitest';

import { AppError, isAppError, notFound, rateLimited, toAppError, validationFailed } from './errors';
import {
  createLogger,
  createPinoLogger,
  createTestLogger,
  isSensitiveLogKey,
  REDACTED,
  sanitizeLogFields,
  scrubLogString,
} from './logger';

const TOKEN = 'jaa_at_3q2-7wEDAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRo';
const EMAIL = 'asha.verma@example.com';
const SALARY = 15750;

function collector() {
  const lines: string[] = [];
  return { lines, destination: { write: (line: string) => void lines.push(line) } };
}

describe('logger redaction', () => {
  it('never writes a token, an email or a salary, at any depth', () => {
    const { lines, destination } = collector();
    const logger = createLogger({ level: 'debug' }, { destination, base: { service: 'api' } });
    logger.info('signed in', {
      userId: 'u-1',
      accessToken: TOKEN,
      email: EMAIL,
      salary: SALARY,
      nested: { deeper: { deepest: { much: { refresh_token: TOKEN, contactEmail: EMAIL } } } },
      list: [{ expectedSalary: SALARY, phone: '+971 50 123 4567' }],
      headers: { authorization: `Bearer ${TOKEN}`, cookie: 'sid=abc' },
      answers: [{ key: 'notice_period', value: 30 }],
      filename: 'Asha Verma CV.pdf',
      name: 'Asha Verma',
      body: '{"raw":"request"}',
      note: `mail ${EMAIL} with Bearer ${TOKEN}`,
      url: `https://api.example.org/v1/auth/google/callback?code=abc&state=${TOKEN}`,
    });
    const output = lines.join('\n');
    expect(lines).toHaveLength(1);
    for (const secret of [
      TOKEN,
      EMAIL,
      String(SALARY),
      '123 4567',
      'Asha',
      'sid=abc',
      'notice_period',
      'raw',
    ]) {
      expect(output).not.toContain(secret);
    }
    const record = JSON.parse(lines[0]!);
    expect(record).toMatchObject({
      level: 'info',
      msg: 'signed in',
      service: 'api',
      userId: 'u-1',
      accessToken: REDACTED,
      email: REDACTED,
      salary: REDACTED,
      answers: REDACTED,
      filename: REDACTED,
      name: REDACTED,
      body: REDACTED,
      url: `https://api.example.org/v1/auth/google/callback?${REDACTED}`,
    });
    expect(record.time).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it('scrubs the message and child bindings too', () => {
    const { lines, destination } = collector();
    const logger = createLogger({ logging: { level: 'info' } }, { destination });
    logger.child({ requestId: 'r-1', email: EMAIL }).warn(`refresh failed for ${EMAIL} using ${TOKEN}`);
    logger.debug('below the level');
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain(EMAIL);
    expect(lines[0]).not.toContain(TOKEN);
    expect(JSON.parse(lines[0]!)).toMatchObject({ level: 'warn', requestId: 'r-1', email: REDACTED });
  });

  it('logs errors as type, code and scrubbed message, never as raw objects', () => {
    const { lines, destination } = collector();
    const logger = createLogger({ level: 'info' }, { destination });
    const cause = new Error(`duplicate key (email)=(${EMAIL})`);
    logger.error('job failed', { err: new AppError('conflict', undefined, { cause }), jobId: 'j-1' });
    expect(lines[0]).not.toContain(EMAIL);
    const record = JSON.parse(lines[0]!);
    expect(record.err).toMatchObject({ type: 'AppError', code: 'conflict', httpStatus: 409 });
    expect(record.err.cause.type).toBe('Error');
  });

  it('redacts through the raw pino instance as well (top-level and nested paths)', () => {
    const { lines, destination } = collector();
    const raw = createPinoLogger({ level: 'info' }, { destination });
    raw.info({
      token: TOKEN,
      email: EMAIL,
      salary: SALARY,
      req: { headers: { authorization: `Bearer ${TOKEN}`, cookie: 'sid=abc', 'x-api-key': TOKEN } },
      user: { email: EMAIL, compensation: SALARY },
    });
    const output = lines.join('\n');
    expect(output).not.toContain(TOKEN);
    expect(output).not.toContain(EMAIL);
    expect(output).not.toContain(String(SALARY));
    expect(output).not.toContain('sid=abc');

    raw.error({
      err: Object.assign(new Error(`lookup failed for ${EMAIL}`), {
        code: 'E_LOOKUP',
        row: { email: EMAIL },
      }),
    });
    expect(lines.at(-1)).not.toContain(EMAIL);
    expect(JSON.parse(lines.at(-1)!).err).toMatchObject({ type: 'Error', code: 'E_LOOKUP' });
  });

  it('keeps ids, counts, codes and durations readable', () => {
    expect(
      sanitizeLogFields({ userId: 'u-1', count: 3, code: 'not_found', durationMs: 12, at: new Date(0) }),
    ).toEqual({ userId: 'u-1', count: 3, code: 'not_found', durationMs: 12, at: '1970-01-01T00:00:00.000Z' });
    expect(isSensitiveLogKey('refresh_token')).toBe(true);
    expect(isSensitiveLogKey('Set-Cookie')).toBe(true);
    expect(isSensitiveLogKey('originalFilename')).toBe(true);
    expect(isSensitiveLogKey('hostname')).toBe(false);
    expect(isSensitiveLogKey('jobId')).toBe(false);
  });

  it('does not walk class instances or binary data', () => {
    class Row {
      email = EMAIL;
    }
    const out = sanitizeLogFields({ row: new Row(), bytes: Buffer.from('cv text'), big: 10n });
    expect(out).toEqual({ row: '[Row]', bytes: '[bytes 7]', big: '10' });
    expect(scrubLogString(`postgres://jaa:${TOKEN}@db:5432/jaa`)).not.toContain(TOKEN);
  });
});

describe('createTestLogger', () => {
  it('records sanitised entries and the raw attempt, shared with children', () => {
    const logger = createTestLogger();
    logger.child({ component: 'auth' }).info('issued', { userId: 'u-1', refreshToken: TOKEN, email: EMAIL });
    expect(logger.entries).toEqual([
      {
        level: 'info',
        message: 'issued',
        fields: { component: 'auth', userId: 'u-1', refreshToken: REDACTED, email: REDACTED },
      },
    ]);
    expect(logger.text()).not.toContain(TOKEN);
    expect(logger.text()).not.toContain(EMAIL);
    expect(logger.rawText()).toContain(TOKEN);
    logger.clear();
    expect(logger.entries).toHaveLength(0);
    expect(logger.rawEntries).toHaveLength(0);
  });
});

describe('AppError', () => {
  it('takes its HTTP status from the contracts table', () => {
    const error = new AppError('version_conflict', undefined, { details: { expectedVersion: 3 } });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.httpStatus).toBe(409);
    expect(error.toBody()).toEqual({
      code: 'version_conflict',
      message: 'This item was changed elsewhere. Reload and try again.',
      details: { expectedVersion: 3 },
    });
    expect(isAppError(error)).toBe(true);
    expect(isAppError(new Error('x'))).toBe(false);
  });

  it('has factories and wraps unknown failures without leaking them', () => {
    expect(notFound('application')).toMatchObject({ code: 'not_found', httpStatus: 404 });
    expect(notFound('application').message).toBe('The application was not found.');
    expect(validationFailed('Bad input', { issues: [] })).toMatchObject({
      httpStatus: 400,
      details: { issues: [] },
    });
    expect(rateLimited(30)).toMatchObject({ httpStatus: 429, details: { retryAfterSeconds: 30 } });
    const cause = new Error(`relation users: ${EMAIL}`);
    const wrapped = toAppError(cause);
    expect(wrapped).toMatchObject({
      code: 'internal_error',
      httpStatus: 500,
      message: 'Something went wrong.',
    });
    expect(wrapped.cause).toBe(cause);
    expect(JSON.stringify(wrapped.toBody())).not.toContain(EMAIL);
    const original = new AppError('forbidden');
    expect(toAppError(original)).toBe(original);
  });
});

describe('logger: one-time codes never reach a log line', () => {
  // The shapes of a Google authorization code and of the base64url tokens used for state, nonce
  // and handoff codes. Neither starts with the app token prefix, so only context can catch them.
  const CODE = '4/0AVG7fiQ9xTzKp3LmNw8RbYc2DfHj5UeXs1Ao6ZvBq7CtIy4EgWk';
  const STATE = 'Zk3vQ9xTzKp3LmNw8RbYc2DfHj5UeXs1Ao6ZvBq7CtI';
  const HANDOFF = 'h7Lm2Qp9Zt4VbN8kRw3XcD6fGj1SaE5yUo0IiTqPzMn';
  const leaks = (output: string): string[] =>
    [CODE, STATE, HANDOFF].filter((value) => output.includes(value));

  it('redacts the query of a relative URL in a message and in a field', () => {
    const { lines, destination } = collector();
    const logger = createLogger({ level: 'info' }, { destination });
    logger.info(`GET /v1/auth/google/callback?code=${CODE}&state=${STATE}`);
    logger.info('request', { url: `/v1/auth/google/callback?code=${CODE}&state=${STATE}` });
    logger.info('request', { path: `/auth?code=${HANDOFF}`, other: `//host/cb?code=${CODE}` });
    logger.info('fragment', { location: `/done#handoff=${HANDOFF}` });
    expect(leaks(lines.join('\n'))).toEqual([]);
    expect(JSON.parse(lines[0]!).msg).toBe(`GET /v1/auth/google/callback?${REDACTED}`);
    expect(JSON.parse(lines[1]!).url).toBe(`/v1/auth/google/callback?${REDACTED}`);
    expect(scrubLogString('is this fine? yes, and/or? maybe')).toBe('is this fine? yes, and/or? maybe');
  });

  it('redacts a bare query string and one-time values under their own keys', () => {
    const { lines, destination } = collector();
    const logger = createLogger({ level: 'info' }, { destination });
    logger.info(`callback with code=${CODE}&state=${STATE}`);
    logger.info('callback', { query: { code: CODE, state: STATE } });
    logger.info('callback', { code: CODE });
    logger.info('callback', { tx: 'tx-1', state: STATE, nonce: STATE, otp: '493817', handoff: HANDOFF });
    logger.info('callback', { mobile: '+971501234567', handoffCode: HANDOFF, oauthState: STATE });
    const output = lines.join('\n');
    expect(leaks(output)).toEqual([]);
    for (const value of ['493817', '971501234567', 'tx-1']) expect(output).not.toContain(value);
    expect(JSON.parse(lines[1]!).query).toEqual({ code: REDACTED, state: REDACTED });
  });

  it('keeps error codes and states readable', () => {
    expect(
      sanitizeLogFields({
        code: 'validation_failed',
        state: 'queued',
        nested: { code: 'ECONNREFUSED', state: 'needs_review' },
        list: [{ code: '23505' }, { code: 'ERR_HTTP2_STREAM_ERROR' }, { code: 409 }, { code: 'P2002' }],
      }),
    ).toEqual({
      code: 'validation_failed',
      state: 'queued',
      nested: { code: 'ECONNREFUSED', state: 'needs_review' },
      list: [{ code: '23505' }, { code: 'ERR_HTTP2_STREAM_ERROR' }, { code: 409 }, { code: 'P2002' }],
    });
    expect(scrubLogString('job failed code=not_found state=dead')).toBe(
      'job failed code=not_found state=dead',
    );
    for (const key of ['state', 'nonce', 'tx', 'otp', 'handoff', 'mobile', 'oauthState']) {
      expect(isSensitiveLogKey(key), key).toBe(key !== 'state');
    }
  });

  it('is safe on the raw pino instance: request and response serializers, code and state keys', () => {
    const { lines, destination } = collector();
    const raw = createPinoLogger({ level: 'info' }, { destination });
    // The shape an HTTP framework logs for an incoming request and its response.
    raw.info(
      {
        req: {
          method: 'GET',
          url: `/v1/auth/google/callback?code=${CODE}&state=${STATE}`,
          headers: { cookie: 'sid=abc', referer: `https://x.example.org/?code=${CODE}` },
          query: { code: CODE, state: STATE },
          remoteAddress: '198.51.100.23',
        },
        res: { statusCode: 302, headers: { location: `https://ext.chromiumapp.org/auth?code=${HANDOFF}` } },
      },
      'request completed',
    );
    raw.info({ code: CODE, state: STATE, nonce: STATE, query: { code: CODE, state: STATE } }, 'callback');
    const output = lines.join('\n');
    expect(leaks(output)).toEqual([]);
    expect(output).not.toContain('sid=abc');
    expect(output).not.toContain('198.51.100.23');
    const record = JSON.parse(lines[0]!);
    expect(record.req).toEqual({ method: 'GET', url: `/v1/auth/google/callback?${REDACTED}` });
    expect(record.res).toEqual({ statusCode: 302 });

    raw.error({
      err: Object.assign(new Error('boom'), { code: 'E_LOOKUP' }),
      code: 'not_found',
      state: 'dead',
    });
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      err: { code: 'E_LOOKUP' },
      code: 'not_found',
      state: 'dead',
    });
  });
});
