import { beforeEach, describe, expect, it } from 'vitest';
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
  [' https://jobs.example.com/apply', 'bad_characters'],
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
