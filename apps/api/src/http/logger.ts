// Fastify wants a pino-shaped logger; the application has the redacting `Logger` port. This adapter
// lets the framework's own lines (start-up, close, internal errors) go through the same redaction.
// Request logging by the framework is switched off: it would log full URLs, and sign-in URLs carry codes.
import type { LogFields, Logger } from '@jaa/platform';
import type { FastifyBaseLogger } from 'fastify';

type Level = 'debug' | 'info' | 'warn' | 'error';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Framework lines may carry the raw request and reply objects: keep only what is known to be safe.
function safeFields(first: Record<string, unknown>): LogFields {
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(first)) {
    if (key === 'req' || key === 'res' || key === 'request' || key === 'reply') continue;
    fields[key] = value;
  }
  return fields;
}

export function toFastifyLogger(logger: Logger): FastifyBaseLogger {
  const write =
    (level: Level) =>
    (...args: unknown[]): void => {
      const [first, second] = args;
      if (typeof first === 'string') {
        logger[level](first);
      } else if (first instanceof Error) {
        logger[level](typeof second === 'string' ? second : 'error', { err: first });
      } else if (isRecord(first)) {
        logger[level](typeof second === 'string' ? second : 'log', safeFields(first));
      } else if (typeof second === 'string') {
        logger[level](second);
      }
    };
  const noop = (): void => undefined;
  return {
    // Filtering by level happens in the wrapped logger.
    level: 'debug',
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    fatal: write('error'),
    trace: noop,
    silent: noop,
    child: (bindings) => toFastifyLogger(logger.child(isRecord(bindings) ? safeFields(bindings) : {})),
  };
}
