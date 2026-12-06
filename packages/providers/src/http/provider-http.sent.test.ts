// "Was anything sent?" must come from what the transport observed (`requestWritten`), never from
// the name of a system error. The hardened fetch is replaced here so that each combination of error
// name and observed fact can be produced exactly; nothing in this file touches the network.
import type * as Platform from '@jaa/platform';
import { createTestLogger, FakeClock, SafeFetchError, sha256Hex } from '@jaa/platform';
import type { SafeFetchErrorCode } from '@jaa/platform';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSampleEmployerAdapter } from '../sample-employer/adapter';
import type { ProviderContext, SubmitRequest } from '../types';
import { createProviderHttp } from './provider-http';
import { noWaitSleep } from './sleep';

const transport = vi.hoisted(() => ({ safeFetch: vi.fn() }));
vi.mock('@jaa/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof Platform>()),
  safeFetch: transport.safeFetch,
}));

function failure(
  code: SafeFetchErrorCode,
  errno: string | null,
  requestWritten: boolean | undefined,
): SafeFetchError {
  const cause = errno === null ? undefined : Object.assign(new Error(errno), { code: errno });
  const error = new SafeFetchError(code, 'The request failed.', { cause });
  if (requestWritten !== undefined) error.requestWritten = requestWritten;
  return error;
}

const client = (retries = 0) =>
  createProviderHttp({
    allowHosts: ['api.example.org'],
    allowLoopbackHttp: false,
    timeoutMs: 5_000,
    maxBytes: 100_000,
    rateLimit: { perSecond: 100, burst: 100 },
    maxConcurrent: 2,
    retries,
    clock: new FakeClock('2026-12-06T10:00:00.000Z'),
    sleep: noWaitSleep,
    random: () => 1,
  });

beforeEach(() => {
  transport.safeFetch.mockReset();
});

