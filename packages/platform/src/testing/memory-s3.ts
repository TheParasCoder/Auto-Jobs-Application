// Minimal in-process S3-compatible server for hermetic tests (no Docker). Path-style only: /{bucket}/{key}.
// Signatures are NOT verified, but every request must carry SigV4 material (Authorization header or
// X-Amz-Signature query), presigned URLs expire, and the checksums the SDK may send are checked, so
// client configuration mistakes surface locally exactly as they would against a real server.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { crc32 } from 'node:zlib';

import type { Clock } from '../clock';
import { systemClock } from '../clock';
import type { ObjectStorage } from '../storage/port';
import { S3ObjectStorage } from '../storage/s3';
import type { S3StorageConfig } from '../storage/s3';

export interface MemoryS3Object {
  body: Buffer;
  /** Quoted lower-case hex MD5, exactly like S3 for single-part uploads. */
  etag: string;
  lastModified: Date;
  /** content-type, content-disposition, cache-control, x-amz-meta-* */
  headers: Record<string, string>;
}

export interface MemoryS3Request {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  /** Bytes as received (still aws-chunked framed when a client streams with a trailer checksum). */
  rawBody: Buffer;
}

export interface MemoryS3Options {
  /** Created up front. Default: a fresh `jaa-test-<12 hex>` name. */
  bucket?: string;
  /** When set, requests signed with any other access key are refused (403), as a real server would. */
  accessKeyId?: string;
  secretAccessKey?: string;
  /** Default 0 = random free port. */
  port?: number;
  /** Clock for Last-Modified and presigned-URL expiry. */
  clock?: Clock;
  /** Default true; false imitates a server that does not understand aws-chunked bodies. */
  decodeAwsChunked?: boolean;
}

export interface MemoryS3 {
  /** http://127.0.0.1:<port> */
  readonly endpoint: string;
  /** Ready to pass to `new S3ObjectStorage(config)`. */
  readonly config: S3StorageConfig;
  readonly buckets: Map<string, Map<string, MemoryS3Object>>;
  readonly requests: MemoryS3Request[];
  close(): Promise<void>;
}

interface S3Failure {
  status?: number;
  code?: string;
  message?: string;
}

function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

const xml = (s: string): string => s.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));
// S3 timestamps have one-second resolution.
const seconds = (ms: number): Date => new Date(Math.floor(ms / 1000) * 1000);
const KEPT = /^(content-type|content-disposition|content-language|cache-control|expires|x-amz-meta-.+)$/;

function keptHeaders(h: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = { 'content-type': 'binary/octet-stream' };
  for (const [k, v] of Object.entries(h)) if (KEPT.test(k)) out[k] = one(v);
  return out;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req
      .on('data', (c: Buffer) => chunks.push(c))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject);
  });
}

