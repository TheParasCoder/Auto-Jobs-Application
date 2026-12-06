// Query parameters that say where a click came from, never which page it is. Lower case.
// Identity-bearing parameters (`gh_jid`, `ashby_jid`, `lever` posting ids in the path) are NOT here.
export const TRACKING_PARAMETERS: readonly string[] = [
  'gh_src',
  'source',
  'src',
  'ref',
  'referrer',
  'referer',
  'lever-source',
  'lever-origin',
  'lever-via',
  'gclid',
  'gclsrc',
  'gbraid',
  'wbraid',
  'dclid',
  'fbclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'trk',
  'trackingid',
  'refid',
  '_ga',
  '_gl',
  '_hsenc',
  '_hsmi',
  'hsctatracking',
  'mkt_tok',
  'oly_anon_id',
  'oly_enc_id',
  's_cid',
  'vero_id',
];

const TRACKING: ReadonlySet<string> = new Set(TRACKING_PARAMETERS);

export function isTrackingParameter(name: string): boolean {
  const lower = name.toLowerCase();
  // `lever-source[]` style array suffixes carry the same meaning.
  const bare = lower.replace(/\[\]$/, '');
  return bare.startsWith('utm_') || TRACKING.has(bare);
}

function parseHttpUrl(input: string): URL | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The identity form of a posting URL: lower-case scheme and host, no default port, no credentials,
 * no fragment, no trailing slash, no tracking parameters (`utm_*`, `gh_src`, `source`, `ref`,
 * `lever-source`, `gclid`, `fbclid`, ...), remaining query parameters sorted by name then value.
 * The path keeps its case. Null when the input is not an http(s) URL.
 *
 * Two URLs with the same canonical form point at the same posting. This is not a safety check:
 * use `assessUrl` before storing or opening a link.
 */
export function canonicalizeUrl(input: string): string | null {
  const url = parseHttpUrl(input);
  if (url === null) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '') return null;
  const port = url.port === '' ? '' : `:${url.port}`;
  const path = url.pathname.replace(/\/+$/, '');
  const kept = [...url.searchParams.entries()]
    .filter(([name]) => !isTrackingParameter(name))
    .sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1]));
  const query = new URLSearchParams(kept).toString();
  return `${url.protocol}//${host}${port}${path}${query === '' ? '' : `?${query}`}`;
}

/** Lower-case host name of an http(s) URL (punycode for internationalised names), else null. */
export function hostOf(input: string): string | null {
  const url = parseHttpUrl(input);
  if (url === null) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host === '' ? null : host;
}

/** True when both are http(s) URLs on the same host. */
export function sameHost(a: string, b: string): boolean {
  const hostA = hostOf(a);
  return hostA !== null && hostA === hostOf(b);
}
