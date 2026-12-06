import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { createFeedHandler } from './handler';
import type { FeedControl } from './handler';

export interface FeedServerOptions {
  /** 0 (default) picks a free port. */
  readonly port?: number;
  readonly host?: string;
}

export interface FeedServer {
  /** Origin without a trailing slash, e.g. `http://127.0.0.1:53124`. The feeds are served at its root. */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
  readonly control: FeedControl;
}

/** Starts the provider feed fixtures on a loopback port. Always `await close()` when done. */
export async function startFeedServer(options: FeedServerOptions = {}): Promise<FeedServer> {
  const { port = 0, host = '127.0.0.1' } = options;
  const handler = createFeedHandler();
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
  const urlHost = host.includes(':') ? `[${host}]` : host;

  return {
    url: `http://${urlHost}:${address.port}`,
    port: address.port,
    control: handler.control,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        // Keep-alive sockets (and requests still waiting for a delayed answer) would hold close() open.
        server.closeAllConnections();
      }),
  };
}
