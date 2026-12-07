import type { RouteInfo } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import type { AutoEligibilityInput, CapabilityEvaluation, CapabilityInput, PolicyGrant } from './index';
import {
  AUTO_BLOCKERS,
  autoEligibility,
  CAPABILITY_DENY_REASONS,
  describeAutoBlocker,
  describeCapabilityDenial,
  evaluateCapability,
  idempotencyKeyFromHash,
  idempotencyKeyInput,
  isRouteVerified,
} from './index';

const NOW = new Date('2026-12-06T09:00:00.000Z');

function grant(overrides: Partial<PolicyGrant> = {}): PolicyGrant {
  return {
    provider: 'sample_employer',
    tenant: 'acme-demo',
    capability: 'submit',
    environment: 'test',
    expiresAt: '2027-01-01T00:00:00.000Z',
    revokedAt: null,
    isFixture: true,
    ...overrides,
  };
}

function input(overrides: Partial<CapabilityInput> = {}): CapabilityInput {
  return {
    capability: 'submit',
    provider: 'sample_employer',
    tenant: 'acme-demo',
    env: 'test',
    now: NOW,
    adapterCapabilities: ['discover', 'readQuestions', 'submit', 'reconcile'],
    grants: [grant()],
    killSwitch: { global: false, providers: [] },
    submissionsEnabled: true,
    ...overrides,
  };
}

describe('evaluateCapability', () => {
  it('allows a capability the adapter has, with a live grant for this tenant and environment', () => {
    expect(evaluateCapability(input())).toEqual({ capability: 'submit', allowed: true, reason: null });
  });

  it.each([
    ['capability_not_supported', input({ adapterCapabilities: ['discover'] })],
    ['capability_not_supported', input({ capability: 'profileWrite' })],
    ['grant_missing', input({ grants: [] })],
    ['grant_missing', input({ grants: [grant({ tenant: 'other-tenant' })] })],
    ['grant_missing', input({ grants: [grant({ capability: 'readQuestions' })] })],
    ['grant_missing', input({ grants: [grant({ provider: 'greenhouse' })] })],
    ['grant_revoked', input({ grants: [grant({ revokedAt: '2026-12-01T00:00:00.000Z' })] })],
    ['grant_expired', input({ grants: [grant({ expiresAt: '2026-12-06T09:00:00.000Z' })] })],
    ['grant_expired', input({ grants: [grant({ expiresAt: 'not a date' })] })],
    ['grant_environment_mismatch', input({ grants: [grant({ environment: 'staging' })] })],
    ['kill_switch_engaged', input({ killSwitch: { global: true, providers: [] } })],
    ['kill_switch_engaged', input({ killSwitch: { global: false, providers: ['sample_employer'] } })],
    ['submissions_disabled', input({ submissionsEnabled: false })],
    ['fixture_in_production', input({ env: 'production', grants: [grant({ environment: 'production' })] })],
  ] as const)('denies with %s', (reason, facts) => {
    expect(evaluateCapability(facts)).toEqual({ capability: facts.capability, allowed: false, reason });
  });

  it('denies the fixture provider in production for every capability, even with a non-fixture grant', () => {
    for (const capability of ['discover', 'readQuestions', 'submit', 'reconcile'] as const) {
      const decision = evaluateCapability(
        input({
          capability,
          env: 'production',
          grants: [grant({ capability, environment: 'production', isFixture: false })],
        }),
      );
      expect(decision).toEqual({ capability, allowed: false, reason: 'fixture_in_production' });
    }
  });

  it('denies a fixture grant in production for a real provider', () => {
    const facts = input({
      provider: 'greenhouse',
      env: 'production',
      grants: [grant({ provider: 'greenhouse', environment: 'production', isFixture: true })],
    });
    expect(evaluateCapability(facts).reason).toBe('fixture_in_production');
    facts.grants = [grant({ provider: 'greenhouse', environment: 'production', isFixture: false })];
    expect(evaluateCapability(facts).allowed).toBe(true);
  });

  it('a kill switch for another provider does not apply; a read is not blocked by the submission switch', () => {
    expect(evaluateCapability(input({ killSwitch: { global: false, providers: ['lever'] } })).allowed).toBe(
      true,
    );
    const read = input({
      capability: 'readQuestions',
      submissionsEnabled: false,
      grants: [grant({ capability: 'readQuestions' })],
    });
    expect(evaluateCapability(read).allowed).toBe(true);
  });

  it('prefers a live grant over a revoked or expired one for the same tenant', () => {
    const grants = [
      grant({ revokedAt: '2026-11-01T00:00:00.000Z' }),
      grant({ expiresAt: '2026-01-01T00:00:00.000Z' }),
      grant({ expiresAt: null }),
    ];
    expect(evaluateCapability(input({ grants })).allowed).toBe(true);
    expect(evaluateCapability(input({ grants: grants.slice(0, 2) })).reason).toBe('grant_expired');
  });

  describe('discover on public boards', () => {
    const board = { enabled: true, allowedUseConfirmed: true, isFixture: false };
    const discover = (overrides: Partial<CapabilityInput> = {}): CapabilityInput =>
      input({
        capability: 'discover',
        provider: 'greenhouse',
        tenant: 'acme',
        adapterCapabilities: ['discover'],
        grants: [],
        board,
        env: 'production',
        ...overrides,
      });

    it('needs no database grant when the board is enabled with allowed use confirmed', () => {
      expect(evaluateCapability(discover()).allowed).toBe(true);
    });

    it.each([
      ['board_not_enabled', discover({ board: null })],
      ['board_not_enabled', discover({ board: { ...board, enabled: false } })],
      ['allowed_use_not_confirmed', discover({ board: { ...board, allowedUseConfirmed: false } })],
      ['fixture_in_production', discover({ board: { ...board, isFixture: true } })],
      ['kill_switch_engaged', discover({ killSwitch: { global: true, providers: [] } })],
    ] as const)('denies with %s', (reason, facts) => {
      expect(evaluateCapability(facts).reason).toBe(reason);
    });

    it('never lets a public board provider submit', () => {
      expect(evaluateCapability(discover({ capability: 'submit' })).reason).toBe('capability_not_supported');
    });
  });

  it('describes every denial reason', () => {
    for (const reason of CAPABILITY_DENY_REASONS) expect(describeCapabilityDenial(reason)).not.toBe('');
  });
});

