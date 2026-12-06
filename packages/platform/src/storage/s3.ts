import { Readable } from 'node:stream';

import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { HeadObjectCommandOutput, S3ClientConfig } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { assertListPrefix, assertObjectKey, assertPresignOptions, StorageError } from './port';
import type { GetObjectResult, ObjectInfo, ObjectStorage, PresignOptions, PutOptions } from './port';

export interface S3StorageConfig {
  /** e.g. http://storage:7070 inside Compose, or https://s3.eu-central-1.amazonaws.com */
  readonly endpoint: string;
  /** Part of the SigV4 credential scope: must equal the server's configured region. */
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  /** true for every emulator and self-hosted server (hostname endpoints fail without it). */
  readonly forcePathStyle: boolean;
}

/** The client configuration that research proved against S3-compatible servers. Do not "simplify" it. */
export function createS3Client(config: S3StorageConfig, overrides: Partial<S3ClientConfig> = {}): S3Client {
  return new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    // Static credentials skip the whole provider chain.
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // The default (WHEN_SUPPORTED) adds CRC32 headers and aws-chunked trailers that third-party
    // servers reject or silently store inside the object, and bakes checksum parameters into presigned URLs.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // The default sends "Expect: 100-continue" for bodies >= 2 MB and then waits for the server.
    expectContinueHeader: false,
    maxAttempts: 3,
    // requestTimeout bounds the time to response headers only. Never set socketTimeout: it kills slow downloads.
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 30_000, throwOnRequestTimeout: true },
    ...overrides,
  });
}

type HeadFields = Pick<
  HeadObjectCommandOutput,
  'ContentLength' | 'ETag' | 'ContentType' | 'LastModified' | 'Metadata'
>;

function toInfo(key: string, out: HeadFields): ObjectInfo {
  return {
    key,
    size: out.ContentLength ?? 0,
    etag: out.ETag ?? '',
    contentType: out.ContentType ?? 'application/octet-stream',
    lastModified: out.LastModified ?? new Date(0),
    metadata: out.Metadata ?? {},
  };
}

function httpStatusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : '';
}

