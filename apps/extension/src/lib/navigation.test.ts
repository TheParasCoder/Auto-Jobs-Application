import { beforeEach, describe, expect, it } from 'vitest';
import { assessUrl } from '@jaa/domain';
import { installChromeMock, type ChromeMock } from '../../test/chrome-mock';
import { assessExternalUrl, openExternal } from './navigation';

let mock: ChromeMock;
beforeEach(() => {
  mock = installChromeMock();
});

const REFUSED: [string, string][] = [
  ['javascript:alert(1)', 'scheme_not_allowed'],
  ['JaVaScRiPt:alert(1)', 'scheme_not_allowed'],
  ['data:text/html,<script>alert(1)</script>', 'scheme_not_allowed'],
  ['file:///C:/Windows/system.ini', 'scheme_not_allowed'],
  ['chrome://settings', 'scheme_not_allowed'],
  ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html', 'scheme_not_allowed'],
  ['blob:https://jobs.example.com/1b9d6bcd', 'scheme_not_allowed'],
  ['ftp://jobs.example.com/file', 'scheme_not_allowed'],
  ['http://jobs.example.com/apply', 'scheme_not_allowed'],
  ['https://user:secret@jobs.example.com/apply', 'credentials_not_allowed'],
  ['https://jobs.example.com:8443/apply', 'port_not_allowed'],
  ['https://192.168.1.10/apply', 'host_not_allowed'],
  ['https://[::1]/apply', 'host_not_allowed'],
  ['https://2130706433/apply', 'host_not_allowed'],
  ['https://intranet/apply', 'host_not_allowed'],
  ['https://printer.local/apply', 'host_not_allowed'],
  ['https://db.internal/apply', 'host_not_allowed'],
  ['https://app.localhost/apply', 'host_not_allowed'],
  ['https://localhost/apply', 'host_not_allowed'],
  ['https:\\\\jobs.example.com\\apply', 'bad_characters'],
  ['https://jobs.example.com/a\nb', 'bad_characters'],
  ['https://jobs.example.com/a b', 'bad_characters'],
  // Names that only resolve inside a private network.
  ['https://jobs.corp/', 'host_not_allowed'],
  ['https://printer.lan/x', 'host_not_allowed'],
  ['https://portal.intranet/', 'host_not_allowed'],
  ['https://a.home.arpa/', 'host_not_allowed'],
  ['https://x.private/', 'host_not_allowed'],
  ['https://nas.home/', 'host_not_allowed'],
  ['https://never.invalid/', 'host_not_allowed'],
  // Spellings the URL parser forgives; a link must not rely on that.
  ['https:example.com', 'not_a_url'],
  ['https:///example.com/a', 'host_not_allowed'],
  ['https://example.com./', 'host_not_allowed'],
  ['https://0x7f.1/', 'host_not_allowed'],
  ['https://example.com.1/', 'not_a_url'],
  // Invisible and direction-changing characters (zero-width space, right-to-left override, soft hyphen).
  [`https://exam${String.fromCodePoint(0x200b)}ple.com/`, 'bad_characters'],
  [`https://example.com/${String.fromCodePoint(0x202e)}fdp.exe`, 'bad_characters'],
  [`https://exam${String.fromCodePoint(0xad)}ple.com/`, 'bad_characters'],
  [`https://example.com/${String.fromCodePoint(0xa0)}`, 'bad_characters'],
  ['/relative/path', 'not_a_url'],
  ['', 'not_a_url'],
  [`https://jobs.example.com/${'a'.repeat(2100)}`, 'too_long'],
];

