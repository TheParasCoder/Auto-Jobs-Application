import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createFeedHandler } from '../feeds';
import type { FeedControl } from '../feeds';
import { createMockOidcHandler } from '../oidc';
import type { MockOidcControl, MockOidcUser } from '../oidc';
import { createSampleEmployerHandler, SAMPLE_EMPLOYER_DEV_API_KEY } from '../sample-employer';
import type { SampleEmployerControl } from '../sample-employer';

/** Mount points of the standalone fixtures server. */
export const FIXTURES_MOUNTS = {
  sampleEmployer: '/sample-employer',
  feeds: '/feeds',
  oidc: '/oidc',
  health: '/healthz',
} as const;

export const FIXTURES_DEFAULT_PORT = 8790;

/** The client the mock OpenID provider of the standalone server knows when nothing else is configured. */
export const FIXTURES_OIDC_DEV_CLIENT = {
  clientId: 'jaa-dev-client.apps.example.invalid',
  clientSecret: 'jaa-dev-client-secret-not-a-secret',
  /** The API's Google callback on its default development port. */
  redirectUris: [
    'http://127.0.0.1:8787/v1/auth/google/callback',
    'http://localhost:8787/v1/auth/google/callback',
  ],
} as const;

export interface FixturesOidcOptions {
  readonly clientId?: string;
  readonly clientSecret?: string;
  readonly redirectUris?: readonly string[];
  readonly users?: readonly MockOidcUser[];
}

export interface FixturesServerOptions {
  /** Default 8790; 0 picks a free port. */
  readonly port?: number;
  /** Default `127.0.0.1`. */
  readonly host?: string;
  /**
   * The address callers use for this server (e.g. `https://staging.example/fixtures` behind a proxy that
   * strips `/fixtures`). Default: the address the server listens on.
   */
  readonly publicBaseUrl?: string;
  /** Default: `SAMPLE_EMPLOYER_DEV_API_KEY`. */
  readonly sampleEmployerApiKey?: string;
  /** Adds `POST /sample-employer/__control`. Default false; keep it off wherever other people can reach the server. */
  readonly enableControl?: boolean;
  /** The mock OpenID provider's client. Default: `FIXTURES_OIDC_DEV_CLIENT`. `false` leaves `/oidc` unmounted. */
  readonly oidc?: FixturesOidcOptions | false;
  /** Reported by `/healthz`. */
  readonly version?: string;
  readonly now?: () => Date;
}

export interface FixturesServer {
  /** Origin without a trailing slash, e.g. `http://127.0.0.1:8790`. */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
  readonly control: {
    readonly sampleEmployer: SampleEmployerControl;
    readonly feeds: FeedControl;
    /** `null` when started with `oidc: false`. */
    readonly oidc: MockOidcControl | null;
  };
}

/**
 * One HTTP server with every fixture service behind a path prefix:
 * `/sample-employer/...`, `/feeds/{greenhouse,lever,ashby}/...`, `/oidc/...` and `GET /healthz`.
 */
export async function startFixturesServer(options: FixturesServerOptions = {}): Promise<FixturesServer> {
  const { port = FIXTURES_DEFAULT_PORT, host = '127.0.0.1', version = 'dev' } = options;
  let url = '';
  const publicBase = (): string => (options.publicBaseUrl ?? url).replace(/\/+$/, '');

  const sampleEmployer = createSampleEmployerHandler({
    prefix: FIXTURES_MOUNTS.sampleEmployer,
    publicBaseUrl: () => `${publicBase()}${FIXTURES_MOUNTS.sampleEmployer}`,
    apiKey: options.sampleEmployerApiKey ?? SAMPLE_EMPLOYER_DEV_API_KEY,
    enableControl: options.enableControl ?? false,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const feeds = createFeedHandler({ prefix: FIXTURES_MOUNTS.feeds });
  const oidc =
    options.oidc === false
      ? null
      : await createMockOidcHandler({
          prefix: FIXTURES_MOUNTS.oidc,
          issuer: () => `${publicBase()}${FIXTURES_MOUNTS.oidc}`,
          clientId: options.oidc?.clientId ?? FIXTURES_OIDC_DEV_CLIENT.clientId,
          clientSecret: options.oidc?.clientSecret ?? FIXTURES_OIDC_DEV_CLIENT.clientSecret,
          redirectUris: options.oidc?.redirectUris ?? FIXTURES_OIDC_DEV_CLIENT.redirectUris,
          ...(options.oidc?.users === undefined ? {} : { users: options.oidc.users }),
          ...(options.now === undefined ? {} : { now: options.now }),
        });

  const json = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === FIXTURES_MOUNTS.health) {
      if (req.method === 'GET' || req.method === 'HEAD') {
        res
          .writeHead(200, json)
          .end(req.method === 'HEAD' ? undefined : JSON.stringify({ status: 'ok', version }));
      } else {
        res.writeHead(405, { ...json, allow: 'GET, HEAD' }).end('{"error":"method_not_allowed"}');
      }
      return;
    }
    if (sampleEmployer(req, res) || feeds(req, res) || oidc?.(req, res) === true) return;
    res.writeHead(404, json).end('{"error":"not_found"}');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  // A wildcard bind address is not an address callers can use.
  const urlHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  url = `http://${urlHost}:${address.port}`;

  return {
    url,
    port: address.port,
    control: { sampleEmployer: sampleEmployer.control, feeds: feeds.control, oidc: oidc?.control ?? null },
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
