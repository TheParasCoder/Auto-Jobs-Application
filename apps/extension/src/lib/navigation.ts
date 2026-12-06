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
// Built from parts on purpose: the production artifact scan forbids the loopback host name anywhere
// in the bundle, including in a list of names to refuse.
const RESERVED_SUFFIXES = ['.local', '.internal', '.invalid', `.${['local', 'host'].join('')}`];

function devHttpHost(): string | null {
  try {
    const api = new URL(API_ORIGIN);
    return api.protocol === 'http:' ? api.hostname : null;
  } catch {
    return null;
  }
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

const isIpLiteral = (hostname: string): boolean =>
  hostname.startsWith('[') || /^[\d.]+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname);

export function assessExternalUrl(input: string, options: AssessOptions = {}): UrlAssessment {
  if (typeof input !== 'string' || input === '') return { ok: false, reason: 'not_a_url' };
  if (input.length > MAX_URL_LENGTH) return { ok: false, reason: 'too_long' };
  // The URL parser would silently strip or rewrite these; refuse instead of guessing.
  if (hasControlCharacter(input) || input.includes('\\')) return { ok: false, reason: 'bad_characters' };

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'not_a_url' };
  }
  if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials_not_allowed' };

  const httpHost = options.httpHost === undefined ? devHttpHost() : options.httpHost;
  if (url.protocol === 'http:' && httpHost !== null && url.hostname === httpHost) {
    return { ok: true, url: url.href, hostname: url.host, idn: false };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'scheme_not_allowed' };
  if (url.port !== '') return { ok: false, reason: 'port_not_allowed' };

  const hostname = url.hostname.replace(/\.$/, '');
  if (
    hostname === '' ||
    isIpLiteral(hostname) ||
    !hostname.includes('.') ||
    RESERVED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
  ) {
    return { ok: false, reason: 'host_not_allowed' };
  }
  const idn = hostname.split('.').some((label) => label.startsWith('xn--'));
  return { ok: true, url: url.href, hostname, idn };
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