/** x-amz-copy-source is not encoded by the SDK: encode each segment, keep "/" literal. */
function copySource(bucket: string, key: string): string {
  return `${bucket}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

const MD5_ETAG = /^"?[0-9a-f]{32}"?$/i;

function unquoted(etag: string): string {
  return etag.replace(/^"|"$/g, '').toLowerCase();
}

/**
 * Whether a server-side copy can be taken for its source. Size always counts. The `sha256` user
 * metadata that the upload records travels with the object, so when the source has it the copy
 * must carry the same value. ETags are compared only when both are plain MD5 values: with SSE-KMS
 * or a multipart upload an ETag is not a content hash and legitimately differs between the source
 * and its copy. Exported for tests; not part of the package API.
 */
export function copyMatchesSource(source: ObjectInfo, destination: ObjectInfo, copyEtag: string): boolean {
  if (destination.size !== source.size) return false;
  const recorded = source.metadata['sha256'];
  if (recorded !== undefined && destination.metadata['sha256'] !== recorded) return false;
  for (const etag of [copyEtag, destination.etag]) {
    if (MD5_ETAG.test(source.etag) && MD5_ETAG.test(etag) && unquoted(etag) !== unquoted(source.etag)) {
      return false;
    }
  }
  return true;
}

/** ObjectStorage on any S3-compatible server. One instance (one client) per process. */
export class S3ObjectStorage implements ObjectStorage {
  readonly bucket: string;
  readonly #client: S3Client;

  constructor(config: S3StorageConfig, overrides: Partial<S3ClientConfig> = {}) {
    this.bucket = config.bucket;
    this.#client = createS3Client(config, overrides);
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.#client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch (error) {
      if (httpStatusOf(error) !== 404) throw error;
      try {
        // Private by default: never pass an ACL.
        await this.#client.send(new CreateBucketCommand({ Bucket: this.bucket }));
      } catch (createError) {
        // API and worker may race here; the loser gets 409 and that is fine.
        const name = errorNameOf(createError);
        if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw createError;
      }
    }
  }

  async put(key: string, body: Buffer | Readable, options: PutOptions): Promise<{ etag: string }> {
    assertObjectKey(key);
    const isBuffer = Buffer.isBuffer(body);
    if (!isBuffer && options.contentLength === undefined) {
      throw new TypeError('contentLength is required for stream bodies');
    }
    const out = await this.#client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        ContentLength: isBuffer ? body.length : options.contentLength,
        ...(options.metadata ? { Metadata: options.metadata } : {}),
      }),
    );
    return { etag: out.ETag ?? '' };
  }

  async head(key: string): Promise<ObjectInfo | null> {
    assertObjectKey(key);
    try {
      return toInfo(key, await this.#client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key })));
    } catch (error) {
      // HEAD has no body, so the SDK error name is "NotFound".
      if (httpStatusOf(error) === 404) return null;
      throw error;
    }
  }

  async get(key: string, range?: string): Promise<GetObjectResult | null> {
    assertObjectKey(key);
    try {
      const out = await this.#client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key, ...(range ? { Range: range } : {}) }),
      );
      if (!(out.Body instanceof Readable)) throw new TypeError('GetObject did not return a Node.js stream');
      return {
        ...toInfo(key, out),
        body: out.Body,
        ...(out.ContentRange ? { contentRange: out.ContentRange } : {}),
      };
    } catch (error) {
      // A missing bucket is also a 404 (NoSuchBucket) and must stay a hard error.
      if (httpStatusOf(error) === 404 && errorNameOf(error) === 'NoSuchKey') return null;
      throw error;
    }
  }

  async copy(fromKey: string, toKey: string): Promise<{ etag: string }> {
    assertObjectKey(fromKey);
    assertObjectKey(toKey);
    try {
      const out = await this.#client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: toKey,
          CopySource: copySource(this.bucket, fromKey),
          MetadataDirective: 'COPY',
        }),
      );
      return { etag: out.CopyObjectResult?.ETag ?? '' };
    } catch (error) {
      if (httpStatusOf(error) === 404 && errorNameOf(error) === 'NoSuchKey') {
        throw new StorageError('object_missing', 'The object to copy does not exist.', { cause: error });
      }
      throw error;
    }
  }

  async move(fromKey: string, toKey: string): Promise<void> {
    assertObjectKey(fromKey);
    assertObjectKey(toKey);
    const source = await this.head(fromKey);
    if (!source) {
      // An earlier attempt already finished (crash after the delete, before the database commit).
      if (await this.head(toKey)) return;
      throw new StorageError('object_missing', 'The object to move does not exist.');
    }
    const { etag } = await this.copy(fromKey, toKey);
    const destination = await this.head(toKey);
    if (!destination || !copyMatchesSource(source, destination, etag)) {
      throw new StorageError('copy_verification_failed', 'The copied object does not match its source.');
    }
    // Only after the copy is verified.
    await this.delete(fromKey);
  }

  async delete(key: string): Promise<void> {
    assertObjectKey(key);
    // 204 even when the key is absent. Multi-delete is avoided on purpose: it still sends checksum headers.
    await this.#client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string): Promise<string[]> {
    assertListPrefix(prefix);
    return this.#listKeys(prefix);
  }

  /**
   * Every key in the bucket, sorted. Deliberately not on the ObjectStorage port: application code
   * lists by a user's prefix. For test clean-up and operator tooling only.
   */
  async listAll(): Promise<string[]> {
    return this.#listKeys('');
  }

  async #listKeys(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.#client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          ...(prefix === '' ? {} : { Prefix: prefix }),
          ...(token ? { ContinuationToken: token } : {}),
        }),
      );
      for (const item of page.Contents ?? []) if (item.Key !== undefined) keys.push(item.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys.sort();
  }

  async presignGet(key: string, options: PresignOptions): Promise<string> {
    assertObjectKey(key);
    assertPresignOptions(options);
    return getSignedUrl(
      this.#client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ...(options.responseContentType ? { ResponseContentType: options.responseContentType } : {}),
        ...(options.responseContentDisposition
          ? { ResponseContentDisposition: options.responseContentDisposition }
          : {}),
      }),
      { expiresIn: options.expiresInSeconds },
    );
  }

  async close(): Promise<void> {
    this.#client.destroy();
  }
}
