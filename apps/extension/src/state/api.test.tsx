// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock } from '../../test/chrome-mock';
import { apiError, installFakeApi, json, tokens, type FakeApi } from '../../test/fake-api';
import { writeSession } from '../lib/session-store';
import { useApiMutation, useApiQuery } from './api';
import { clearQueryCache } from './query';

const RUN_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c01';

let api: FakeApi;
let engaged: boolean;

beforeEach(async () => {
  installChromeMock();
  await writeSession(tokens('g1'));
  engaged = false;
  api = installFakeApi((request) => {
    if (request.url.pathname === '/v1/policy') {
      return json(200, {
        env: 'test',
        submissionsEnabled: true,
        killSwitch: { global: engaged, providers: [] },
        providers: [],
      });
    }
    if (request.url.pathname.endsWith('/resume')) {
      return engaged
        ? apiError(409, 'kill_switch_engaged', 'Automatic sending is switched off.')
        : apiError(409, 'conflict', 'The run is not paused.');
    }
    return apiError(404, 'not_found');
  });
});
afterEach(() => clearQueryCache());

describe('useApiMutation', () => {
  it('reads the policy again when a write is refused because the kill switch is engaged', async () => {
    const policy = renderHook(() => useApiQuery('policyGet', undefined, { staleMs: 60_000 }));
    const resume = renderHook(() => useApiMutation('autoRunResume'));
    await waitFor(() => expect(policy.result.current.data?.killSwitch.global).toBe(false));
    expect(api.to('/v1/policy')).toHaveLength(1);

    // Any other refusal says nothing about the policy.
    let outcome = await act(() => resume.result.current.run({ params: { runId: RUN_ID } }));
    expect(outcome).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(api.to('/v1/policy')).toHaveLength(1);

    // The operator engages the switch after the policy was read.
    engaged = true;
    outcome = await act(() => resume.result.current.run({ params: { runId: RUN_ID } }));
    expect(outcome).toMatchObject({ ok: false, error: { code: 'kill_switch_engaged' } });

    await waitFor(() => expect(policy.result.current.data?.killSwitch.global).toBe(true));
    expect(api.to('/v1/policy')).toHaveLength(2);
  });
});
