import type { ProviderHttp } from './provider-http';

/** What decides which requests a client may make: its allowlist and the two fixture allowances. */
export interface EndpointAccess {
  hosts: readonly string[];
  allowLoopbackHttp: boolean;
  trustedInternalOrigins: readonly string[];
}

// One environment has one endpoint per adapter. The bound only matters for a process that switches
// between many endpoints (a test suite); the oldest client is dropped first.
const MAX_CLIENTS = 8;

/**
 * The HTTP clients of one adapter: one per endpoint, kept for the life of the adapter. A client
 * holds the rate limiter and the concurrency bound, so it must not be rebuilt per call. It is
 * keyed by what it may reach and by nothing else: in particular not by the clock of a call, which
 * may be a new object every time.
 *
 * `build` is called once at once with a placeholder endpoint, so unusable tuning (a RangeError)
 * stops the process at start-up instead of failing the first request.
 */
export function createEndpointClients(
  build: (access: EndpointAccess) => ProviderHttp,
): (access: EndpointAccess) => ProviderHttp {
  build({ hosts: ['tuning-check.invalid'], allowLoopbackHttp: false, trustedInternalOrigins: [] });
  const clients = new Map<string, ProviderHttp>();
  return (access) => {
    const key = JSON.stringify([access.allowLoopbackHttp, access.hosts, access.trustedInternalOrigins]);
    let client = clients.get(key);
    if (client === undefined) {
      if (clients.size >= MAX_CLIENTS) {
        const oldest = clients.keys().next();
        if (oldest.done !== true) clients.delete(oldest.value);
      }
      client = build(access);
      clients.set(key, client);
    }
    return client;
  };
}
