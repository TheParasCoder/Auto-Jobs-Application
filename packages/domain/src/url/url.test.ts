import { describe, expect, it } from 'vitest';

import type { UrlRejectReason } from './index';
import {
  assessUrl,
  canonicalizeUrl,
  describeUrlRejection,
  hostOf,
  isSafeUrl,
  isTrackingParameter,
  sameHost,
  URL_REJECT_REASONS,
} from './index';

const chr = (code: number): string => String.fromCodePoint(code);
const fullWidthDigits = (text: string): string => text.replace(/\d/g, (d) => chr(0xff10 + Number(d)));
const CYRILLIC_A = chr(0x430);

describe('assessUrl: accepted links', () => {
  it.each<[string, string, string]>([
    ['https://example.com', 'https://example.com/', 'example.com'],
    ['https://example.com/', 'https://example.com/', 'example.com'],
    ['HTTPS://Example.COM/Jobs/123?x=1#apply', 'https://example.com/Jobs/123?x=1#apply', 'example.com'],
    ['https://example.com:443/jobs', 'https://example.com/jobs', 'example.com'],
    ['  https://example.com/jobs  ', 'https://example.com/jobs', 'example.com'],
    [
      'https://boards.greenhouse.io/acme/jobs/4012345',
      'https://boards.greenhouse.io/acme/jobs/4012345',
      'boards.greenhouse.io',
    ],
    [
      'https://careers.acme-networks.example/apply?job=17',
      'https://careers.acme-networks.example/apply?job=17',
      'careers.acme-networks.example',
    ],
    ['https://jobs.fixture.invalid/x', 'https://jobs.fixture.invalid/x', 'jobs.fixture.invalid'],
    ['https://sub.domain.co.uk/a%20b', 'https://sub.domain.co.uk/a%20b', 'sub.domain.co.uk'],
    ['https://1password.com/careers', 'https://1password.com/careers', '1password.com'],
  ])('%j', (input, url, hostname) => {
    expect(assessUrl(input)).toMatchObject({ ok: true, url, hostname, idn: false });
  });

  it('returns a display string without the query', () => {
    const result = assessUrl('https://example.com/jobs/123?token=abc#frag');
    expect(result).toMatchObject({ ok: true, display: 'example.com/jobs/123?…' });
    expect(assessUrl('https://example.com/')).toMatchObject({ display: 'example.com' });
    const long = assessUrl(`https://example.com/${'a'.repeat(500)}`);
    expect(long.ok && long.display.length).toBeLessThanOrEqual(120);
  });

  it('returns internationalised hosts in punycode and flags them', () => {
    expect(assessUrl('https://bücher.example/katalog')).toEqual({
      ok: true,
      url: 'https://xn--bcher-kva.example/katalog',
      hostname: 'xn--bcher-kva.example',
      display: 'xn--bcher-kva.example/katalog',
      idn: true,
    });
    expect(assessUrl('https://xn--bcher-kva.example/')).toMatchObject({ ok: true, idn: true });
  });

  it('exposes a homograph host for what it is', () => {
    const spoof = assessUrl(`https://${CYRILLIC_A}pple.com/login`);
    expect(spoof).toMatchObject({ ok: true, hostname: 'xn--pple-43d.com', idn: true });
    expect(spoof.ok && spoof.display.startsWith('xn--pple-43d.com')).toBe(true);
    expect(assessUrl('https://apple.com/login')).toMatchObject({ ok: true, idn: false });
  });
});

