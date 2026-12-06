import type { Readable } from 'node:stream';

export interface ObjectInfo {
  key: string;
  size: number;
  /** Quoted, as returned by S3. */
  etag: string;
  contentType: string;
  lastModified: Date;
  metadata: Record<string, string>;
}

export interface PutOptions {
  contentType: string;
  /** Mandatory for streams (S3 rejects a PUT without a length); ignored for Buffers. */
  contentLength?: number;
  metadata?: Record<string, string>;
}

export interface PresignOptions {
  /** 1 to 300 seconds: presigned links are short-lived and issued only after an authorization check. */
  expiresInSeconds: number;
  /** Signed response overrides: the storage server answers with exactly these headers. */
  responseContentType?: string;
  responseContentDisposition?: string;
}

export type GetObjectResult = ObjectInfo & { body: Readable; contentRange?: string };

/** Private object storage. API and worker depend on this port only, never on an SDK. */
export interface ObjectStorage {
  /** Creates the bucket when it is missing. Safe to call from several processes at once. */
  ensureBucket(): Promise<void>;
  put(key: string, body: Buffer | Readable, options: PutOptions): Promise<{ etag: string }>;
  /** `null` when the key does not exist. */
  head(key: string): Promise<ObjectInfo | null>;
  /**
   * `null` when the key does not exist. The caller MUST consume or destroy `body`, otherwise the
   * keep-alive socket is never released. `range` is an HTTP Range value such as `bytes=0-99`.
   */
  get(key: string, range?: string): Promise<GetObjectResult | null>;
  copy(fromKey: string, toKey: string): Promise<{ etag: string }>;
  /** Copy, verify, then delete. Idempotent: a repeated call after a crash succeeds. */
  move(fromKey: string, toKey: string): Promise<void>;
  /** Succeeds whether or not the key exists. */
  delete(key: string): Promise<void>;
  /**
   * All keys under `prefix`, sorted. The prefix must be a complete key prefix that ends with "/"
   * (`cvObjectPrefix` builds one): an empty prefix would be the whole bucket, and
   * `quarantine/<id>` without the slash would also match every id that merely starts the same.
   * Anything else is refused with `invalid_key`.
   */
  list(prefix: string): Promise<string[]>;
  presignGet(key: string, options: PresignOptions): Promise<string>;
  /** Releases sockets. Call once at shutdown. */
  close(): Promise<void>;
}

export const STORAGE_ERROR_CODES = [
  'object_missing',
  'copy_verification_failed',
  'invalid_key',
  'invalid_argument',
] as const;
export type StorageErrorCode = (typeof STORAGE_ERROR_CODES)[number];

/** Messages never contain object keys: keys embed user ids. */
export class StorageError extends Error {
  readonly code: StorageErrorCode;

  constructor(code: StorageErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'StorageError';
    this.code = code;
  }
}

export const MAX_PRESIGN_SECONDS = 300;

export function assertObjectKey(key: string): void {
  // S3 limits keys to 1024 bytes; control characters and empty or dot segments have no legitimate use here.
  const bad =
    typeof key !== 'string' ||
    key.length === 0 ||
    Buffer.byteLength(key, 'utf8') > 1024 ||
    key.startsWith('/') ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f\\]/.test(key) ||
    key.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
  if (bad) throw new StorageError('invalid_key', 'The object key is not valid.');
}

/** A list prefix is one or more valid key segments followed by "/". */
export function assertListPrefix(prefix: string): void {
  if (typeof prefix !== 'string' || !prefix.endsWith('/')) {
    throw new StorageError('invalid_key', 'A list prefix must be a complete key prefix that ends with "/".');
  }
  assertObjectKey(prefix.slice(0, -1));
}

export function assertPresignOptions(options: PresignOptions): void {
  const seconds = options.expiresInSeconds;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_PRESIGN_SECONDS) {
    throw new StorageError(
      'invalid_argument',
      `expiresInSeconds must be an integer from 1 to ${MAX_PRESIGN_SECONDS}.`,
    );
  }
}