describe('createProviderHttp: `sent` is what the transport observed', () => {
  it.each([
    // A route that disappears on an established connection, after the request was written. These
    // two names used to be read as "nothing was sent", which lets a worker send the request again.
    ['network_error', 'EHOSTUNREACH', true, true],
    ['network_error', 'ENETUNREACH', true, true],
    // Whatever the name says: a connection existed.
    ['network_error', 'ECONNREFUSED', true, true],
    ['network_error', 'ENOTFOUND', true, true],
    // No connection was established: a reset or a protocol error during the TLS handshake, an
    // unreachable host. These used to be "may have been sent" and cost a manual reconciliation.
    ['network_error', 'ECONNRESET', false, false],
    ['network_error', 'EPROTO', false, false],
    ['network_error', 'EHOSTUNREACH', false, false],
    ['network_error', null, false, false],
    // A timeout or an abort before the connection existed, and after.
    ['timeout', null, false, false],
    ['timeout', null, true, true],
    ['aborted', null, false, false],
    ['aborted', null, true, true],
    ['response_too_large', null, true, true],
  ] as const)('%s / %s with requestWritten=%s gives sent=%s', async (code, errno, written, sent) => {
    transport.safeFetch.mockRejectedValue(failure(code, errno, written));
    const outcome = await client().request({ url: 'https://api.example.org/x', method: 'POST', body: '{}' });
    expect(outcome).toMatchObject({ kind: 'failed', sent, attempts: 1 });
    if (errno !== null) expect(outcome).toMatchObject({ detail: `network_error:${errno}` });
    expect(transport.safeFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['network_error', 'ECONNREFUSED', true],
    ['network_error', 'ENOTFOUND', true],
    ['timeout', null, true],
    ['aborted', null, true],
    ['invalid_redirect', null, true],
    ['host_not_allowed', null, false],
    ['scheme_not_allowed', null, false],
    ['header_not_allowed', null, false],
  ] as const)(
    'an error that does not carry the fact falls back to the cautious answer: %s / %s gives sent=%s',
    async (code, errno, sent) => {
      transport.safeFetch.mockRejectedValue(failure(code, errno, undefined));
      const outcome = await client().request({
        url: 'https://api.example.org/x',
        method: 'POST',
        body: '{}',
      });
      expect(outcome).toMatchObject({ kind: 'failed', sent });
    },
  );

  it('an unexpected exception is never "not sent"', async () => {
    transport.safeFetch.mockRejectedValue(new TypeError('boom'));
    expect(await client().get('https://api.example.org/x')).toEqual({
      kind: 'failed',
      code: 'network',
      sent: true,
      detail: 'unexpected_error',
      attempts: 1,
    });
  });

  it('once one attempt had a connection, a later attempt without one does not make it "not sent"', async () => {
    transport.safeFetch
      .mockRejectedValueOnce(failure('network_error', 'ECONNRESET', true))
      .mockRejectedValueOnce(failure('network_error', 'ECONNREFUSED', false));
    expect(await client(1).get('https://api.example.org/x')).toMatchObject({
      kind: 'failed',
      code: 'network',
      sent: true,
      attempts: 2,
    });
    transport.safeFetch.mockReset();
    transport.safeFetch.mockRejectedValue(failure('network_error', 'ECONNREFUSED', false));
    expect(await client(2).get('https://api.example.org/x')).toMatchObject({
      kind: 'failed',
      sent: false,
      attempts: 3,
    });
  });
});

describe('sample employer submit: not_sent only when no connection existed', () => {
  const bytes = new Uint8Array(Buffer.from('%PDF-1.7 synthetic CV of an invented person', 'utf8'));
  const request: SubmitRequest = {
    job: { provider: 'sample_employer', tenant: 'acme-demo', sourceJobId: 'se-1002' },
    idempotencyKey: `jaa-${'a1b2c3d4'.repeat(5)}`,
    formRevision: 'r-3f6c0a91b2d4',
    answers: [{ questionId: 'relocation', value: 'yes' }],
    candidate: { fullName: 'Asha Verma', email: 'asha.verma@example.com', phone: null },
    resume: { filename: 'cv.pdf', sha256: sha256Hex(bytes), bytes },
    timeoutMs: 5_000,
  };
  const ctx: ProviderContext = {
    clock: new FakeClock('2026-12-06T10:00:00.000Z'),
    logger: createTestLogger(),
    environment: {
      env: 'test',
      feedsBaseUrl: null,
      sampleEmployerBaseUrl: 'http://127.0.0.1:8790/sample-employer',
      sampleEmployerApiKey: 'se-test-key-not-a-secret',
    },
  };
  const submit = () => createSampleEmployerAdapter({ sleep: noWaitSleep }).submit!(ctx, request);

  it('an unreachable-host error after the request was written is ambiguous, and is not sent again', async () => {
    transport.safeFetch.mockRejectedValue(failure('network_error', 'EHOSTUNREACH', true));
    expect(await submit()).toEqual({
      outcome: 'ambiguous',
      reason: 'connection_lost',
      detail: 'network_error:EHOSTUNREACH',
    });
    expect(transport.safeFetch).toHaveBeenCalledTimes(1);
  });

  it('a failed TLS handshake is not_sent: no byte of the application left', async () => {
    transport.safeFetch.mockRejectedValue(failure('network_error', 'EPROTO', false));
    expect(await submit()).toEqual({ outcome: 'not_sent', detail: 'network_error:EPROTO' });
    expect(transport.safeFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [5_000, 5_000],
    [600_000, 120_000],
    [120_001, 120_000],
    [Number.POSITIVE_INFINITY, 120_000],
    [2_500.7, 2_500],
    [0.4, 1],
    [0, 1],
    [-5, 1],
    // No number at all: the adapter's own default.
    [Number.NaN, 15_000],
    [undefined, 15_000],
    ['30000', 15_000],
  ])(
    'a request timeout of %j reaches the transport as %i ms, for the submit and for the lookup',
    async (given, sentAs) => {
      const accepted = {
        status: 'accepted',
        receipt: { id: 'rcpt_1', acceptedAt: '2026-12-06T10:00:00.000Z' },
      };
      const bytesOut = new Uint8Array(Buffer.from(JSON.stringify(accepted), 'utf8'));
      transport.safeFetch.mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'application/json' },
        bytes: bytesOut,
        redirects: 0,
        ok: true,
        text: () => JSON.stringify(accepted),
        json: () => accepted,
      });
      const timeoutMs = given as number;
      const sample = createSampleEmployerAdapter({ sleep: noWaitSleep });
      // Used to be `not_sent / invalid_options` on every attempt for a value the transport refuses.
      expect(await sample.submit!(ctx, { ...request, timeoutMs })).toMatchObject({ outcome: 'accepted' });
      expect(
        await sample.reconcile!(ctx, { job: request.job, idempotencyKey: request.idempotencyKey, timeoutMs }),
      ).toMatchObject({ status: 'accepted' });
      const sent = transport.safeFetch.mock.calls.map(
        (call) => (call[1] as { timeoutMs?: number }).timeoutMs,
      );
      expect(sent).toEqual([sentAs, sentAs]);
    },
  );

  it('a timeout is ambiguous once a connection existed and not_sent before', async () => {
    transport.safeFetch.mockRejectedValue(failure('timeout', null, true));
    expect(await submit()).toMatchObject({ outcome: 'ambiguous', reason: 'timeout' });
    transport.safeFetch.mockRejectedValue(failure('timeout', null, false));
    expect(await submit()).toEqual({ outcome: 'not_sent', detail: 'timeout' });
  });
});