describe('assessUrl: rejected links', () => {
  it.each<[string, UrlRejectReason]>([
    // not a URL at all
    ['', 'empty'],
    ['   ', 'empty'],
    ['example.com/jobs', 'unparsable'],
    ['//example.com/jobs', 'unparsable'],
    ['/jobs/123', 'unparsable'],
    ['https:example.com', 'unparsable'],
    ['https:/example.com', 'unparsable'],
    ['https://', 'invalid_host'],
    ['https:///example.com', 'invalid_host'],
    ['https://?x=1', 'invalid_host'],
    ['https://exa mple.com', 'control_characters'],
    ['https://example.123', 'unparsable'],
    // schemes
    ['javascript:alert(1)', 'scheme_not_allowed'],
    ['JaVaScRiPt:alert(document.cookie)', 'scheme_not_allowed'],
    ['javascript://example.com/%0Aalert(1)', 'scheme_not_allowed'],
    ['data:text/html,<script>alert(1)</script>', 'scheme_not_allowed'],
    ['data:text/html;base64,PHNjcmlwdD4=', 'scheme_not_allowed'],
    ['file:///etc/passwd', 'scheme_not_allowed'],
    ['file://C:/Windows/system32', 'scheme_not_allowed'],
    ['chrome://settings', 'scheme_not_allowed'],
    ['chrome-extension://abcdefghijklmnop/panel.html', 'scheme_not_allowed'],
    ['blob:https://example.com/5e2d', 'scheme_not_allowed'],
    ['ftp://example.com/file', 'scheme_not_allowed'],
    ['mailto:asha.verma@example.com', 'scheme_not_allowed'],
    ['tel:+971500000000', 'scheme_not_allowed'],
    ['ws://example.com', 'scheme_not_allowed'],
    ['view-source:https://example.com', 'scheme_not_allowed'],
    ['about:blank', 'scheme_not_allowed'],
    ['http://example.com/jobs', 'scheme_not_allowed'],
    ['http://localhost:8790/', 'scheme_not_allowed'],
    // credentials
    ['https://user:pass@example.com/', 'credentials'],
    ['https://user@example.com/', 'credentials'],
    ['https://@example.com/', 'credentials'],
    ['https://example.com@evil.example/', 'credentials'],
    ['https://example.com%40evil.example/', 'unparsable'],
    // IP literals in every spelling
    ['https://127.0.0.1/', 'ip_literal'],
    ['https://10.0.0.5/admin', 'ip_literal'],
    ['https://192.168.1.1/', 'ip_literal'],
    ['https://169.254.169.254/latest/meta-data/', 'ip_literal'],
    ['https://8.8.8.8/', 'ip_literal'],
    ['https://2130706433/', 'ip_literal'],
    ['https://0x7f000001/', 'ip_literal'],
    ['https://0x7f.0.0.1/', 'ip_literal'],
    ['https://0177.0.0.1/', 'ip_literal'],
    ['https://127.1/', 'ip_literal'],
    ['https://127.0.0.1./', 'ip_literal'],
    ['https://[::1]/', 'ip_literal'],
    ['https://[::ffff:127.0.0.1]/', 'ip_literal'],
    ['https://[fe80::1]/', 'ip_literal'],
    ['https://[2001:db8::1]:443/', 'ip_literal'],
    // local names
    ['https://localhost/', 'single_label_host'],
    ['https://intranet/', 'single_label_host'],
    ['https://router/', 'single_label_host'],
    ['https://printer.local/', 'reserved_host'],
    ['https://db.internal/', 'reserved_host'],
    ['https://metadata.google.internal/', 'reserved_host'],
    ['https://app.localhost/', 'reserved_host'],
    ['https://nas.home.arpa/', 'reserved_host'],
    ['https://PRINTER.LOCAL/', 'reserved_host'],
    ['https://example.com./', 'invalid_host'],
    ['https://localhost./', 'invalid_host'],
    // ports
    ['https://example.com:8443/', 'port_not_allowed'],
    ['https://example.com:80/', 'port_not_allowed'],
    ['https://example.com:444/', 'port_not_allowed'],
    ['https://example.com:99999/', 'unparsable'],
    // characters
    ['https://example.com/a\tb', 'control_characters'],
    ['https://example.com/\nfoo', 'control_characters'],
    ['https://exam\rple.com/', 'control_characters'],
    ['\thttps://example.com/', 'control_characters'],
    ['https:\\\\example.com\\jobs', 'backslash'],
    ['https://example.com\\@evil.example/', 'backslash'],
    ['https://example.com/a\\b', 'backslash'],
  ])('%j -> %s', (input, reason) => {
    expect(assessUrl(input)).toEqual({ ok: false, reason });
    expect(isSafeUrl(input)).toBe(false);
  });

  it.each<[string, number]>([
    ['NUL', 0x00],
    ['BEL', 0x07],
    ['ESC', 0x1b],
    ['DEL', 0x7f],
    ['C1 control', 0x85],
    ['no-break space', 0xa0],
    ['zero width space', 0x200b],
    ['left-to-right mark', 0x200e],
    ['right-to-left override', 0x202e],
    ['line separator', 0x2028],
    ['word joiner', 0x2060],
    ['byte order mark', 0xfeff],
    ['ideographic space', 0x3000],
  ])('rejects a %s anywhere in the link', (_name, code) => {
    expect(assessUrl(`https://example.com/a${chr(code)}b`)).toEqual({
      ok: false,
      reason: 'control_characters',
    });
    expect(assessUrl(`https://exam${chr(code)}ple.com/`)).toEqual({
      ok: false,
      reason: 'control_characters',
    });
  });

  it('rejects IP addresses written with full-width digits or ideographic dots', () => {
    expect(assessUrl(`https://${fullWidthDigits('127.0.0.1')}/`)).toEqual({
      ok: false,
      reason: 'ip_literal',
    });
    expect(assessUrl(`https://127${chr(0x3002)}0${chr(0x3002)}0${chr(0x3002)}1/`)).toEqual({
      ok: false,
      reason: 'ip_literal',
    });
    expect(assessUrl('https://%31%32%37.0.0.1/')).toEqual({ ok: false, reason: 'ip_literal' });
  });

  it('enforces the 2048 character limit', () => {
    const base = 'https://example.com/';
    expect(assessUrl(base + 'a'.repeat(2048 - base.length)).ok).toBe(true);
    expect(assessUrl(base + 'a'.repeat(2049 - base.length))).toEqual({ ok: false, reason: 'too_long' });
    // Percent-encoding can push a short input over the limit after normalisation.
    expect(assessUrl(base + 'é'.repeat(700))).toEqual({ ok: false, reason: 'too_long' });
  });

  it('rejects a non-string input instead of throwing', () => {
    expect(assessUrl(undefined as unknown as string)).toEqual({ ok: false, reason: 'unparsable' });
    expect(assessUrl(42 as unknown as string)).toEqual({ ok: false, reason: 'unparsable' });
  });

  it('has a sentence for every reason', () => {
    for (const reason of URL_REJECT_REASONS) expect(describeUrlRejection(reason).length).toBeGreaterThan(10);
  });
});

