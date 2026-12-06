import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createMockOidcHandler } from './handler';
import type { MockOidcControl, MockOidcUser } from './handler';

export interface MockOidcOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Exact-match allowlist of redirect URIs. */
  readonly redirectUris: readonly string[];
  /** Default: `MOCK_OIDC_DEFAULT_USERS`. The first one is approved by default. */
  readonly users?: readonly MockOidcUser[];
  /** 0 (default) picks a free port. */
  readonly port?: number;
  /** Default `127.0.0.1`. */
  readonly host?: string;
  /** The clock behind `iat`, `exp` and code expiry. */
  readonly now?: () => Date;
}

export interface MockOidc {
  /** Origin without a trailing slash; identical to `issuer`. */
  readonly url: string;
  /** The issuer identifier: discovery is at `<issuer>/.well-known/openid-configuration`. */
  readonly issuer: string;
  readonly port: number;
  close(): Promise<void>;
  readonly control: MockOidcControl;
}

/** Starts the mock OpenID provider on a loopback port. Always `await close()` when done. */
export async function startMockOidc(options: MockOidcOptions): Promise<MockOidc> {
  const { port = 0, host = '127.0.0.1' } = options;
  let url = '';
  const handler = await createMockOidcHandler({
    issuer: () => url,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUris: options.redirectUris,
    ...(options.users === undefined ? {} : { users: options.users }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const server = createServer((req, res) => {
    if (!handler(req, res)) {
      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' }).end('{"error":"not_found"}');
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  url = `http://${host.includes(':') ? `[${host}]` : host}:${address.port}`;

  return {
    url,
    issuer: url,
    port: address.port,
    control: handler.control,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }),
  };
}
