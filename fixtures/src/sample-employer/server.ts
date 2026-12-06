import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { SampleEmployerTenant } from './data';
import { createSampleEmployerHandler } from './handler';
import type { SampleEmployerControl } from './handler';
import { sendJson } from './http';

export interface SampleEmployerOptions {
  /** 0 (default) picks a free port. */
  readonly port?: number;
  /** Default `127.0.0.1`. */
  readonly host?: string;
  /** The address callers use (for `jobUrl`, `applyUrl` and page links). Default: the address the server listens on. */
  readonly publicBaseUrl?: string;
  /** Default: the seeded tenant `acme-demo`. */
  readonly tenants?: readonly SampleEmployerTenant[];
  /** Default: `SAMPLE_EMPLOYER_DEV_API_KEY`. At least 16 characters. */
  readonly apiKey?: string;
  /** Adds `POST /__control` (the `control` object always exists). Default false. */
  readonly enableControl?: boolean;
  /** The clock behind `acceptedAt` and `generatedAt`. */
  readonly now?: () => Date;
}

export interface SampleEmployer {
  /** Origin without a trailing slash, e.g. `http://127.0.0.1:53124`. */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
  readonly control: SampleEmployerControl;
}

/** Starts the sample employer on a loopback port. Always `await close()` when done. */
export async function startSampleEmployer(options: SampleEmployerOptions = {}): Promise<SampleEmployer> {
  const { port = 0, host = '127.0.0.1' } = options;
  let url = '';
  const handler = createSampleEmployerHandler({
    publicBaseUrl: () => options.publicBaseUrl ?? url,
    ...(options.tenants === undefined ? {} : { tenants: options.tenants }),
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.enableControl === undefined ? {} : { enableControl: options.enableControl }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const server = createServer((req, res) => {
    if (!handler(req, res)) sendJson(res, 404, { error: 'not_found' });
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
    port: address.port,
    control: handler.control,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        // Keep-alive sockets and answers held open by `timeout_after_accept` would keep close() waiting.
        server.closeAllConnections();
      }),
  };
}