describe('autoEligibility', () => {
  const allowed = (capability: CapabilityEvaluation['capability']): CapabilityEvaluation => ({
    capability,
    allowed: true,
    reason: null,
  });
  const verified: RouteInfo = {
    type: 'native',
    evidence: { source: 'integration_verified', detail: 'Verified by the sample employer integration' },
  };
  function facts(overrides: Partial<AutoEligibilityInput> = {}): AutoEligibilityInput {
    return {
      status: 'draft_ready',
      route: verified,
      capabilities: {
        submit: allowed('submit'),
        readQuestions: allowed('readQuestions'),
        reconcile: allowed('reconcile'),
      },
      job: { status: 'active', fresh: true },
      draft: { requiredNeedsReview: 0 },
      cv: { status: 'parsed' },
      hasReceipt: false,
      hasManualReport: false,
      ...overrides,
    };
  }
  const denied = (
    capability: CapabilityEvaluation['capability'],
    reason: 'grant_missing' | 'grant_revoked',
  ): CapabilityEvaluation => ({ capability, allowed: false, reason });

  it('is eligible only when every fact holds', () => {
    expect(autoEligibility(facts())).toEqual({ eligible: true, blockers: [], policyReasons: [] });
  });

  it.each([
    ['status_not_draft_ready', facts({ status: 'needs_review' })],
    ['status_not_draft_ready', facts({ status: 'queued' })],
    [
      'route_not_verified',
      facts({ route: { type: 'native', evidence: { source: 'user_label', detail: 'Labelled by you' } } }),
    ],
    [
      'route_not_verified',
      facts({ route: { type: 'native', evidence: { source: 'source_metadata', detail: 'Same host' } } }),
    ],
    [
      'route_not_verified',
      facts({ route: { type: 'external', evidence: { source: 'integration_verified', detail: 'x' } } }),
    ],
    [
      'submit_not_allowed',
      facts({
        capabilities: {
          submit: denied('submit', 'grant_missing'),
          readQuestions: allowed('readQuestions'),
          reconcile: allowed('reconcile'),
        },
      }),
    ],
    [
      'read_questions_not_allowed',
      facts({
        capabilities: {
          submit: allowed('submit'),
          readQuestions: denied('readQuestions', 'grant_revoked'),
          reconcile: allowed('reconcile'),
        },
      }),
    ],
    [
      'reconcile_not_allowed',
      facts({
        capabilities: {
          submit: allowed('submit'),
          readQuestions: allowed('readQuestions'),
          reconcile: denied('reconcile', 'grant_missing'),
        },
      }),
    ],
    ['job_not_active', facts({ job: { status: 'expired', fresh: true } })],
    ['job_not_active', facts({ job: { status: 'stale', fresh: false } })],
    ['job_not_fresh', facts({ job: { status: 'active', fresh: false } })],
    ['draft_missing', facts({ draft: null })],
    ['answers_need_review', facts({ draft: { requiredNeedsReview: 1 } })],
    ['cv_not_selected', facts({ cv: null })],
    ['cv_not_parsed', facts({ cv: { status: 'needs_manual' } })],
    ['already_submitted', facts({ hasReceipt: true })],
    ['already_reported_manually', facts({ hasManualReport: true })],
  ] as const)('blocks with %s', (blocker, input_) => {
    const result = autoEligibility(input_);
    expect(result.eligible).toBe(false);
    expect(result.blockers).toEqual([blocker]);
  });

  it('reports why the policy refused and lists several blockers in a fixed order', () => {
    const result = autoEligibility(
      facts({
        status: 'needs_review',
        capabilities: {
          submit: denied('submit', 'grant_revoked'),
          readQuestions: denied('readQuestions', 'grant_revoked'),
          reconcile: denied('reconcile', 'grant_missing'),
        },
        cv: null,
      }),
    );
    expect(result.blockers).toEqual([
      'status_not_draft_ready',
      'submit_not_allowed',
      'read_questions_not_allowed',
      'reconcile_not_allowed',
      'cv_not_selected',
    ]);
    expect(result.policyReasons).toEqual(['grant_revoked', 'grant_missing']);
  });

  it('an "easy" user label never verifies a route', () => {
    expect(isRouteVerified(verified)).toBe(true);
    expect(isRouteVerified({ type: 'native', evidence: { source: 'user_label', detail: '' } })).toBe(false);
    expect(isRouteVerified({ type: 'unknown', evidence: { source: 'none', detail: '' } })).toBe(false);
  });

  it('describes every blocker', () => {
    for (const blocker of AUTO_BLOCKERS) expect(describeAutoBlocker(blocker)).not.toBe('');
  });

  it('describes blockers in plain words a candidate understands (they are shown as they are)', () => {
    for (const blocker of AUTO_BLOCKERS) {
      expect(describeAutoBlocker(blocker)).not.toMatch(
        /\b(route|integration|draft|permitted|posting|submission|tenant|provider)\b/i,
      );
    }
  });
});

