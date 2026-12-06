// Loopback literals. Server and development code only: the production extension build is scanned
// for these strings, so nothing the extension imports (`@jaa/domain/url-safety`) may reach this file.
import type { HttpException } from './assess-core';

/**
 * Accepts `http://127.0.0.1[:port]` and `http://localhost[:port]`, in exactly these two spellings:
 * "http://2130706433" also means 127.0.0.1 and is not accepted.
 */
export const loopbackHttpException: HttpException = (authority, hostname) =>
  /^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(authority) &&
  (hostname === 'localhost' || hostname === '127.0.0.1');
