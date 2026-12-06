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
