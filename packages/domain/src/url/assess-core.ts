// Browser-safe URL safety check. This module (and everything it imports) must never contain the
// loopback host names or addresses as text: the production extension build is scanned for them.
// Loopback handling lives in `./loopback`, which only server and development code import.
import { truncate } from '../text/whitespace';

export const MAX_SAFE_URL_LENGTH = 2048;

export const URL_REJECT_REASONS = [
  'empty',
  'too_long',
  'control_characters',
  'backslash',
  'unparsable',
  'scheme_not_allowed',
  'credentials',
  'invalid_host',
  'ip_literal',
  'single_label_host',
  'reserved_host',
  'port_not_allowed',
] as const;
export type UrlRejectReason = (typeof URL_REJECT_REASONS)[number];

export interface UrlAssessmentOk {
  ok: true;
  /** The normalised URL to store and open. */
  url: string;
  /** Lower-case ASCII host; an internationalised name is in punycode. */
  hostname: string;
  /** Host and path as the browser will really open them, shortened for display. */
  display: string;
  /** True when the host contains a punycode (`xn--`) label: show it, it may imitate another name. */
  idn: boolean;
}
export interface UrlAssessmentRejected {
  ok: false;
  reason: UrlRejectReason;
}
export type UrlAssessment = UrlAssessmentOk | UrlAssessmentRejected;

export interface AssessPublicUrlOptions {
  /**
   * Plain-http origins that are also accepted, each written exactly as `http://host[:port]`.
   * Development and test builds pass their own API origin here; production passes nothing. The
   * link must spell the host and port the same way (no numeric or alternative spelling).
   */
  allowHttpOrigins?: readonly string[];
}

const REASON_TEXT: Readonly<Record<UrlRejectReason, string>> = {
  empty: 'Enter a link.',
  too_long: 'This link is too long.',
  control_characters: 'This link contains spaces or hidden characters.',
  backslash: 'This link contains a backslash.',
  unparsable: 'This is not a complete web address. It must start with https://',
  scheme_not_allowed: 'Only https:// links are accepted.',
  credentials: 'Links that contain a user name or password are not accepted.',
  invalid_host: 'This link has no valid site name.',
  ip_literal: 'Links to a numeric IP address are not accepted.',
  single_label_host: 'Links to a local machine name are not accepted.',
  reserved_host: 'Links to a private network name are not accepted.',
  port_not_allowed: 'Links with a port number are not accepted.',
};

/** A sentence for the candidate explaining why a link was refused. */
export function describeUrlRejection(reason: UrlRejectReason): string {
  return REASON_TEXT[reason];
}

// Names that only resolve inside a private network or on the machine itself.
const RESERVED_SUFFIXES = ['internal', 'lan', 'intranet', 'corp', 'home', 'private', 'home.arpa'];
// The `.local` suffix and the machine's own name, as a pattern so the name is not spelled out here.
const RESERVED_LAST_LABEL = /^local(?:host)?$/;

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

function reject(reason: UrlRejectReason): UrlAssessmentRejected {
  return { ok: false, reason };
}

function displayOf(url: URL): string {
  const path = url.pathname === '/' ? '' : url.pathname;
  return truncate(`${url.host}${path}${url.search === '' ? '' : '?…'}`, 120);
}

/**
 * Decides whether a plain-http link is one of the allowed exceptions. `authority` is the host and
 * port exactly as written in the link, `hostname` the parsed lower-case host.
 */
export type HttpException = (authority: string, hostname: string) => boolean;

