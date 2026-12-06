// The server-side entry of the URL safety check. It adds the loopback exception for development and
// tests; the rules themselves live in `./assess-core`, which is what a browser bundle imports
// (through `@jaa/domain/url-safety`).
import type { AssessPublicUrlOptions, HttpException, UrlAssessment } from './assess-core';
import { assessUrlWith, httpOriginException } from './assess-core';
import { loopbackHttpException } from './loopback';

export type { UrlAssessment, UrlAssessmentOk, UrlAssessmentRejected, UrlRejectReason } from './assess-core';
export { describeUrlRejection, MAX_SAFE_URL_LENGTH, URL_REJECT_REASONS } from './assess-core';

export interface AssessUrlOptions extends AssessPublicUrlOptions {
  /** Also accept `http://127.0.0.1[:port]` and `http://localhost[:port]`. Development and tests only. */
  allowLoopbackHttp?: boolean;
}

/**
 * Decides whether a link from an untrusted source (a posting, a manual import, a CV) may be stored
 * and opened. Accepts only `https:` URLs with a public-looking DNS name. Rejects other schemes
 * (`javascript:`, `data:`, `file:`, `chrome:`, `blob:`, `ftp:`, plain `http:`), embedded
 * credentials, IP literals in every spelling (dotted, decimal, hex, octal, IPv6), single-label hosts,
 * `.local` / `.internal` / `.localhost` style names, non-default ports, whitespace and control
 * characters, backslashes, and anything longer than 2048 characters. An internationalised host is
 * returned in punycode with `idn: true`. The URL is never fetched.
 */
export function assessUrl(input: string, options: AssessUrlOptions = {}): UrlAssessment {
  const exceptions: HttpException[] = [];
  if (options.allowLoopbackHttp === true) exceptions.push(loopbackHttpException);
  if ((options.allowHttpOrigins ?? []).length > 0) {
    exceptions.push(httpOriginException(options.allowHttpOrigins));
  }
  return assessUrlWith(
    input,
    exceptions.length === 0
      ? null
      : (authority, hostname) => exceptions.some((allowed) => allowed(authority, hostname)),
  );
}

/** True when `assessUrl` accepts the link. */
export function isSafeUrl(input: string, options: AssessUrlOptions = {}): boolean {
  return assessUrl(input, options).ok;
}
