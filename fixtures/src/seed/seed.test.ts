import { readFileSync } from 'node:fs';

import { CAPABILITIES, PROVIDER_IDS } from '@jaa/contracts/enums';
import { describe, expect, it } from 'vitest';

import { FEED_BOARDS } from '../feeds/index';

import { SEED } from './index';

/** Board identifier rule of the provider adapters (research brief: fixed hostnames and board identifiers). */
const BOARD_ID = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,98}[A-Za-z0-9])?$/;

const key = (entry: { provider: string; tenant: string }): string => `${entry.provider}/${entry.tenant}`;

describe('SEED', () => {
  it('uses the dev sign-in issuer and the two demo candidates', () => {
    expect(SEED.issuer).toBe('https://dev-auth.jaa.invalid');
    expect(SEED.users).toEqual([
      { subject: 'demo-candidate-1', email: 'asha.verma@example.com', displayName: 'Asha Verma' },
      { subject: 'demo-candidate-2', email: 'rohan.mehta@example.com', displayName: 'Rohan Mehta' },
    ]);
    expect(new Set(SEED.users.map((user) => user.subject)).size).toBe(SEED.users.length);
    expect(new Set(SEED.users.map((user) => user.email)).size).toBe(SEED.users.length);
  });

  it('seeds exactly the boards the feed fixtures serve', () => {
    expect(SEED.boards.map(key).sort()).toEqual(FEED_BOARDS.map(key).sort());
    for (const board of SEED.boards) {
      const fixture = FEED_BOARDS.find((entry) => key(entry) === key(board));
      expect(fixture?.companyName, key(board)).toBe(board.companyName);
    }
  });

  it('has unique, well-formed tenants per provider', () => {
    const all = [...SEED.boards, SEED.sampleEmployer];
    expect(new Set(all.map(key)).size).toBe(all.length);
    for (const board of all) {
      expect(PROVIDER_IDS).toContain(board.provider);
      expect(board.tenant).toMatch(BOARD_ID);
      expect(board.companyName).not.toBe('');
    }
  });

  it('marks every board as an enabled fixture with an allowed-use note and a sane refresh interval', () => {
    for (const board of [...SEED.boards, SEED.sampleEmployer]) {
      expect(board.isFixture).toBe(true);
      expect(board.enabled).toBe(true);
      expect(board.allowedUseNote.length).toBeGreaterThan(20);
      expect(Number.isInteger(board.refreshIntervalSeconds)).toBe(true);
      expect(board.refreshIntervalSeconds).toBeGreaterThanOrEqual(3600);
      // Only Lever has regional instances.
      expect(board.region === null).toBe(board.provider !== 'lever');
    }
  });

  it('describes the sample employer', () => {
    expect(SEED.sampleEmployer).toMatchObject({
      provider: 'sample_employer',
      tenant: 'acme-demo',
      companyName: 'Acme Networks',
    });
    // The feed boards are public listing feeds only: the sample employer is not one of them.
    expect(SEED.boards.map((board) => board.provider)).not.toContain('sample_employer');
  });

  it('grants the sample employer exactly discover, readQuestions, submit and reconcile', () => {
    expect(SEED.grants.map((grant) => grant.capability)).toEqual([
      'discover',
      'readQuestions',
      'submit',
      'reconcile',
    ]);
    for (const grant of SEED.grants) {
      expect(CAPABILITIES).toContain(grant.capability);
      expect(key(grant)).toBe(key(SEED.sampleEmployer));
      expect(grant.isFixture).toBe(true);
      expect(grant.scope).toEqual({});
      expect(grant.grantedBy).toBe('seed');
    }
  });

  it('grants nothing to the public listing feeds', () => {
    const feedKeys = new Set(SEED.boards.map(key));
    expect(SEED.grants.filter((grant) => feedKeys.has(key(grant)))).toEqual([]);
    expect(SEED.grants.map((grant) => grant.capability)).not.toContain('profileWrite');
  });

  it('is plain JSON data', () => {
    expect(JSON.parse(JSON.stringify(SEED))).toEqual(SEED);
  });
});

describe('config/boards.example.json', () => {
  const example = JSON.parse(
    readFileSync(new URL('../../../config/boards.example.json', import.meta.url), 'utf8'),
  ) as {
    _comment: string;
    boards: Record<string, unknown>[];
  };

  it('explains that allowed use is confirmed per board', () => {
    expect(example._comment).toMatch(/allowed use must be confirmed per board/i);
  });

  it('lists placeholder boards in the operator format, none of them enabled', () => {
    expect(example.boards.map((board) => board['provider'])).toEqual(['greenhouse', 'lever', 'ashby']);
    const seeded = new Set([...SEED.boards, SEED.sampleEmployer].map((board) => board.tenant));
    for (const board of example.boards) {
      expect(Object.keys(board).sort()).toEqual([
        'allowedUse',
        'companyName',
        'enabled',
        'provider',
        'refreshIntervalSeconds',
        'region',
        'tenant',
      ]);
      expect(String(board['tenant'])).toMatch(BOARD_ID);
      expect(String(board['tenant'])).toMatch(/^your-/);
      expect(seeded.has(String(board['tenant']))).toBe(false);
      expect(String(board['companyName'])).toMatch(/^Example Employer/);
      expect(board['enabled']).toBe(false);
      expect(Object.keys(board['allowedUse'] as object).sort()).toEqual(['confirmedAt', 'note']);
      expect((board['allowedUse'] as Record<string, unknown>)['confirmedAt']).toBeNull();
      expect(board['refreshIntervalSeconds']).toBe(21600);
      expect(board['region'] === null).toBe(board['provider'] !== 'lever');
    }
  });
});