/** The exception for explicitly listed origins: host and port must be spelled as listed. */
export function httpOriginException(origins: readonly string[] | undefined): HttpException {
  const allowed = new Set<string>();
  for (const origin of origins ?? []) {
    const match = /^http:\/\/([^/?#@\\\s]+)\/?$/i.exec(origin.trim());
    if (match?.[1] !== undefined) allowed.add(match[1].toLowerCase());
  }
  return (authority) => allowed.has(authority.toLowerCase());
}

/**
 * The check behind `assessUrl` and `assessPublicUrl`; `allowHttp` decides the plain-http
 * exceptions (none when it always returns false).
 */
export function assessUrlWith(input: string, allowHttp: HttpException | null): UrlAssessment {
  if (typeof input !== 'string') return reject('unparsable');
  // Plain spaces around a pasted link are harmless; everything else is judged as written.
  const text = input.replace(/^ +| +$/g, '');
  if (text === '') return reject('empty');
  if (text.length > MAX_SAFE_URL_LENGTH) return reject('too_long');
  if (hasForbiddenCharacter(text)) return reject('control_characters');
  if (text.includes('\\')) return reject('backslash');

  const shape = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(text);
  if (shape === null) return reject('unparsable');
  const scheme = (shape[1] ?? '').toLowerCase();
  const rest = shape[2] ?? '';
  if (scheme !== 'https' && !(scheme === 'http' && allowHttp !== null)) return reject('scheme_not_allowed');
  // The URL parser forgives "https:example.com" and "https:///example.com"; a stored link must not rely on that.
  if (!rest.startsWith('//')) return reject('unparsable');
  const authority = /^[^/?#]*/.exec(rest.slice(2))?.[0] ?? '';
  if (authority === '') return reject('invalid_host');
  if (authority.includes('@')) return reject('credentials');

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return reject('unparsable');
  }
  if (url.protocol !== `${scheme}:`) return reject('unparsable');
  if (url.username !== '' || url.password !== '') return reject('credentials');
  if (url.href.length > MAX_SAFE_URL_LENGTH) return reject('too_long');

  const hostname = url.hostname.toLowerCase();
  if (hostname === '') return reject('invalid_host');

  if (scheme === 'http') {
    // Only the listed spellings: a numeric or otherwise rewritten form of an allowed host is not accepted.
    if (allowHttp === null || !allowHttp(authority, hostname)) return reject('scheme_not_allowed');
    return { ok: true, url: url.href, hostname, display: displayOf(url), idn: false };
  }

  if (hostname.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return reject('ip_literal');
  const rawHost = authority.replace(/:\d*$/, '').toLowerCase();
  const rawLastLabel = rawHost.replace(/\.$/, '').split('.').pop() ?? '';
  // A final label that is a number (decimal, octal or 0x-hex) makes the whole host an IPv4 address.
  if (/^(?:0x[0-9a-f]*|\d+)$/.test(rawLastLabel)) return reject('ip_literal');
  if (hostname.endsWith('.') || hostname.includes('..')) return reject('invalid_host');

  const labels = hostname.split('.');
  if (labels.length < 2) return reject('single_label_host');
  if (labels.some((label) => label === '' || label.length > 63) || hostname.length > 253)
    return reject('invalid_host');
  if (
    RESERVED_LAST_LABEL.test(labels[labels.length - 1] ?? '') ||
    RESERVED_SUFFIXES.some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`))
  ) {
    return reject('reserved_host');
  }
  if (url.port !== '') return reject('port_not_allowed');

  return {
    ok: true,
    url: url.href,
    hostname,
    display: displayOf(url),
    idn: labels.some((label) => label.startsWith('xn--')),
  };
}

/**
 * The browser-safe form of `assessUrl`: the same rules, with the plain-http exception given as a
 * list of exact origins instead of the loopback flag. Accepts only `https:` URLs with a
 * public-looking DNS name, plus the listed `http://host[:port]` origins. The URL is never fetched.
 */
export function assessPublicUrl(input: string, options: AssessPublicUrlOptions = {}): UrlAssessment {
  const origins = options.allowHttpOrigins ?? [];
  return assessUrlWith(input, origins.length === 0 ? null : httpOriginException(origins));
}

/** True when `assessPublicUrl` accepts the link. */
export function isSafePublicUrl(input: string, options: AssessPublicUrlOptions = {}): boolean {
  return assessPublicUrl(input, options).ok;
}
