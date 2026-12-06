import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import type { Clock } from '../clock';
import { systemClock } from '../clock';
import { assertListPrefix, assertObjectKey, assertPresignOptions, StorageError } from './port';
import type { GetObjectResult, ObjectInfo, ObjectStorage, PresignOptions, PutOptions } from './port';

interface StoredObject {
  body: Buffer;
  etag: string;
  contentType: string;
  lastModified: Date;
  metadata: Record<string, string>;
}

export interface MemoryObjectStorageOptions {
  bucket?: string;
  clock?: Clock;
}

/**
 * ObjectStorage held in process memory, for `STORAGE_DRIVER=memory` (development and tests only).
 * Behaves like the S3 adapter where callers can tell: quoted MD5 ETags, null for a missing key,
 * idempotent delete and move, sorted listing. Presigned links use the `memory:` scheme and cannot be fetched.
 */
export class MemoryObjectStorage implements ObjectStorage {
  readonly bucket: string;
  readonly #objects = new Map<string, StoredObject>();
  readonly #clock: Clock;

  constructor(options: MemoryObjectStorageOptions = {}) {
    this.bucket = options.bucket ?? 'memory';
    this.#clock = options.clock ?? systemClock;
  }

  /** Number of stored objects (test helper). */
  get size(): number {
    return this.#objects.size;
  }

  /** Removes everything (test helper). */
  clear(): void {
    this.#objects.clear();
  }

  async ensureBucket(): Promise<void> {}

  async put(key: string, body: Buffer | Readable, options: PutOptions): Promise<{ etag: string }> {
    assertObjectKey(key);
    let bytes: Buffer;
    if (Buffer.isBuffer(body)) {
      bytes = Buffer.from(body);
    } else {
      if (options.contentLength === undefined) {
        throw new TypeError('contentLength is required for stream bodies');
      }
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
      bytes = Buffer.concat(chunks);
      if (bytes.length !== options.contentLength) {
        throw new StorageError('invalid_argument', 'The stream length does not match contentLength.');
      }
    }
    const etag = `"${createHash('md5').update(bytes).digest('hex')}"`;
    this.#objects.set(key, {
      body: bytes,
      etag,
      contentType: options.contentType,
      // S3 timestamps have one-second resolution.
      lastModified: new Date(Math.floor(this.#clock.now().getTime() / 1000) * 1000),
      metadata: { ...options.metadata },
    });
    return { etag };
  }

  async head(key: string): Promise<ObjectInfo | null> {
    assertObjectKey(key);
    const found = this.#objects.get(key);
    return found ? info(key, found) : null;
  }

  async get(key: string, range?: string): Promise<GetObjectResult | null> {
    assertObjectKey(key);
    const found = this.#objects.get(key);
    if (!found) return null;
    const total = found.body.length;
    const slice = range === undefined ? null : parseRange(range, total);
    if (!slice) return { ...info(key, found), body: Readable.from([found.body]) };
    return {
      ...info(key, found),
      size: slice.end - slice.start + 1,
      body: Readable.from([found.body.subarray(slice.start, slice.end + 1)]),
      contentRange: `bytes ${slice.start}-${slice.end}/${total}`,
    };
  }

  async copy(fromKey: string, toKey: string): Promise<{ etag: string }> {
    assertObjectKey(fromKey);
    assertObjectKey(toKey);
    const source = this.#objects.get(fromKey);
    if (!source) throw new StorageError('object_missing', 'The object to copy does not exist.');
    this.#objects.set(toKey, { ...source, metadata: { ...source.metadata } });
    return { etag: source.etag };
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    assertObjectKey(fromKey);
    assertObjectKey(toKey);
    if (!this.#objects.has(fromKey)) {
      if (this.#objects.has(toKey)) return; // an earlier attempt already finished
      throw new StorageError('object_missing', 'The object to move does not exist.');
    }
    await this.copy(fromKey, toKey);
    this.#objects.delete(fromKey);
  }

  async delete(key: string): Promise<void> {
    assertObjectKey(key);
    this.#objects.delete(key);
  }

  async list(prefix: string): Promise<string[]> {
    assertListPrefix(prefix);
    return [...this.#objects.keys()].filter((key) => key.startsWith(prefix)).sort();
  }

  async presignGet(key: string, options: PresignOptions): Promise<string> {
    assertObjectKey(key);
    assertPresignOptions(options);
    const expires = Math.floor(this.#clock.now().getTime() / 1000) + options.expiresInSeconds;
    const path = key.split('/').map(encodeURIComponent).join('/');
    return `memory://${this.bucket}/${path}?expires=${expires}`;
  }

  async close(): Promise<void> {}
}

function info(key: string, object: StoredObject): ObjectInfo {
  return {
    key,
    size: object.body.length,
    etag: object.etag,
    contentType: object.contentType,
    lastModified: object.lastModified,
    metadata: { ...object.metadata },
  };
}

function parseRange(range: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start: number;
  let end = size - 1;
  if (match[1] !== '') {
    start = Number(match[1]);
    if (match[2] !== '') end = Math.min(end, Number(match[2]));
  } else {
    start = Math.max(0, size - Number(match[2]));
  }
  if (start > end) throw new StorageError('invalid_argument', 'The requested range is not satisfiable.');
  return { start, end };
}
