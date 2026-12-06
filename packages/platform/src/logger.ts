import { pino } from 'pino';
import type { DestinationStream, LogFn, Logger as PinoLogger } from 'pino';

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];
export type LogMethodLevel = Exclude<LogLevel, 'silent'>;

/** Ids, counts, codes and durations only. Sensitive keys are redacted anyway (defence in depth). */
export type LogFields = Readonly<Record<string, unknown>>;

/** The logger every other module depends on. Never pass PII, tokens or CV text. */
export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(bindings: LogFields): Logger;
}

export const REDACTED = '[redacted]';

// Keys are compared lower-case with "_" and "-" removed, so accessToken, access_token and
// ACCESS-TOKEN are the same key.
// `code` and `state` are not in these lists: error codes and job states must stay readable. They
// are judged by their value instead (see isReadableCode).
const SENSITIVE_KEY_PARTS = [
  'authorization',
  'cookie',
  'token',
  'password',
  'passwd',
  'secret',
  'apikey',
  'accesscode',
  'credential',
  'signature',
  'email',
  'phone',
  'salary',
  'compensation',
  'answer',
  'filename',
  'codeverifier',
] as const;

const SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'name',
  'displayname',
  'fullname',
  'firstname',
  'lastname',
  'givenname',
  'familyname',
  'username',
  'body',
  'rawbody',
  'requestbody',
  'responsebody',
  'payload',
  'text',
  'cvtext',
  'address',
  'dob',
  'dateofbirth',
  'handoffcode',
  'authcode',
  'handoff',
  'nonce',
  'otp',
  'onetimecode',
  'verificationcode',
  'oauthstate',
  'stateparam',
  'tx',
  'mobile',
  'querystring',
  'rawquery',
  'pay',
  'ctc',
]);

// Keys that hold either something harmless (an error code, a job state) or a one-time secret (an
// OAuth authorization code, the OAuth state, a handoff code).
const VALUE_JUDGED_KEYS: ReadonlySet<string> = new Set(['code', 'state']);

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[_\-.\s]/g, '');
}

/**
 * true for what an error code or a state name looks like: `not_found`, `ECONNREFUSED`, `23505`,
 * `P2002`. Random tokens mix upper and lower case or carry many digits, so they fail this test.
 */
function isReadableCode(value: string): boolean {
  if (value.length > 64) return false;
  if (!/^[a-z][a-z0-9_.-]*$/.test(value) && !/^[A-Z0-9][A-Z0-9_]*$/.test(value)) return false;
  return value.replace(/\D/g, '').length <= 5;
}

function isJudgedSecret(key: string, value: unknown): boolean {
  if (!VALUE_JUDGED_KEYS.has(normaliseKey(key))) return false;
  if (typeof value === 'string') return !isReadableCode(value);
  // A number, a boolean or nothing cannot be a one-time code; an object is walked as usual.
  return false;
}