describe('idempotency key', () => {
  const USER = '0d6f8c0e-5a55-4b0e-9a57-1f2e3d4c5b6a';
  const JOB = '5c1e2d3f-7a8b-4c9d-8e0f-1a2b3c4d5e6f';

  it('joins the five identifiers with a pipe, in the documented order', () => {
    expect(idempotencyKeyInput(USER, JOB, 'sample_employer', 'acme-demo', 'se-1002')).toBe(
      `${USER}|${JOB}|sample_employer|acme-demo|se-1002`,
    );
  });

  it('is the same for every attempt and different for another job, tenant or user', () => {
    const base = idempotencyKeyInput(USER, JOB, 'sample_employer', 'acme-demo', 'se-1002');
    expect(idempotencyKeyInput(USER, JOB, 'sample_employer', 'acme-demo', 'se-1002')).toBe(base);
    expect(idempotencyKeyInput(USER, JOB, 'sample_employer', 'acme-demo', 'se-1003')).not.toBe(base);
    expect(idempotencyKeyInput(USER, JOB, 'sample_employer', 'other', 'se-1002')).not.toBe(base);
    expect(idempotencyKeyInput(JOB, USER, 'sample_employer', 'acme-demo', 'se-1002')).not.toBe(base);
  });

  it('cannot be made to collide by a separator inside a provider-chosen id', () => {
    expect(idempotencyKeyInput(USER, JOB, 'sample_employer', 'a|b', 'c')).not.toBe(
      idempotencyKeyInput(USER, JOB, 'sample_employer', 'a', 'b|c'),
    );
  });

  it('builds the key from the hash: jaa- plus 40 hex characters', () => {
    const hash = 'ab'.repeat(32);
    expect(idempotencyKeyFromHash(hash)).toBe(`jaa-${'ab'.repeat(20)}`);
    expect(() => idempotencyKeyFromHash('xyz')).toThrow(RangeError);
  });
});
