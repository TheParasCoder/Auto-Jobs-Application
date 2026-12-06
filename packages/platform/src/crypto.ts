import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

type Bytes = string | Uint8Array;

function sha256(input: Bytes) {
  const hash = createHash('sha256');
  if (typeof input === 'string') hash.update(input, 'utf8');
  else hash.update(input);
  return hash;
}

export function sha256Hex(input: Bytes): string {
  return sha256(input).digest('hex');
}

export function sha256Base64Url(input: Bytes): string {
  return sha256(input).digest('base64url');
}

/**
 * Opaque secret: `<prefix><base64url of `bytes` random bytes>`. 32 bytes = 256 bits, so only the
 * SHA-256 of a token needs to be stored (no slow hash, no pepper).
 */
export function randomToken(prefix: string, bytes = 32): string {
  if (!Number.isInteger(bytes) || bytes < 16) throw new RangeError('randomToken needs at least 16 bytes');
  return `${prefix}${randomBytes(bytes).toString('base64url')}`;
}

/** RFC 7636 S256: BASE64URL(SHA256(ASCII(code_verifier))). */
export function pkceChallenge(verifier: string): string {
  return sha256Base64Url(verifier);
}

/**
 * Compares two secrets without leaking where they differ. Both sides are hashed first so the
 * buffers always have equal length (timingSafeEqual throws otherwise).
 */
export function constantTimeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a).digest(), sha256(b).digest());
}

/** A random UUID (v4). */
export function randomId(): string {
  return randomUUID();
}

/**
 * JSON with object keys sorted at every level, so equal values always produce equal text.
 * Follows JSON.stringify for everything else (undefined properties are dropped, Dates become ISO strings).
 */
export function canonicalJson(value: unknown): string {
  return canonical(value, new Set()) ?? 'null';
}

function canonical(value: unknown, seen: Set<object>): string | undefined {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      return Number.isFinite(value) ? JSON.stringify(value) : 'null';
    case 'bigint':
      throw new TypeError('canonicalJson cannot serialise a bigint');
    case 'undefined':
    case 'function':
    case 'symbol':
      return undefined;
    case 'object':
      break;
  }
  const maybeJson = value as { toJSON?: unknown };
  if (typeof maybeJson.toJSON === 'function') {
    return canonical((maybeJson.toJSON as () => unknown).call(value), seen);
  }
  if (seen.has(value)) throw new TypeError('canonicalJson cannot serialise a circular structure');
  seen.add(value);
  let out: string;
  if (Array.isArray(value)) {
    out = `[${value.map((item) => canonical(item, seen) ?? 'null').join(',')}]`;
  } else {
    const record = value as Record<string, unknown>;
    const parts: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const text = canonical(record[key], seen);
      if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
    }
    out = `{${parts.join(',')}}`;
  }
  seen.delete(value);
  return out;
}

/** SHA-256 (hex) of the canonical JSON of `value`: independent of object key order. */
export function stableHash(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}
