import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { startMemoryS3, startTestObjectStorage } from '../testing/memory-s3';
import {
  contentDisposition,
  createObjectStorage,
  CV_OBJECT_CONTENT_TYPES,
  cvObjectKey,
  cvObjectPrefix,
  MemoryObjectStorage,
  S3ObjectStorage,
  StorageError,
} from './index';
import type { ObjectInfo, ObjectStorage } from './index';
import { copyMatchesSource } from './s3';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

async function readAll(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

interface Backend {
  name: string;
  /** Presigned links of this backend can be fetched over HTTP. */
  fetchable: boolean;
  start(): Promise<{ storage: ObjectStorage; stop(): Promise<void> }>;
}

const backends: Backend[] = [
  {
    name: 'MemoryObjectStorage',
    fetchable: false,
    start: async () => {
      const storage = new MemoryObjectStorage({ bucket: 'jaa-test' });
      return { storage, stop: () => storage.close() };
    },
  },
  {
    name: 'S3ObjectStorage against the in-process S3 double',
    fetchable: true,
    start: () => startTestObjectStorage({}),
  },
];
if (process.env['TEST_S3_ENDPOINT']) {
  backends.push({
    name: 'S3ObjectStorage against TEST_S3_ENDPOINT',
    fetchable: true,
    start: () => startTestObjectStorage(process.env),
  });
}

describe.each(backends)('object storage contract: $name', (backend) => {
  let storage: ObjectStorage;
  let stop: () => Promise<void>;
  const userId = randomUUID();
  const assetId = randomUUID();
  const body = randomBytes(3 * 1024 * 1024);
  const quarantine = cvObjectKey('quarantine', userId, assetId, 'pdf');
  const clean = cvObjectKey('clean', userId, assetId, 'pdf');

  beforeAll(async () => {
    ({ storage, stop } = await backend.start());
    await storage.ensureBucket();
  });
  afterAll(async () => {
    await stop();
  });

  it('ensureBucket is idempotent', async () => {
    await storage.ensureBucket();
    await storage.ensureBucket();
  });

  it('puts a buffer and reads its metadata back', async () => {
    const { etag } = await storage.put(quarantine, body, {
      contentType: CV_OBJECT_CONTENT_TYPES.pdf,
      metadata: { sha256: sha256(body) },
    });
    expect(etag).toBe(`"${createHash('md5').update(body).digest('hex')}"`);
    const info = await storage.head(quarantine);
    expect(info).toMatchObject({
      key: quarantine,
      size: body.length,
      etag,
      contentType: 'application/pdf',
      metadata: { sha256: sha256(body) },
    });
    expect(info?.lastModified).toBeInstanceOf(Date);
  });

  it('streams the object back, whole and by range', async () => {
    const whole = await storage.get(quarantine);
    expect(whole?.size).toBe(body.length);
    expect(sha256(await readAll(whole!.body))).toBe(sha256(body));

    const part = await storage.get(quarantine, 'bytes=10-19');
    expect(part?.contentRange).toBe(`bytes 10-19/${body.length}`);
    expect((await readAll(part!.body)).equals(body.subarray(10, 20))).toBe(true);
  });

  it('accepts a stream with a known length and refuses one without', async () => {
    const key = cvObjectKey('quarantine', userId, randomUUID(), 'docx');
    await storage.put(key, Readable.from([body.subarray(0, 1_000_000), body.subarray(1_000_000)]), {
      contentType: CV_OBJECT_CONTENT_TYPES.docx,
      contentLength: body.length,
    });
    expect((await storage.head(key))?.size).toBe(body.length);
    await storage.delete(key);
    await expect(
      storage.put(key, Readable.from([body.subarray(0, 10)]), { contentType: CV_OBJECT_CONTENT_TYPES.docx }),
    ).rejects.toThrow(TypeError);
  });

  it('returns null for a missing key', async () => {
    const missing = cvObjectKey('clean', userId, randomUUID(), 'pdf');
    expect(await storage.head(missing)).toBeNull();
    expect(await storage.get(missing)).toBeNull();
  });

  it('copies with content type and metadata, and fails for a missing source', async () => {
    const target = cvObjectKey('clean', userId, randomUUID(), 'pdf');
    const { etag } = await storage.copy(quarantine, target);
    expect(await storage.head(target)).toMatchObject({
      size: body.length,
      etag,
      contentType: 'application/pdf',
      metadata: { sha256: sha256(body) },
    });
    await storage.delete(target);
    await expect(
      storage.copy(cvObjectKey('clean', userId, randomUUID(), 'pdf'), target),
    ).rejects.toMatchObject({
      name: 'StorageError',
      code: 'object_missing',
    });
  });

  it('moves quarantine to clean, and a repeated move is a no-op', async () => {
    await storage.move(quarantine, clean);
    expect(await storage.head(quarantine)).toBeNull();
    expect((await storage.head(clean))?.metadata).toMatchObject({ sha256: sha256(body) });
    await storage.move(quarantine, clean);
    expect((await storage.head(clean))?.size).toBe(body.length);
    await expect(
      storage.move(
        cvObjectKey('quarantine', userId, randomUUID(), 'pdf'),
        cvObjectKey('clean', userId, randomUUID(), 'pdf'),
      ),
    ).rejects.toMatchObject({ code: 'object_missing' });
  });

  it('lists by prefix, sorted, and only that prefix', async () => {
    const otherUser = randomUUID();
    const other = cvObjectKey('clean', otherUser, randomUUID(), 'pdf');
    const second = cvObjectKey('clean', userId, randomUUID(), 'docx');
    await storage.put(other, Buffer.from('other'), { contentType: 'application/pdf' });
    await storage.put(second, Buffer.from('second'), { contentType: CV_OBJECT_CONTENT_TYPES.docx });
    expect(await storage.list(cvObjectPrefix('clean', userId))).toEqual([clean, second].sort());
    expect(await storage.list(cvObjectPrefix('quarantine', userId))).toEqual([]);
    expect(await storage.list(cvObjectPrefix('clean', otherUser))).toEqual([other]);
    await storage.delete(other);
    await storage.delete(second);
  });

  it('issues a short-lived presigned GET', async () => {
    const disposition = contentDisposition('Résumé 履歴書.pdf');
    const url = await storage.presignGet(clean, {
      expiresInSeconds: 60,
      responseContentType: 'application/pdf',
      responseContentDisposition: disposition,
    });
    await expect(storage.presignGet(clean, { expiresInSeconds: 3600 })).rejects.toMatchObject({
      code: 'invalid_argument',
    });
    if (!backend.fetchable) {
      expect(url.startsWith('memory://jaa-test/clean/')).toBe(true);
      return;
    }
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toBe(disposition);
    expect(sha256(Buffer.from(await response.arrayBuffer()))).toBe(sha256(body));
    const unsigned = await fetch(url.replace(/X-Amz-Signature=[0-9a-f]+/, 'X-Amz-Signature='));
    // AWS answers 403; some S3-compatible servers (versitygw) answer 400 for an empty signature. Either way: refused.
    expect([400, 403]).toContain(unsigned.status);
    await unsigned.arrayBuffer();
  });

  it('deletes idempotently', async () => {
    await storage.delete(clean);
    await storage.delete(clean);
    expect(await storage.head(clean)).toBeNull();
  });

  it('refuses malformed keys on write', async () => {
    for (const key of ['', '/leading', 'a//b', 'a/../b', 'a\\b', 'a\nb']) {
      await expect(storage.put(key, Buffer.from('x'), { contentType: 'text/plain' })).rejects.toBeInstanceOf(
        StorageError,
      );
    }
  });

  it('refuses malformed keys on read, copy, move and delete as well', async () => {
    const good = cvObjectKey('clean', userId, randomUUID(), 'pdf');
    const invalid = { name: 'StorageError', code: 'invalid_key' };
    for (const key of ['', '/leading', 'a//b', 'a/../b', '../x', 'a\\b', 'a\nb', 'trailing/']) {
      await expect(storage.head(key), key).rejects.toMatchObject(invalid);
      await expect(storage.get(key), key).rejects.toMatchObject(invalid);
      await expect(storage.delete(key), key).rejects.toMatchObject(invalid);
      await expect(storage.copy(key, good), key).rejects.toMatchObject(invalid);
      await expect(storage.move(key, good), key).rejects.toMatchObject(invalid);
      await expect(storage.move(good, key), key).rejects.toMatchObject(invalid);
    }
  });

  it('lists only under a complete prefix: never the whole bucket, never a sibling user', async () => {
    // Two user ids where one is a string prefix of the other, as "u1" and "u10" would be.
    const short = '11111111-1111-4111-8111-11111111111';
    const own = `quarantine/${short}1/${randomUUID()}/original.pdf`;
    const sibling = `quarantine/${short}12/${randomUUID()}/original.pdf`;
    await storage.put(own, Buffer.from('own'), { contentType: 'application/pdf' });
    await storage.put(sibling, Buffer.from('sibling'), { contentType: 'application/pdf' });
    for (const prefix of ['', '/', 'quarantine', `quarantine/${short}1`, 'quarantine//', '../', 'a/../']) {
      await expect(storage.list(prefix), JSON.stringify(prefix)).rejects.toMatchObject({
        name: 'StorageError',
        code: 'invalid_key',
      });
    }
    expect(await storage.list(`quarantine/${short}1/`)).toEqual([own]);
    await storage.delete(own);
    await storage.delete(sibling);
  });
});

describe('move verification', () => {
  const md5 = '"e4d909c290d0fb1ca068ffaddf22cbd0"';
  const info = (overrides: Partial<ObjectInfo> = {}): ObjectInfo => ({
    key: 'k',
    size: 10,
    etag: '"9e107d9d372bb6826bd81d3542a419d6"',
    contentType: 'application/pdf',
    lastModified: new Date(0),
    metadata: { sha256: 'a'.repeat(64) },
    ...overrides,
  });

  it('accepts a copy whose ETag differs when ETags are not content hashes (SSE-KMS, multipart)', () => {
    const multipart = info({ etag: '"9e107d9d372bb6826bd81d3542a419d6-3"' });
    expect(copyMatchesSource(multipart, info({ etag: md5 }), md5)).toBe(true);
    expect(copyMatchesSource(info(), info({ etag: '"0f343b0931126a20f133d67c2b018a3b-1"' }), '')).toBe(true);
    expect(copyMatchesSource(info({ etag: 'opaque-kms-etag' }), info({ etag: md5 }), md5)).toBe(true);
  });

  it('rejects a different size, a different recorded hash, or different MD5 ETags', () => {
    expect(copyMatchesSource(info(), info(), info().etag)).toBe(true);
    expect(copyMatchesSource(info(), info({ size: 9 }), info().etag)).toBe(false);
    expect(copyMatchesSource(info(), info({ metadata: { sha256: 'b'.repeat(64) } }), info().etag)).toBe(
      false,
    );
    expect(copyMatchesSource(info(), info({ metadata: {} }), info().etag)).toBe(false);
    expect(copyMatchesSource(info(), info({ etag: md5 }), md5)).toBe(false);
    expect(copyMatchesSource(info(), info({ etag: md5 }), '')).toBe(false);
    // Without a recorded hash on the source, size and ETag are all there is.
    expect(copyMatchesSource(info({ metadata: {} }), info({ metadata: {} }), info().etag)).toBe(true);
  });
});

describe('S3 driver wire format (what the proven client configuration must send)', () => {
  it('sends plain signed bodies: no checksum headers, no aws-chunked framing, no Expect, path style', async () => {
    const s3 = await startMemoryS3({ bucket: 'jaa-wire', accessKeyId: 'wire-access-key' });
    const storage = new S3ObjectStorage(s3.config);
    try {
      const big = randomBytes(2 * 1024 * 1024 + 17);
      const key = cvObjectKey('quarantine', randomUUID(), randomUUID(), 'pdf');
      await storage.put(key, big, { contentType: 'application/pdf' });
      await storage.put(`${key}.stream`, Readable.from([big]), {
        contentType: 'application/pdf',
        contentLength: big.length,
      });
      const [bufferPut, streamPut] = s3.requests.filter((request) => request.method === 'PUT');
      expect(bufferPut?.url.startsWith('/jaa-wire/quarantine/')).toBe(true);
      expect(bufferPut?.headers['x-amz-content-sha256']).toBe(sha256(big));
      expect(streamPut?.headers['x-amz-content-sha256']).toBe('UNSIGNED-PAYLOAD');
      for (const request of [bufferPut, streamPut]) {
        expect(request?.headers['content-length']).toBe(String(big.length));
        expect(request?.rawBody.length).toBe(big.length);
        expect(request?.headers['x-amz-sdk-checksum-algorithm']).toBeUndefined();
        expect(request?.headers['x-amz-checksum-crc32']).toBeUndefined();
        expect(request?.headers['content-encoding']).toBeUndefined();
        expect(request?.headers['expect']).toBeUndefined();
        expect(request?.headers['x-amz-acl']).toBeUndefined();
      }
      const got = await storage.get(key);
      await readAll(got!.body);
      expect(s3.requests.at(-1)?.headers['x-amz-checksum-mode']).toBeUndefined();
      const url = await storage.presignGet(key, { expiresInSeconds: 30 });
      expect(url).not.toContain('x-amz-checksum');
      expect(url).toContain('X-Amz-Expires=30');
    } finally {
      await storage.close();
      await s3.close();
    }
  });

  it('keeps a missing bucket a hard error and refuses foreign credentials', async () => {
    const s3 = await startMemoryS3({ bucket: 'jaa-present' });
    const missingBucket = new S3ObjectStorage({ ...s3.config, bucket: 'jaa-absent' });
    const wrongKey = new S3ObjectStorage({ ...s3.config, accessKeyId: 'someone-else' }, { maxAttempts: 1 });
    try {
      await expect(missingBucket.get('clean/x')).rejects.toMatchObject({ name: 'NoSuchBucket' });
      await expect(wrongKey.head('clean/x')).rejects.toMatchObject({ $metadata: { httpStatusCode: 403 } });
      await missingBucket.ensureBucket();
      expect(s3.buckets.has('jaa-absent')).toBe(true);
      expect(await missingBucket.get('clean/x')).toBeNull();
    } finally {
      await missingBucket.close();
      await wrongKey.close();
      await s3.close();
    }
  });

  it('rejects an anonymous request and an expired presigned link', async () => {
    let now = Date.UTC(2026, 0, 15, 9, 0, 0);
    const s3 = await startMemoryS3({ clock: { now: () => new Date(now) } });
    const storage = new S3ObjectStorage(s3.config);
    try {
      const key = cvObjectKey('clean', randomUUID(), randomUUID(), 'pdf');
      await storage.put(key, Buffer.from('%PDF-1.7'), { contentType: 'application/pdf' });
      const anonymous = await fetch(`${s3.endpoint}/${s3.config.bucket}/${key}`);
      expect(anonymous.status).toBe(403);
      await anonymous.arrayBuffer();
      const url = await storage.presignGet(key, { expiresInSeconds: 60 });
      // The SDK signs with the real wall clock; move the server's clock far past the expiry.
      now = Date.now() + 3_600_000;
      const expired = await fetch(url);
      expect(expired.status).toBe(403);
      await expired.arrayBuffer();
    } finally {
      await storage.close();
      await s3.close();
    }
  });
});

describe('createObjectStorage', () => {
  it('builds the driver the configuration names', async () => {
    const memory = createObjectStorage({ driver: 'memory', bucket: 'jaa-cv' });
    expect(memory).toBeInstanceOf(MemoryObjectStorage);
    const s3 = createObjectStorage({
      storage: {
        driver: 's3',
        endpoint: 'http://127.0.0.1:9',
        region: 'us-east-1',
        bucket: 'jaa-cv',
        accessKeyId: 'test-access-key',
        secretAccessKey: 'test-secret-key',
        forcePathStyle: true,
      },
    });
    expect(s3).toBeInstanceOf(S3ObjectStorage);
    await s3.close();
  });
});

describe('cvObjectKey', () => {
  const userId = '0b6f6a52-6a1f-4a5e-9d7e-3f3c1a2b4c5d';
  const assetId = '9a8b7c6d-5e4f-4321-8abc-def012345678';

  it('builds quarantine and clean keys from UUIDs and the sniffed extension only', () => {
    expect(cvObjectKey('quarantine', userId, assetId, 'pdf')).toBe(
      `quarantine/${userId}/${assetId}/original.pdf`,
    );
    expect(cvObjectKey('clean', userId, assetId, 'docx')).toBe(`clean/${userId}/${assetId}/original.docx`);
    expect(cvObjectPrefix('clean', userId)).toBe(`clean/${userId}/`);
  });

  it('rejects anything that is not a lower-case UUID, a known stage or a known extension', () => {
    const bad: [string, string, string, string][] = [
      ['quarantine', '../../etc', assetId, 'pdf'],
      ['quarantine', userId.toUpperCase(), assetId, 'pdf'],
      ['quarantine', userId, `${assetId}/x`, 'pdf'],
      ['quarantine', userId, 'cv.pdf', 'pdf'],
      ['clean', userId, assetId, 'exe'],
      ['clean', userId, assetId, 'pdf/../x'],
      ['public', userId, assetId, 'pdf'],
      ['clean', '', assetId, 'pdf'],
    ];
    for (const [stage, user, asset, ext] of bad) {
      expect(() => cvObjectKey(stage as 'clean', user, asset, ext as 'pdf')).toThrow(StorageError);
    }
    expect(() => cvObjectPrefix('clean', '*')).toThrow(StorageError);
  });

  it('builds a legal Content-Disposition from any file name', () => {
    const value = contentDisposition('Asha "V" Résumé\r\n.pdf');
    expect(value).toBe(
      `attachment; filename="Asha _V_ R_sum___.pdf"; filename*=UTF-8''Asha%20%22V%22%20R%C3%A9sum%C3%A9__.pdf`,
    );
    expect(() => new Headers({ 'content-disposition': value })).not.toThrow();
    expect(contentDisposition('')).toContain('filename="download"');
  });
});
