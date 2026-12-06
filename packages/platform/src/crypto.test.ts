import { describe, expect, it } from 'vitest';

import { FakeClock, systemClock } from './clock';
import {
  canonicalJson,
  constantTimeEqual,
  pkceChallenge,
  randomId,
  randomToken,
  sha256Base64Url,
  sha256Hex,
  stableHash,
} from './crypto';

describe('crypto', () => {
  it('derives the PKCE S256 challenge of RFC 7636 appendix B', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });

  it('hashes strings and bytes identically', () => {
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(sha256Hex('abc')).toBe(expected);
    expect(sha256Hex(Buffer.from('abc'))).toBe(expected);
    expect(sha256Base64Url('abc')).toBe(Buffer.from(expected, 'hex').toString('base64url'));
  });

  it('generates prefixed base64url tokens with 256 bits by default', () => {
    const token = randomToken('jaa_at_');
    expect(token).toMatch(/^jaa_at_[A-Za-z0-9_-]{43}$/);
    expect(randomToken('jaa_at_')).not.toBe(token);
    expect(randomToken('x_', 16)).toMatch(/^x_[A-Za-z0-9_-]{22}$/);
    expect(() => randomToken('x_', 8)).toThrow(RangeError);
  });

  it('compares secrets in constant time without throwing on different lengths', () => {
    expect(constantTimeEqual('correct horse', 'correct horse')).toBe(true);
    expect(constantTimeEqual('correct horse', 'correct horsf')).toBe(false);
    expect(constantTimeEqual('short', 'a much longer value')).toBe(false);
    expect(constantTimeEqual('', '')).toBe(true);
  });

  it('returns UUIDs from randomId', () => {
    expect(randomId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('makes stableHash independent of key order at every level', () => {
    const a = { b: 1, a: { y: [1, { q: 1, p: 2 }], x: 'x' }, c: null };
    const b = { c: null, a: { x: 'x', y: [1, { p: 2, q: 1 }] }, b: 1 };
    expect(stableHash(a)).toBe(stableHash(b));
    expect(stableHash(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(stableHash({ a: [1, 2] })).not.toBe(stableHash({ a: [2, 1] }));
    expect(stableHash({ a: 1 })).not.toBe(stableHash({ a: '1' }));
  });

  it('writes canonical JSON like JSON.stringify apart from key order', () => {
    expect(
      canonicalJson({ b: undefined, a: new Date('2026-01-02T03:04:05.000Z'), c: [undefined, NaN] }),
    ).toBe('{"a":"2026-01-02T03:04:05.000Z","c":[null,null]}');
    expect(canonicalJson(undefined)).toBe('null');
    const loop: Record<string, unknown> = {};
    loop['self'] = loop;
    expect(() => canonicalJson(loop)).toThrow(TypeError);
    expect(() => canonicalJson({ n: 1n })).toThrow(TypeError);
  });
});

describe('clock', () => {
  it('FakeClock only moves when told to', () => {
    const clock = new FakeClock('2026-03-01T00:00:00.000Z');
    expect(clock.now().toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(clock.advance(90_000).toISOString()).toBe('2026-03-01T00:01:30.000Z');
    clock.set(new Date('2027-01-01T00:00:00.000Z'));
    expect(clock.now().getUTCFullYear()).toBe(2027);
    const first = clock.now();
    first.setUTCFullYear(1999);
    expect(clock.now().getUTCFullYear()).toBe(2027);
    expect(() => clock.advance(-1)).toThrow(RangeError);
    expect(() => new FakeClock('not a date')).toThrow(RangeError);
  });

  it('systemClock returns the current time', () => {
    expect(Math.abs(systemClock.now().getTime() - Date.now())).toBeLessThan(5_000);
  });
});