describe('assessExternalUrl', () => {
  it.each(REFUSED)('refuses %s', (url, reason) => {
    expect(assessExternalUrl(url)).toEqual({ ok: false, reason });
  });

  it('accepts a plain https URL and reports the hostname to show', () => {
    expect(assessExternalUrl('https://boards.example.com/acme/jobs/123?gh_src=x#apply')).toEqual({
      ok: true,
      url: 'https://boards.example.com/acme/jobs/123?gh_src=x#apply',
      hostname: 'boards.example.com',
      idn: false,
    });
  });

  it('ignores plain spaces around a link, as the server does', () => {
    expect(assessExternalUrl('  https://jobs.example.com/apply ')).toMatchObject({
      ok: true,
      url: 'https://jobs.example.com/apply',
      hostname: 'jobs.example.com',
    });
  });

  it('shows internationalised host names in punycode', () => {
    expect(assessExternalUrl('https://bücher.example.com/jobs')).toMatchObject({
      ok: true,
      hostname: 'xn--bcher-kva.example.com',
      idn: true,
    });
  });

  it('accepts plain http only for the explicitly allowed development host', () => {
    const options = { httpHost: '127.0.0.1' };
    expect(assessExternalUrl('http://127.0.0.1:8790/apply/1', options)).toMatchObject({
      ok: true,
      hostname: '127.0.0.1:8790',
    });
    expect(assessExternalUrl('http://jobs.example.com/apply', options)).toMatchObject({ ok: false });
    // This build talks to an https API, so by default no http destination is acceptable.
    expect(assessExternalUrl('http://127.0.0.1:8790/apply/1')).toEqual({
      ok: false,
      reason: 'scheme_not_allowed',
    });
  });
});

describe('the panel guard and the server guard decide alike', () => {
  // One corpus through both: the panel's copy must never accept what the server's assessUrl refuses,
  // and must not refuse what the server stored. The one deliberate difference is the .invalid name
  // (never resolves; refused here, not listed by the server), which is left out.
  const ACCEPTED = [
    'https://boards.example.com/acme/jobs/123?gh_src=x#apply',
    'https://EXAMPLE.com/Path',
    'https://bücher.example.com/jobs',
    'https://xn--bcher-kva.example.com/',
    ' https://jobs.example.com/apply ',
    'https://jobs.example.com:443/apply',
    'https://a.b.c.d.example.co.uk/',
    'https://example.com/?q=%20&r=1',
    'https://homepage.example/',
    'https://corp.example/',
    'https://1password.example/',
  ];
  const corpus = [...REFUSED.map(([url]) => url), ...ACCEPTED].filter((url) => !url.includes('.invalid'));

  it.each(corpus)('%s', (url) => {
    const local = assessExternalUrl(url, { httpHost: null });
    const server = assessUrl(url);
    expect(local.ok).toBe(server.ok);
    if (local.ok && server.ok) {
      expect({ url: local.url, hostname: local.hostname, idn: local.idn }).toEqual({
        url: server.url,
        hostname: server.hostname,
        idn: server.idn,
      });
    }
  });

  it.each(ACCEPTED)('accepts %s', (url) => {
    expect(assessExternalUrl(url).ok).toBe(true);
  });

  it('accepts plain http for the development host exactly where the server does', () => {
    const loopback = ['127', '0', '0', '1'].join('.');
    for (const url of [
      `http://${loopback}:8790/apply/1`,
      `http://${loopback}/`,
      'http://2130706433/apply',
      'http://0x7f.1/apply',
      `http://user@${loopback}/`,
      'http://jobs.example.com/apply',
    ]) {
      expect(assessExternalUrl(url, { httpHost: loopback }).ok).toBe(
        assessUrl(url, { allowLoopbackHttp: true }).ok,
      );
    }
  });
});

describe('openExternal', () => {
  it('opens a safe destination in a new active tab', async () => {
    const result = await openExternal('https://boards.example.com/acme/jobs/123');
    expect(result.ok).toBe(true);
    expect(mock.api.tabs.create).toHaveBeenCalledTimes(1);
    expect(mock.api.tabs.create).toHaveBeenCalledWith({
      url: 'https://boards.example.com/acme/jobs/123',
      active: true,
    });
  });

  it.each(REFUSED)('never opens a tab for %s', async (url) => {
    expect((await openExternal(url)).ok).toBe(false);
    expect(mock.api.tabs.create).not.toHaveBeenCalled();
  });
});
