// Process entry: the only output is a start-up and a shutdown line on the console (never request data).
import { SAMPLE_EMPLOYER_DEV_API_KEY } from '../sample-employer';

import {
  FIXTURES_DEFAULT_PORT,
  FIXTURES_MOUNTS,
  FIXTURES_OIDC_DEV_CLIENT,
  startFixturesServer,
} from './index';

/**
 * Process entry of the standalone fixtures server (`pnpm --filter @jaa/fixtures start`, or
 * `node fixtures/dist/server.mjs` in the staging container).
 *
 *   PORT                      default 8790
 *   HOST                      default 127.0.0.1 (the container sets 0.0.0.0)
 *   FIXTURES_PUBLIC_URL       the address browsers use, e.g. https://staging.example/fixtures
 *   SAMPLE_EMPLOYER_API_KEY   the tenant key of the sample employer; required outside development
 *   MOCK_OIDC_CLIENT_ID, MOCK_OIDC_CLIENT_SECRET, MOCK_OIDC_REDIRECT_URIS (comma separated)
 *                             optional client of the mock OpenID provider
 *
 * The control endpoints are never enabled here.
 */

function fail(message: string): never {
  console.error(`fixtures server: ${message}`);
  process.exit(1);
}

function text(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

const env = { appEnv: text('APP_ENV') ?? 'development', nodeEnv: text('NODE_ENV') ?? 'development' };
if (env.appEnv === 'production')
  fail('refusing to start with APP_ENV=production: the fixtures are not a production service.');

const portText = text('PORT') ?? String(FIXTURES_DEFAULT_PORT);
const port = /^\d{1,5}$/.test(portText) ? Number(portText) : Number.NaN;
if (!Number.isInteger(port) || port > 65_535) fail('PORT must be a number between 0 and 65535.');

const publicBaseUrl = text('FIXTURES_PUBLIC_URL');
if (publicBaseUrl !== undefined && !/^https?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/.test(publicBaseUrl)) {
  fail('FIXTURES_PUBLIC_URL must be an http(s) URL without a query string.');
}

const apiKey = text('SAMPLE_EMPLOYER_API_KEY');
const shared = env.appEnv !== 'development' || env.nodeEnv === 'production';
if (apiKey !== undefined && apiKey.length < 16)
  fail('SAMPLE_EMPLOYER_API_KEY must have at least 16 characters.');
if (shared && (apiKey === undefined || apiKey === SAMPLE_EMPLOYER_DEV_API_KEY)) {
  fail('SAMPLE_EMPLOYER_API_KEY must be set to a generated value outside development.');
}

const redirectUris = text('MOCK_OIDC_REDIRECT_URIS')
  ?.split(',')
  .map((uri) => uri.trim())
  .filter((uri) => uri !== '');
const oidcClientSecret = text('MOCK_OIDC_CLIENT_SECRET');
// A server other people can reach only offers the mock sign-in when a client was configured for it.
const oidcConfigured =
  oidcClientSecret !== undefined && redirectUris !== undefined && redirectUris.length > 0;

const server = await startFixturesServer({
  port,
  host: text('HOST') ?? '127.0.0.1',
  enableControl: false,
  version: text('GIT_SHA') ?? 'dev',
  ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }),
  ...(apiKey === undefined ? {} : { sampleEmployerApiKey: apiKey }),
  oidc:
    shared && !oidcConfigured
      ? false
      : {
          clientId: text('MOCK_OIDC_CLIENT_ID') ?? FIXTURES_OIDC_DEV_CLIENT.clientId,
          clientSecret: oidcClientSecret ?? FIXTURES_OIDC_DEV_CLIENT.clientSecret,
          redirectUris: redirectUris ?? FIXTURES_OIDC_DEV_CLIENT.redirectUris,
        },
});

const mounts = Object.values(FIXTURES_MOUNTS).filter(
  (mount) => mount !== FIXTURES_MOUNTS.oidc || server.control.oidc,
);
console.log(
  `fixtures server listening on ${server.url} (public: ${publicBaseUrl ?? server.url}); mounts: ${mounts.join(' ')}`,
);

let closing = false;
function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  console.log(`fixtures server: ${signal} received, closing`);
  server.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