/** `<hex>[;chunk-signature=..]\r\n<data>\r\n` ... `0\r\n`, then `name:value\r\n` trailers, then `\r\n`. */
export function decodeAwsChunked(raw: Buffer): { body: Buffer; trailers: Record<string, string> } {
  const parts: Buffer[] = [];
  let pos = 0;
  for (;;) {
    const eol = raw.indexOf('\r\n', pos);
    const size =
      eol < 0 ? Number.NaN : Number.parseInt(raw.toString('latin1', pos, eol).split(';')[0] ?? '', 16);
    if (Number.isNaN(size) || eol + 2 + size > raw.length) {
      fail(400, 'IncompleteBody', 'Malformed aws-chunked body');
    }
    pos = eol + 2;
    if (size === 0) break;
    parts.push(raw.subarray(pos, pos + size));
    pos += size + 2;
  }
  const trailers: Record<string, string> = {};
  for (const line of raw.toString('latin1', pos).split('\r\n')) {
    const i = line.indexOf(':');
    if (i > 0) trailers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { body: Buffer.concat(parts), trailers };
}

function requireAuth(req: IncomingMessage, q: URLSearchParams, now: number, accessKeyId?: string): void {
  const header = one(req.headers.authorization);
  if (header.startsWith('AWS4-HMAC-SHA256 ')) {
    const credential = /Credential=([^/,\s]+)\//.exec(header)?.[1];
    if (accessKeyId !== undefined && credential !== accessKeyId) {
      fail(403, 'InvalidAccessKeyId', 'The AWS Access Key Id you provided does not exist in our records.');
    }
    return;
  }
  const d = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(q.get('X-Amz-Date') ?? '');
  if (!q.get('X-Amz-Signature') || !d) fail(403, 'AccessDenied', 'Access Denied');
  if (accessKeyId !== undefined && (q.get('X-Amz-Credential') ?? '').split('/')[0] !== accessKeyId) {
    fail(403, 'InvalidAccessKeyId', 'The AWS Access Key Id you provided does not exist in our records.');
  }
  const [y = 0, mo = 1, day = 1, h = 0, mi = 0, s = 0] = d.slice(1).map(Number);
  if (now > Date.UTC(y, mo - 1, day, h, mi, s) + Number(q.get('X-Amz-Expires') ?? 0) * 1000) {
    fail(403, 'AccessDenied', 'Request has expired');
  }
  // A presigned URL carries would-be headers as query parameters (the SDK "hoists" them).
  for (const [k, v] of q) if (/^x-amz-(checksum-|sdk-checksum)/i.test(k)) req.headers[k.toLowerCase()] ??= v;
}

function putObject(h: IncomingHttpHeaders, raw: Buffer, decodeChunked: boolean, now: number): MemoryS3Object {
  if (h['content-length'] === undefined && h['x-amz-decoded-content-length'] === undefined) {
    fail(411, 'MissingContentLength', 'You must provide the Content-Length HTTP header.');
  }
  const sha = one(h['x-amz-content-sha256']);
  let body = raw;
  let trailers: Record<string, string> = {};
  if ((sha.startsWith('STREAMING-') || /aws-chunked/i.test(one(h['content-encoding']))) && decodeChunked) {
    ({ body, trailers } = decodeAwsChunked(raw));
    if (Number(h['x-amz-decoded-content-length']) !== body.length) {
      fail(400, 'IncompleteBody', 'x-amz-decoded-content-length does not match the decoded body');
    }
  } else if (/^[0-9a-f]{64}$/.test(sha) && sha !== createHash('sha256').update(body).digest('hex')) {
    fail(
      400,
      'XAmzContentSHA256Mismatch',
      "The provided 'x-amz-content-sha256' header does not match what was computed.",
    );
  }
  const md5 = createHash('md5').update(body).digest();
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const sentCrc = one(h['x-amz-checksum-crc32']) || trailers['x-amz-checksum-crc32'];
  if (
    (sentCrc && sentCrc !== crc.toString('base64')) ||
    (h['content-md5'] && h['content-md5'] !== md5.toString('base64'))
  ) {
    fail(
      400,
      'BadDigest',
      'The Content-MD5 or checksum value that you specified did not match what the server received.',
    );
  }
  return { body, etag: `"${md5.toString('hex')}"`, lastModified: seconds(now), headers: keptHeaders(h) };
}

function sendObject(
  req: IncomingMessage,
  res: ServerResponse,
  q: URLSearchParams,
  obj: MemoryS3Object,
): void {
  const size = obj.body.length;
  const headers: OutgoingHttpHeaders = {
    ...obj.headers,
    etag: obj.etag,
    'last-modified': obj.lastModified.toUTCString(),
    'accept-ranges': 'bytes',
  };
  for (const name of ['content-type', 'content-disposition', 'cache-control']) {
    if (q.has(`response-${name}`)) headers[name] = q.get(`response-${name}`) ?? '';
  }
  let start = 0;
  let end = size - 1;
  const r = /^bytes=(\d*)-(\d*)$/.exec(one(req.headers.range));
  if (r && (r[1] || r[2])) {
    if (r[1]) {
      start = Number(r[1]);
      if (r[2]) end = Math.min(end, Number(r[2]));
    } else {
      start = Math.max(0, size - Number(r[2]));
    }
    if (start > end) fail(416, 'InvalidRange', 'The requested range is not satisfiable');
    headers['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['content-length'] = end - start + 1;
  res.writeHead(headers['content-range'] ? 206 : 200, headers);
  res.end(req.method === 'HEAD' ? undefined : obj.body.subarray(start, end + 1));
}

function reply(res: ServerResponse, status: number, body = '', headers: OutgoingHttpHeaders = {}): void {
  const payload = body && `<?xml version="1.0" encoding="UTF-8"?>\n${body}`;
  const length: OutgoingHttpHeaders = status === 204 ? {} : { 'content-length': Buffer.byteLength(payload) };
  res.writeHead(status, { ...length, ...(payload ? { 'content-type': 'application/xml' } : {}), ...headers });
  // node:http drops the payload by itself for HEAD responses.
  res.end(payload);
}

/**
 * Starts the in-process S3 double on 127.0.0.1 so the real S3 storage driver is exercised without Docker.
 * Supports: HEAD/PUT bucket, ListObjectsV2 by prefix, PUT/GET/HEAD/DELETE/COPY object, range reads, presigned GET.
 */
export async function startMemoryS3(options: MemoryS3Options = {}): Promise<MemoryS3> {
  const bucketName = options.bucket ?? `jaa-test-${randomBytes(6).toString('hex')}`;
  const accessKeyId = options.accessKeyId ?? 'test-access-key';
  const buckets = new Map<string, Map<string, MemoryS3Object>>([[bucketName, new Map()]]);
  const requests: MemoryS3Request[] = [];
  const clock = options.clock ?? systemClock;
  const nowMs = (): number => clock.now().getTime();
  const decodeChunked = options.decodeAwsChunked !== false;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://s3.test');
    const q = url.searchParams;
    const [bucket = '', ...rest] = url.pathname.slice(1).split('/').map(decodeURIComponent);
    const key = rest.join('/');
    // node:http has already answered `Expect: 100-continue` for us.
    const raw = await readBody(req);
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, rawBody: raw });
    requireAuth(req, q, nowMs(), accessKeyId);
    const objects = buckets.get(bucket);
    if (key === '' && req.method === 'PUT') {
      if (objects) {
        fail(
          409,
          'BucketAlreadyOwnedByYou',
          'Your previous request to create the named bucket succeeded and you already own it.',
        );
      }
      buckets.set(bucket, new Map());
      return reply(res, 200, '', { location: `/${bucket}` });
    }
    if (!objects) fail(404, 'NoSuchBucket', 'The specified bucket does not exist');
    if (key === '' && req.method === 'HEAD')
      return reply(res, 200, '', { 'x-amz-bucket-region': 'us-east-1' });
    if (key === '' && req.method === 'GET' && q.get('list-type') === '2') {
      const prefix = q.get('prefix') ?? '';
      const items = [...objects]
        .filter(([k]) => k.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(
          ([k, o]) =>
            `<Contents><Key>${xml(k)}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><ETag>${xml(o.etag)}</ETag><Size>${o.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`,
        );
      return reply(
        res,
        200,
        `<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${xml(bucket)}</Name><Prefix>${xml(prefix)}</Prefix><KeyCount>${items.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${items.join('')}</ListBucketResult>`,
      );
    }
    if (key === '')
      fail(501, 'NotImplemented', 'This bucket operation is not implemented by the test double');
    if (req.method === 'PUT' && req.headers['x-amz-copy-source'] !== undefined) {
      const [srcBucket = '', ...srcRest] = decodeURIComponent(one(req.headers['x-amz-copy-source']))
        .replace(/^\//, '')
        .split('/');
      const src = buckets.get(srcBucket)?.get(srcRest.join('/'));
      if (!src) fail(404, 'NoSuchKey', 'The specified key does not exist.');
      const replace = one(req.headers['x-amz-metadata-directive']) === 'REPLACE';
      const copy: MemoryS3Object = {
        ...src,
        lastModified: seconds(nowMs()),
        headers: replace ? keptHeaders(req.headers) : { ...src.headers },
      };
      objects.set(key, copy);
      return reply(
        res,
        200,
        `<CopyObjectResult><LastModified>${copy.lastModified.toISOString()}</LastModified><ETag>${xml(copy.etag)}</ETag></CopyObjectResult>`,
      );
    }
    if (req.method === 'PUT') {
      const stored = putObject(req.headers, raw, decodeChunked, nowMs());
      objects.set(key, stored);
      return reply(res, 200, '', { etag: stored.etag });
    }
    if (req.method === 'DELETE') {
      // S3 answers 204 whether or not the key existed.
      objects.delete(key);
      return reply(res, 204);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      fail(405, 'MethodNotAllowed', 'The specified method is not allowed against this resource.');
    }
    const obj = objects.get(key);
    if (!obj) fail(404, 'NoSuchKey', 'The specified key does not exist.');
    sendObject(req, res, q, obj);
  }

  const server = createServer((req, res) => {
    const requestId = randomUUID().replaceAll('-', '').toUpperCase();
    res.setHeader('x-amz-request-id', requestId);
    handle(req, res).catch((err: S3Failure) => {
      if (res.headersSent) return void res.destroy();
      reply(
        res,
        err.status ?? 500,
        `<Error><Code>${xml(err.code ?? 'InternalError')}</Code><Message>${xml(err.message ?? '')}</Message><Resource>${xml(req.url ?? '')}</Resource><RequestId>${requestId}</RequestId></Error>`,
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    endpoint,
    config: {
      endpoint,
      region: 'us-east-1',
      bucket: bucketName,
      accessKeyId,
      secretAccessKey: options.secretAccessKey ?? 'test-secret-key',
      forcePathStyle: true,
    },
    buckets,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((e) => (e ? reject(e) : resolve()));
        // The SDK keeps sockets alive; without this close() waits for them.
        server.closeAllConnections();
      }),
  };
}

export interface TestObjectStorage {
  storage: ObjectStorage;
  config: S3StorageConfig;
  backend: 'memory-s3' | 'external';
  /** Deletes every object written, closes the client and stops the double. */
  stop(): Promise<void>;
}

/**
 * The real S3 driver against a real S3-compatible server when TEST_S3_ENDPOINT is set (CI), otherwise
 * against the in-process double. Each call gets its own bucket, so test files can run in parallel.
 */
export async function startTestObjectStorage(
  env: Record<string, string | undefined> = process.env,
): Promise<TestObjectStorage> {
  const external = env['TEST_S3_ENDPOINT'];
  const bucket = `jaa-test-${randomBytes(6).toString('hex')}`;
  const double = external ? undefined : await startMemoryS3({ bucket });
  const config: S3StorageConfig = double?.config ?? {
    endpoint: external ?? '',
    region: env['TEST_S3_REGION'] ?? 'us-east-1',
    bucket,
    accessKeyId: env['TEST_S3_ACCESS_KEY_ID'] ?? 'test-access-key',
    secretAccessKey: env['TEST_S3_SECRET_ACCESS_KEY'] ?? 'test-secret-key',
    forcePathStyle: true,
  };
  const storage = new S3ObjectStorage(config);
  await storage.ensureBucket();
  return {
    storage,
    config,
    backend: double ? 'memory-s3' : 'external',
    async stop() {
      for (const key of await storage.listAll()) await storage.delete(key);
      await storage.close();
      await double?.close();
    },
  };
}