export function isSensitiveLogKey(key: string): boolean {
  const normalised = normaliseKey(key);
  if (SENSITIVE_KEYS.has(normalised)) return true;
  return SENSITIVE_KEY_PARTS.some((part) => normalised.includes(part));
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const APP_TOKEN = /\bjaa_[a-z]{2,4}_[A-Za-z0-9_-]{16,}/g;
const URL_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"']+)[?#][^\s"']*/gi;
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"']+@/gi;
// Node's `req.url` is always relative, and that is the form that carries the OAuth code, the state
// and the handoff code: "/v1/auth/google/callback?code=...". Also covers "//host/path?...".
const RELATIVE_QUERY = /(\/[^\s?#"']*)\?[^\s"']+/g;
const RELATIVE_FRAGMENT = /(\/[^\s?#"']*)#[^\s"'=]*=[^\s"']*/g;
// A query string without its path ("code=...&state=...").
const ONE_TIME_PARAM =
  /\b(code|state|nonce|otp|handoff|handoff_code|code_verifier|client_secret|access_token|refresh_token|id_token)=([^\s&#"']+)/gi;
const MAX_STRING = 2_000;
const MAX_DEPTH = 6;
const MAX_ITEMS = 50;

/** Removes things that must never reach a log line even inside free text: addresses, tokens, query strings. */
export function scrubLogString(value: string): string {
  const clipped = value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…[truncated]` : value;
  return clipped
    .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
    .replace(URL_QUERY, `$1?${REDACTED}`)
    .replace(RELATIVE_QUERY, `$1?${REDACTED}`)
    .replace(RELATIVE_FRAGMENT, `$1#${REDACTED}`)
    .replace(ONE_TIME_PARAM, (match: string, name: string, value: string) =>
      VALUE_JUDGED_KEYS.has(name.toLowerCase()) && isReadableCode(value) ? match : `${name}=${REDACTED}`,
    )
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(APP_TOKEN, REDACTED)
    .replace(EMAIL, REDACTED);
}

function sanitizeError(error: Error, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = { type: error.name, message: scrubLogString(error.message) };
  const extra = error as { code?: unknown; httpStatus?: unknown; cause?: unknown };
  if (typeof extra.code === 'string' || typeof extra.code === 'number') out['code'] = extra.code;
  if (typeof extra.httpStatus === 'number') out['httpStatus'] = extra.httpStatus;
  if (typeof error.stack === 'string') out['stack'] = scrubLogString(error.stack);
  if (extra.cause !== undefined && depth < MAX_DEPTH) out['cause'] = sanitizeValue(extra.cause, depth + 1);
  return out;
}

function sanitizeValue(value: unknown, depth: number): unknown {
  if (value === null || value === undefined) return value;
  switch (typeof value) {
    case 'string':
      return scrubLogString(value);
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return value.toString();
    case 'function':
    case 'symbol':
      return undefined;
    case 'undefined':
    case 'object':
      break;
  }
  if (value instanceof Error) return sanitizeError(value, depth);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
  if (value instanceof Uint8Array) return `[bytes ${value.byteLength}]`;
  if (depth >= MAX_DEPTH) return '[nested]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ITEMS).map((item) => sanitizeValue(item, depth + 1));
    if (value.length > MAX_ITEMS) items.push(`[${value.length - MAX_ITEMS} more]`);
    return items;
  }
  if (value instanceof Map || value instanceof Set) return `[${value.constructor.name} ${value.size}]`;
  const proto: unknown = Object.getPrototypeOf(value);
  // Class instances (requests, sockets, URL objects, ORM rows) are not walked: their content is unknown.
  if (proto !== Object.prototype && proto !== null) return `[${value.constructor.name}]`;
  return sanitizeRecord(value as Record<string, unknown>, depth + 1);
}

function sanitizeRecord(record: Record<string, unknown>, depth: number): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined) continue;
    // An Error under a sensitive-looking key is still an error: keep its safe shape.
    if (isSensitiveLogKey(key) && !(value instanceof Error)) out[key] = REDACTED;
    else if (isJudgedSecret(key, value)) out[key] = REDACTED;
    else out[key] = sanitizeValue(value, depth);
  }
  return out;
}

/** Deep copy of log fields with sensitive keys replaced and free text scrubbed. Used by every Logger. */
export function sanitizeLogFields(fields: LogFields | undefined): Record<string, unknown> {
  return fields === undefined ? {} : sanitizeRecord(fields, 0);
}

// pino matches `*` to exactly one level, so top-level and nested paths are listed separately.
// These protect direct users of the pino instance (the HTTP framework); our own Logger wrapper
// already sanitises at any depth before pino sees the object.
const PINO_REDACT_KEYS = [
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'accessToken',
  'refreshToken',
  'idToken',
  'access_token',
  'refresh_token',
  'id_token',
  'codeVerifier',
  'code_verifier',
  'password',
  'secret',
  'clientSecret',
  'client_secret',
  'apiKey',
  'x-api-key',
  'email',
  'name',
  'displayName',
  'fullName',
  'phone',
  'salary',
  'compensation',
  'answers',
  'filename',
  'fileName',
  'originalFilename',
  'body',
  'nonce',
  'otp',
  'handoff',
  'handoffCode',
  'tx',
  'mobile',
  // Judged by value: see redactCensor.
  'code',
  'state',
] as const;

function quote(key: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(key) ? key : `["${key}"]`;
}

function nested(prefix: string, key: string): string {
  const quoted = quote(key);
  return quoted.startsWith('[') ? `${prefix}${quoted}` : `${prefix}.${quoted}`;
}

export const REDACT_PATHS: readonly string[] = PINO_REDACT_KEYS.flatMap((key) => [
  quote(key),
  nested('*', key),
  nested('*.*', key),
  nested('*.*.*', key),
]);

/** `code` and `state` keep a readable error code or state name; every other listed key is replaced. */
function redactCensor(value: unknown, path: string[]): unknown {
  const key = path.at(-1) ?? '';
  if (!VALUE_JUDGED_KEYS.has(normaliseKey(key))) return REDACTED;
  if (typeof value === 'string') return isReadableCode(value) ? value : REDACTED;
  return typeof value === 'number' || typeof value === 'boolean' || value === null ? value : REDACTED;
}

/** The path of a request target, with a marker where a query string or fragment was cut off. */
function pathOnly(url: string): string {
  const cut = url.search(/[?#]/);
  return scrubLogString(cut === -1 ? url : `${url.slice(0, cut)}?${REDACTED}`);
}

// What an HTTP framework logs as `req` and `res`. Only the method, the path and the status are
// kept: the query string carries one-time codes, headers carry credentials, and the remote
// address is personal data.
function serializeRequest(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const request = value as { method?: unknown; url?: unknown };
  const out: Record<string, unknown> = {};
  if (typeof request.method === 'string') out['method'] = scrubLogString(request.method);
  if (typeof request.url === 'string') out['url'] = pathOnly(request.url);
  return out;
}

function serializeResponse(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  const status = (value as { statusCode?: unknown }).statusCode;
  return typeof status === 'number' ? { statusCode: status } : {};
}

export interface LoggerConfig {
  readonly level: LogLevel;
}

export interface CreateLoggerOptions {
  /** Where lines go; defaults to stdout. Tests pass a stream that collects lines. */
  destination?: DestinationStream;
  /** Static fields for every line, e.g. `{ service: 'api' }`. */
  base?: LogFields;
}

function levelOf(config: LoggerConfig | { readonly logging: LoggerConfig }): LogLevel {
  return 'logging' in config ? config.logging.level : config.level;
}

/**
 * The raw pino instance with redaction configured. Only for libraries that need a pino logger
 * (the HTTP framework); application code uses `createLogger`.
 */
export function createPinoLogger(
  config: LoggerConfig | { readonly logging: LoggerConfig },
  options: CreateLoggerOptions = {},
): PinoLogger {
  const pinoOptions = {
    level: levelOf(config),
    base: sanitizeLogFields(options.base),
    messageKey: 'msg',
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: [...REDACT_PATHS], censor: redactCensor },
    // pino's standard `err` serializer copies every enumerable property of an error (and flattens
    // objects that are not errors); ours keeps type, code and a scrubbed message and stack only.
    // `req` and `res` make the raw instance safe for a framework's request logging.
    serializers: {
      err: (value: unknown): unknown => (value instanceof Error ? sanitizeError(value, 0) : value),
      req: serializeRequest,
      res: serializeResponse,
    },
    formatters: { level: (label: string) => ({ level: label }) },
    hooks: {
      // Free text passed straight to pino is scrubbed too. Without a message pino would copy the raw
      // `err.message` into `msg`, so the scrubbed one is supplied explicitly.
      logMethod(this: PinoLogger, args: Parameters<LogFn>, method: LogFn): void {
        const scrubbed: unknown[] = args.map((arg: unknown) =>
          typeof arg === 'string' ? scrubLogString(arg) : arg,
        );
        const first = scrubbed[0];
        if (scrubbed.length === 1 && typeof first === 'object' && first !== null) {
          const error: unknown = first instanceof Error ? first : (first as { err?: unknown }).err;
          if (error instanceof Error) scrubbed.push(scrubLogString(error.message));
        }
        method.apply(this, scrubbed as Parameters<LogFn>);
      },
    },
  };
  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

/** Adapts a pino instance to the Logger port, sanitising fields at any depth before they are written. */
export function wrapPinoLogger(instance: PinoLogger): Logger {
  const write =
    (level: LogMethodLevel) =>
    (message: string, fields?: LogFields): void => {
      if (!instance.isLevelEnabled(level)) return;
      instance[level](sanitizeLogFields(fields), scrubLogString(message));
    };
  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child: (bindings) => wrapPinoLogger(instance.child(sanitizeLogFields(bindings))),
  };
}

export function createLogger(
  config: LoggerConfig | { readonly logging: LoggerConfig },
  options: CreateLoggerOptions = {},
): Logger {
  return wrapPinoLogger(createPinoLogger(config, options));
}

export interface LogEntry {
  level: LogMethodLevel;
  message: string;
  /** Bindings of the child chain merged with the call's fields. */
  fields: Record<string, unknown>;
}

export interface TestLogger extends Logger {
  /** What production would write: sanitised exactly like `createLogger`. */
  readonly entries: LogEntry[];
  /** What the code attempted to log, before redaction: assert on this to prove nothing sensitive was even passed. */
  readonly rawEntries: LogEntry[];
  /** All sanitised entries as one JSON string, for `expect(logger.text()).not.toContain(...)`. */
  text(): string;
  rawText(): string;
  clear(): void;
  child(bindings: LogFields): TestLogger;
}

/** An in-memory Logger for tests. Children share the parent's entry lists. */
export function createTestLogger(): TestLogger {
  const entries: LogEntry[] = [];
  const rawEntries: LogEntry[] = [];
  const build = (bindings: LogFields): TestLogger => {
    const write =
      (level: LogMethodLevel) =>
      (message: string, fields?: LogFields): void => {
        const merged = { ...bindings, ...fields };
        rawEntries.push({ level, message, fields: merged });
        entries.push({ level, message: scrubLogString(message), fields: sanitizeLogFields(merged) });
      };
    return {
      entries,
      rawEntries,
      debug: write('debug'),
      info: write('info'),
      warn: write('warn'),
      error: write('error'),
      child: (more) => build({ ...bindings, ...more }),
      text: () => JSON.stringify(entries),
      rawText: () => JSON.stringify(rawEntries, (_key, value: unknown) => rawJson(value)),
      clear: () => {
        entries.length = 0;
        rawEntries.length = 0;
      },
    };
  };
  return build({});
}

function rawJson(value: unknown): unknown {
  if (value instanceof Error) return { type: value.name, message: value.message, stack: value.stack };
  return typeof value === 'bigint' ? value.toString() : value;
}