describe('assessUrl: loopback http for development', () => {
  const dev = { allowLoopbackHttp: true };

  it.each([
    ['http://127.0.0.1:8790/sample-employer/jobs/1', '127.0.0.1'],
    ['http://localhost:8790/feeds', 'localhost'],
    ['http://localhost/', 'localhost'],
    ['http://LOCALHOST:5173/', 'localhost'],
    ['http://127.0.0.1/', '127.0.0.1'],
  ])('accepts %j with the flag', (input, hostname) => {
    expect(assessUrl(input, dev)).toMatchObject({ ok: true, hostname, idn: false });
    expect(assessUrl(input)).toEqual({ ok: false, reason: 'scheme_not_allowed' });
  });

  it.each<[string, UrlRejectReason]>([
    ['http://example.com/', 'scheme_not_allowed'],
    ['http://localhost.evil.example/', 'scheme_not_allowed'],
    ['http://127.0.0.2/', 'scheme_not_allowed'],
    ['http://2130706433/', 'scheme_not_allowed'],
    ['http://0x7f.0.0.1/', 'scheme_not_allowed'],
    ['http://127.1/', 'scheme_not_allowed'],
    ['http://[::1]/', 'scheme_not_allowed'],
    ['http://192.168.1.10:8080/', 'scheme_not_allowed'],
    ['http://user:pw@localhost/', 'credentials'],
    ['http://localhost@evil.example/', 'credentials'],
    ['https://127.0.0.1/', 'ip_literal'],
    ['https://localhost/', 'single_label_host'],
    ['https://example.com:8443/', 'port_not_allowed'],
    ['ftp://localhost/', 'scheme_not_allowed'],
    ['javascript:alert(1)', 'scheme_not_allowed'],
  ])('still rejects %j with the flag (%s)', (input, reason) => {
    expect(assessUrl(input, dev)).toEqual({ ok: false, reason });
  });

  it('keeps accepting ordinary https links', () => {
    expect(assessUrl('https://example.com/jobs', dev).ok).toBe(true);
  });
});

