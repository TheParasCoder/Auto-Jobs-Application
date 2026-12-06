// Regression tests for the independent review of this package (finding 6): the URL rules must be
// importable by the production extension, whose build fails when an emitted file contains a
// loopback host or the fixture provider id.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import * as browserEntry from '../url-safety';

import { assessPublicUrl, assessUrl, isSafePublicUrl, isSafeUrl } from './index';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The strings apps/extension/scripts/verify-artifact.ts refuses in a production artifact.
const FORBIDDEN = ['localhost', '127.0.0.1', 'sample_employer'];

/** Every source file reachable from `entry` through relative imports and re-exports. */
function moduleGraph(entry: string): Map<string, string> {
  const seen = new Map<string, string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    const source = readFileSync(file, 'utf8');
    seen.set(file, source);
    for (const match of source.matchAll(/(?:from|import)\s+'(\.{1,2}\/[^']+)'/g)) {
      const target = resolve(dirname(file), match[1] ?? '');
      visit(target.endsWith('.ts') ? target : `${target}.ts`);
    }
  };
  visit(entry);
  return seen;
}

describe('@jaa/domain/url-safety (the browser entry)', () => {
  const graph = moduleGraph(resolve(SRC, 'url-safety.ts'));

  it('reaches neither the loopback module nor the policy module', () => {
    const files = [...graph.keys()].map((file) => file.replace(/\\/g, '/'));
    expect(files.some((file) => file.endsWith('/url/assess-core.ts'))).toBe(true);
    expect(files.filter((file) => /\/url\/(?:loopback|assess)\.ts$|\/policy\//.test(file))).toEqual([]);
  });

  it('contains none of the strings the production artifact scan forbids, comments included', () => {
    for (const [file, source] of graph) {
      for (const text of FORBIDDEN) expect(source.includes(text), `${text} in ${file}`).toBe(false);
    }
  });

  it('exports the same check the server uses', () => {
    expect(browserEntry.assessPublicUrl).toBe(assessPublicUrl);
    expect(typeof browserEntry.canonicalizeUrl).toBe('function');
    expect(typeof browserEntry.describeUrlRejection).toBe('function');
  });
});

describe('assessPublicUrl', () => {
  const loopbackName = ['local', 'host'].join('');
  const loopbackAddress = [127, 0, 0, 1].join('.');

  it.each([
    'https://example.com/jobs/1',
    'https://boards.greenhouse.io/acme/jobs/4001?gh_jid=4001',
    'HTTPS://Example.COM/a',
    'https://xn--mnchen-3ya.example/jobs',
  ])('gives the same verdict as assessUrl for %s', (link) => {
    expect(assessPublicUrl(link)).toEqual(assessUrl(link));
    expect(isSafePublicUrl(link)).toBe(isSafeUrl(link));
  });

  it.each([
    ['javascript:alert(1)', 'scheme_not_allowed'],
    ['http://example.com/', 'scheme_not_allowed'],
    ['https://user:pw@example.com/', 'credentials'],
    ['https://10.0.0.1/', 'ip_literal'],
    ['https://2130706433/', 'ip_literal'],
    ['https://intranet/', 'single_label_host'],
    ['https://printer.local/', 'reserved_host'],
    ['https://db.internal/', 'reserved_host'],
    ['https://example.com:8443/', 'port_not_allowed'],
    ['https://exa mple.com/', 'control_characters'],
  ] as const)('rejects %s as %s, like assessUrl', (link, reason) => {
    expect(assessPublicUrl(link)).toEqual({ ok: false, reason });
    expect(assessUrl(link)).toEqual({ ok: false, reason });
  });

  it('treats the loopback names as reserved without a flag to open them', () => {
    expect(assessPublicUrl(`https://${loopbackName}/`)).toEqual({ ok: false, reason: 'single_label_host' });
    expect(assessPublicUrl(`https://app.${loopbackName}/`)).toEqual({ ok: false, reason: 'reserved_host' });
    expect(assessPublicUrl(`http://${loopbackName}:8787/x`)).toEqual({
      ok: false,
      reason: 'scheme_not_allowed',
    });
    expect(assessPublicUrl(`http://${loopbackAddress}:8787/x`)).toEqual({
      ok: false,
      reason: 'scheme_not_allowed',
    });
    expect(assessPublicUrl(`https://${loopbackAddress}/`)).toEqual({ ok: false, reason: 'ip_literal' });
  });

  it('accepts plain http only for an origin the build lists, spelled exactly so', () => {
    const origin = `http://${loopbackAddress}:8787`;
    const options = { allowHttpOrigins: [origin] };
    const ok = assessPublicUrl(`${origin}/sample-employer/jobs/se-1001?x=1`, options);
    expect(ok).toMatchObject({ ok: true, hostname: loopbackAddress, idn: false });
    expect(assessPublicUrl(`${origin}`, options).ok).toBe(true);
    // Another port, another host, the numeric spelling of the same address, credentials.
    expect(assessPublicUrl(`http://${loopbackAddress}:9999/x`, options).ok).toBe(false);
    expect(assessPublicUrl(`http://${loopbackAddress}/x`, options).ok).toBe(false);
    expect(assessPublicUrl(`http://${loopbackName}:8787/x`, options).ok).toBe(false);
    expect(assessPublicUrl('http://2130706433:8787/x', options).ok).toBe(false);
    expect(assessPublicUrl(`http://user@${loopbackAddress}:8787/x`, options)).toEqual({
      ok: false,
      reason: 'credentials',
    });
    expect(assessPublicUrl('http://example.com/x', options).ok).toBe(false);
    // https links are judged as always.
    expect(assessPublicUrl('https://example.com/x', options).ok).toBe(true);
    expect(assessPublicUrl(`https://${loopbackAddress}:8787/x`, options).ok).toBe(false);
    // An entry that is not a bare http origin allows nothing.
    for (const bad of [
      'https://example.com',
      `${origin}/path`,
      'example.com',
      `http://a@${loopbackAddress}`,
    ]) {
      expect(assessPublicUrl('http://example.com/x', { allowHttpOrigins: [bad] }).ok).toBe(false);
      expect(assessPublicUrl(`${origin}/x`, { allowHttpOrigins: [bad] }).ok).toBe(false);
    }
  });

  it('assessUrl takes the same origin list next to its loopback flag', () => {
    const origin = 'http://api.dev.example:8080';
    expect(assessUrl(`${origin}/v1`, { allowHttpOrigins: [origin] }).ok).toBe(true);
    expect(assessUrl(`${origin}/v1`).ok).toBe(false);
    expect(assessUrl(`${origin}/v1`, { allowLoopbackHttp: true }).ok).toBe(false);
    expect(
      assessUrl(`http://${loopbackName}:3000/a`, { allowLoopbackHttp: true, allowHttpOrigins: [origin] }).ok,
    ).toBe(true);
  });
});
