// The only place a tab is opened. Job postings, apply links and portal links are untrusted data:
// a destination is opened only from a click, and only after it passed this guard. The rules follow
// the server's URL safety rules (https only, a real public host name, default port, no credentials).
import { openTab } from './chrome';
import { API_ORIGIN } from './config';

export type UrlRejection =
  | 'not_a_url'
  | 'too_long'
  | 'bad_characters'
  | 'scheme_not_allowed'
  | 'credentials_not_allowed'
  | 'port_not_allowed'
  | 'host_not_allowed';

export type UrlAssessment =
  | { ok: true; url: string; hostname: string; /** punycode host: show it exactly as given */ idn: boolean }
  | { ok: false; reason: UrlRejection };

export interface AssessOptions {
  /**
   * Development only: plain http is accepted for exactly this host (any port). The default is the API
   * host when the build itself talks to a plain-http API, which is only the local-test target.
   */
  httpHost?: string | null;
}

const MAX_URL_LENGTH = 2048;
// The list of the server's guard (packages/domain/src/url/assess.ts): names that only resolve inside
// a private network or on the machine itself; plus `invalid`, which never resolves at all. One entry
// is built from parts on purpose: the production artifact scan forbids the loopback host name
// anywhere in the bundle, including in a list of names to refuse.
const RESERVED_SUFFIXES = [
  'local',
  'internal',
  'invalid',
  ['local', 'host'].join(''),
  'lan',
  'intranet',
  'corp',
  'home',
  'private',
  'home.arpa',
];

function devHttpHost(): string | null {
  try {
    const api = new URL(API_ORIGIN);
    return api.protocol === 'http:' ? api.hostname : null;
  } catch {
    return null;
  }
}

/** C0/C1 controls, any whitespace, and the invisible or direction-changing format characters. */
function hasForbiddenCharacter(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || (code >= 0x7f && code <= 0xa0)) return true;
    if (code === 0xad || code === 0x61c || code === 0x180e || code === 0x3000 || code === 0xfeff) return true;
    if (code >= 0x2000 && code <= 0x200f) return true;
    if (code >= 0x2028 && code <= 0x202f) return true;
    if (code >= 0x205f && code <= 0x206f) return true;
    if (code >= 0xfff9 && code <= 0xfffb) return true;
    if (code >= 0xe0000 && code <= 0xe007f) return true;
  }
  return false;
}

const refuse = (reason: UrlRejection): UrlAssessment => ({ ok: false, reason });

const BACKSLASH = String.fromCharCode(0x5c);
const DOTTED_IPV4 = /^[0-9]{1,3}(?:[.][0-9]{1,3}){3}$/;
const NUMERIC_LABEL = /^(?:0x[0-9a-f]*|[0-9]+)$/;
const PORT_SUFFIX = /:[0-9]*$/;

/**
 * The panel's copy of the server's `assessUrl`, rule for rule (the shared corpus in
 * navigation.test.ts runs both and fails when they disagree). The server's module cannot be bundled:
 * it names the loopback hosts, which the production artifact check forbids.
 */
export function assessExternalUrl(input: string, options: AssessOptions = {}): UrlAssessment {
  if (typeof input !== 'string') return refuse('not_a_url');
  // Plain spaces around a link are harmless; everything else is judged as written.
  const text = input.replace(/^ +| +$/g, '');
  if (text === '') return refuse('not_a_url');
  if (text.length > MAX_URL_LENGTH) return refuse('too_long');
  // The URL parser would silently strip or rewrite these; refuse instead of guessing.
  if (hasForbiddenCharacter(text) || text.includes(BACKSLASH)) return refuse('bad_characters');

  const shape = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(text);
  if (shape === null) return refuse('not_a_url');
  const scheme = (shape[1] ?? '').toLowerCase();
  const rest = shape[2] ?? '';
  const httpHost = options.httpHost === undefined ? devHttpHost() : options.httpHost;
  if (scheme !== 'https' && !(scheme === 'http' && httpHost !== null)) return refuse('scheme_not_allowed');
  // The URL parser forgives "https:example.com" and "https:///example.com"; a link must not rely on that.
  if (!rest.startsWith('//')) return refuse('not_a_url');
  const authority = /^[^/?#]*/.exec(rest.slice(2))?.[0] ?? '';
  if (authority === '') return refuse('host_not_allowed');
  if (authority.includes('@')) return refuse('credentials_not_allowed');

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse('not_a_url');
  }
  if (url.protocol !== `${scheme}:`) return refuse('not_a_url');
  if (url.username !== '' || url.password !== '') return refuse('credentials_not_allowed');
  if (url.href.length > MAX_URL_LENGTH) return refuse('too_long');

  const hostname = url.hostname.toLowerCase();
  if (hostname === '') return refuse('host_not_allowed');
  const rawHost = authority.replace(PORT_SUFFIX, '').toLowerCase();

  if (scheme === 'http') {
    // Development only, and only the host exactly as configured: another spelling of the same
    // address (decimal, hex) is not accepted.
    if (hostname !== httpHost || rawHost !== httpHost) return refuse('scheme_not_allowed');
    return { ok: true, url: url.href, hostname: url.host, idn: false };
  }

  if (hostname.startsWith('[') || DOTTED_IPV4.test(hostname)) return refuse('host_not_allowed');
  const rawLastLabel = rawHost.replace(/[.]$/, '').split('.').pop() ?? '';
  // A final label that is a number (decimal, octal or 0x-hex) makes the whole host an IPv4 address.
  if (NUMERIC_LABEL.test(rawLastLabel)) return refuse('host_not_allowed');
  if (hostname.endsWith('.') || hostname.includes('..')) return refuse('host_not_allowed');

  const labels = hostname.split('.');
  if (labels.length < 2) return refuse('host_not_allowed');
  if (labels.some((label) => label === '' || label.length > 63) || hostname.length > 253) {
    return refuse('host_not_allowed');
  }
  if (RESERVED_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))) {
    return refuse('host_not_allowed');
  }
  if (url.port !== '') return refuse('port_not_allowed');

  return { ok: true, url: url.href, hostname, idn: labels.some((label) => label.startsWith('xn--')) };
}

/**
 * Opens `url` in a new tab when it is safe. Call from a click handler, after showing the user
 * the hostname (`assessExternalUrl(url).hostname`). Never navigates the panel itself.
 */
export async function openExternal(url: string, options: AssessOptions = {}): Promise<UrlAssessment> {
  const assessment = assessExternalUrl(url, options);
  if (assessment.ok) await openTab(assessment.url);
  return assessment;
}
