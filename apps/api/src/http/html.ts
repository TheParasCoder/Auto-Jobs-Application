// The few HTML pages this server renders (sign-in errors). No scripts, no external resources, and a
// policy that would refuse them anyway. Every dynamic value goes through escapeHtml.
import { createHash } from 'node:crypto';

import type { AppConfig } from '@jaa/platform';

const PAGE_CSS = [
  'body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:2rem;background:#f6f7f9;color:#1c2330}',
  'main{max-width:28rem;margin:10vh auto;padding:1.5rem 1.75rem;background:#fff;border:1px solid #d9dee7;border-radius:8px}',
  'h1{font-size:1.2rem;margin:0 0 .75rem}',
  'p{margin:.5rem 0;line-height:1.45}',
  '.meta{color:#5b6677;font-size:.8rem;margin-top:1.25rem}',
].join('');

const PAGE_CSS_HASH = createHash('sha256').update(PAGE_CSS, 'utf8').digest('base64');

/** Policy of our own pages: nothing loads, nothing runs, only the one known style block applies. */
export const ERROR_PAGE_CSP = [
  "default-src 'none'",
  `style-src 'sha256-${PAGE_CSS_HASH}'`,
  "form-action 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

/** Policy of every JSON response: a browser that renders one as a document gets nothing to work with. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/**
 * Policy of the sign-in form page rendered by the auth service. Still no scripts. Inline styles are
 * allowed (the page is ours and every value in it is escaped). The form posts to this origin and is
 * then redirected to the extension: Chrome applies `form-action` to that redirect as well, so the
 * configured extension redirect origins are listed.
 */
export function signInPageCsp(config: AppConfig): string {
  const redirectOrigins = new Set<string>();
  for (const redirect of config.auth.allowedExtensionRedirects) {
    try {
      redirectOrigins.add(new URL(redirect).origin);
    } catch {
      // Config validation already rejects malformed redirects; a bad entry simply grants nothing.
    }
  }
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    ["form-action 'self'", ...redirectOrigins].join(' '),
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; ');
}

const HTML_ESCAPES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

export interface ErrorPage {
  readonly heading: string;
  /** Safe to show: an AppError message or a fixed sentence. */
  readonly message: string;
  /** An error code, shown small so a tester can report it. */
  readonly code: string;
  readonly requestId: string;
}

/** A plain error page. The page never links or redirects anywhere: the visitor closes the window. */
export function renderErrorPage(page: ErrorPage): string {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${escapeHtml(page.heading)}</title>`,
    `<style>${PAGE_CSS}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<h1>${escapeHtml(page.heading)}</h1>`,
    `<p>${escapeHtml(page.message)}</p>`,
    '<p>You can close this window and try again from the extension.</p>',
    `<p class="meta">Code: ${escapeHtml(page.code)} · Reference: ${escapeHtml(page.requestId)}</p>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
