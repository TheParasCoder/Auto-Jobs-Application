import { describe, expect, it } from 'vitest';

import { createEndpointClients } from './endpoint-clients';
import type { EndpointAccess } from './endpoint-clients';
import type { ProviderHttp } from './provider-http';

const fakeClient = (): ProviderHttp => ({
  request: () => Promise.reject(new Error('not used')),
  get: () => Promise.reject(new Error('not used')),
});

const access = (overrides: Partial<EndpointAccess> = {}): EndpointAccess => ({
  hosts: ['fixtures:8790'],
  allowLoopbackHttp: true,
  trustedInternalOrigins: ['http://fixtures:8790'],
  ...overrides,
});

describe('createEndpointClients', () => {
  it('checks the tuning once when it is created, with an endpoint that reaches nothing', () => {
    const built: EndpointAccess[] = [];
    createEndpointClients((endpoint) => {
      built.push(endpoint);
      return fakeClient();
    });
    expect(built).toEqual([
      { hosts: ['tuning-check.invalid'], allowLoopbackHttp: false, trustedInternalOrigins: [] },
    ]);
    expect(() =>
      createEndpointClients(() => {
        throw new RangeError('maxConcurrent must be an integer of at least 1');
      }),
    ).toThrow(RangeError);
  });

  it('keeps one client per endpoint for its whole life: the limiter state is never rebuilt per call', () => {
    let builds = 0;
    const clientFor = createEndpointClients(() => {
      builds += 1;
      return fakeClient();
    });
    builds = 0;
    const first = clientFor(access());
    // An equal endpoint in a new object, as every call resolves it afresh.
    expect(clientFor(access())).toBe(first);
    expect(clientFor({ ...access(), hosts: [...access().hosts] })).toBe(first);
    expect(builds).toBe(1);
  });

  it('keys a client by everything that decides what it may reach', () => {
    const clientFor = createEndpointClients(fakeClient);
    const base = clientFor(access());
    // A client built without the trusted origin must not serve an endpoint that has one, and the
    // other way round: the allowance is part of the key.
    expect(clientFor(access({ trustedInternalOrigins: [] }))).not.toBe(base);
    expect(clientFor(access({ trustedInternalOrigins: ['http://fixtures:8791'] }))).not.toBe(base);
    expect(clientFor(access({ allowLoopbackHttp: false }))).not.toBe(base);
    expect(clientFor(access({ hosts: ['fixtures:8791'] }))).not.toBe(base);
    expect(clientFor(access({ hosts: ['fixtures:8790', 'other:1'] }))).not.toBe(base);
    expect(clientFor(access())).toBe(base);
  });

  it('holds a bounded number of clients and drops the oldest first', () => {
    const clientFor = createEndpointClients(fakeClient);
    const first = clientFor(access({ hosts: ['h0:1'] }));
    for (let i = 1; i <= 8; i += 1) clientFor(access({ hosts: [`h${i}:1`] }));
    expect(clientFor(access({ hosts: ['h8:1'] }))).toBe(clientFor(access({ hosts: ['h8:1'] })));
    expect(clientFor(access({ hosts: ['h0:1'] }))).not.toBe(first);
  });
});