describe('canonicalizeUrl', () => {
  it.each<[string, string]>([
    ['https://example.com', 'https://example.com'],
    ['https://example.com/', 'https://example.com'],
    ['HTTPS://Example.COM/Jobs/', 'https://example.com/Jobs'],
    ['https://example.com:443/jobs', 'https://example.com/jobs'],
    ['http://example.com:80/jobs', 'http://example.com/jobs'],
    ['https://example.com:8443/jobs', 'https://example.com:8443/jobs'],
    ['https://example.com/jobs/123#apply', 'https://example.com/jobs/123'],
    ['https://example.com/jobs/123/', 'https://example.com/jobs/123'],
    ['https://example.com/jobs/123///', 'https://example.com/jobs/123'],
    ['https://example.com/jobs?utm_source=x&utm_medium=y&utm_campaign=z', 'https://example.com/jobs'],
    ['https://boards.greenhouse.io/acme/jobs/1?gh_src=abc123', 'https://boards.greenhouse.io/acme/jobs/1'],
    [
      'https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=42&gh_src=x',
      'https://boards.greenhouse.io/embed/job_app?for=acme&gh_jid=42',
    ],
    [
      'https://jobs.lever.co/acme/abc-123?lever-source=LinkedIn&lever-origin=applied',
      'https://jobs.lever.co/acme/abc-123',
    ],
    [
      'https://jobs.lever.co/acme/abc-123/apply?lever-source[]=Indeed',
      'https://jobs.lever.co/acme/abc-123/apply',
    ],
    ['https://example.com/j?source=newsletter&ref=home&gclid=1&fbclid=2&msclkid=3', 'https://example.com/j'],
    ['https://example.com/j?UTM_Source=x&Ref=y', 'https://example.com/j'],
    ['https://example.com/j?b=2&a=1', 'https://example.com/j?a=1&b=2'],
    ['https://example.com/j?a=2&a=1&utm_term=q', 'https://example.com/j?a=1&a=2'],
    ['https://example.com/j?q=a%20b', 'https://example.com/j?q=a+b'],
    ['https://example.com/j?', 'https://example.com/j'],
    ['https://user:pw@example.com/j', 'https://example.com/j'],
    ['https://example.com./j', 'https://example.com/j'],
    ['  https://example.com/j  ', 'https://example.com/j'],
    ['https://bücher.example/Katalog/', 'https://xn--bcher-kva.example/Katalog'],
  ])('%j -> %j', (input, expected) => {
    expect(canonicalizeUrl(input)).toBe(expected);
  });

  it('is idempotent', () => {
    for (const input of [
      'https://Example.com/Jobs/?b=2&a=1&utm_source=x#top',
      'https://example.com/?q=a%20b',
      'http://example.com:8080/',
    ]) {
      const once = canonicalizeUrl(input);
      expect(once).not.toBeNull();
      expect(canonicalizeUrl(once!)).toBe(once);
    }
  });

  it.each<[string, string]>([
    ['https://example.com/jobs/123', 'https://EXAMPLE.com/jobs/123/?utm_source=linkedin#apply'],
    ['https://example.com/jobs?id=7&lang=en', 'https://example.com/jobs/?lang=en&gh_src=x&id=7'],
    ['https://example.com:443/a', 'https://example.com/a'],
  ])('treats %j and %j as the same posting', (a, b) => {
    expect(canonicalizeUrl(a)).toBe(canonicalizeUrl(b));
  });

  it.each<[string, string]>([
    ['https://example.com/jobs/123', 'https://example.com/jobs/124'],
    ['https://example.com/Jobs/123', 'https://example.com/jobs/123'],
    ['https://example.com/jobs?id=7', 'https://example.com/jobs?id=8'],
    ['https://example.com/jobs/123', 'http://example.com/jobs/123'],
    ['https://example.com/jobs/123', 'https://www.example.com/jobs/123'],
    ['https://a.example.com/jobs?gh_jid=1', 'https://a.example.com/jobs?gh_jid=2'],
  ])('keeps %j and %j apart', (a, b) => {
    expect(canonicalizeUrl(a)).not.toBe(canonicalizeUrl(b));
  });

  it.each(['', 'not a url', 'javascript:alert(1)', 'mailto:a@example.com', 'ftp://example.com/x', '/jobs/1'])(
    'returns null for %j',
    (input) => {
      expect(canonicalizeUrl(input)).toBeNull();
    },
  );

  it('knows tracking parameters by name', () => {
    expect(isTrackingParameter('utm_anything')).toBe(true);
    expect(isTrackingParameter('GH_SRC')).toBe(true);
    expect(isTrackingParameter('gh_jid')).toBe(false);
    expect(isTrackingParameter('id')).toBe(false);
  });
});

describe('hostOf / sameHost', () => {
  it.each<[string, string | null]>([
    ['https://Boards.Greenhouse.io/acme/jobs/1', 'boards.greenhouse.io'],
    ['http://localhost:8790/x', 'localhost'],
    ['https://example.com./', 'example.com'],
    ['https://bücher.example/', 'xn--bcher-kva.example'],
    ['mailto:a@example.com', null],
    ['javascript:alert(1)', null],
    ['nonsense', null],
    ['', null],
  ])('hostOf(%j) -> %j', (input, expected) => {
    expect(hostOf(input)).toBe(expected);
  });

  it('compares hosts, not whole URLs', () => {
    expect(sameHost('https://jobs.lever.co/acme/1', 'https://JOBS.lever.co/acme/1/apply')).toBe(true);
    expect(sameHost('https://jobs.lever.co/acme/1', 'https://careers.acme.example/apply')).toBe(false);
    expect(sameHost('nonsense', 'nonsense')).toBe(false);
  });
});
