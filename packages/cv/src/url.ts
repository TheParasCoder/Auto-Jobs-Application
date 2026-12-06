// Link targets found in a CV are data for the candidate to review. They are never fetched.

const ALLOWED_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);
const MAX_URL_LENGTH = 2048;

/** Returns the URL as written when it is an absolute http, https or mailto URL of sane length, else null. */
export function safeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > MAX_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  return ALLOWED_PROTOCOLS.has(url.protocol) ? trimmed : null;
}
