// The production artifact gate must name every fixture id that could leak into a bundle. The fixtures
// package is not a dependency of the extension, so its sources are read as text here: a board or
// tenant added there fails this test until scripts/verify-artifact.ts lists it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PRODUCTION_FORBIDDEN_STRINGS, SCHEMA_LIBRARY_MARKERS } from '../scripts/verify-artifact';

const fixtureSource = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(`../../../fixtures/src/${relative}`, import.meta.url)), 'utf8');

const isForbidden = (value: string): boolean =>
  PRODUCTION_FORBIDDEN_STRINGS.some((forbidden) => value.toLowerCase().includes(forbidden.toLowerCase()));

describe('production forbidden strings', () => {
  it('cover every seeded feed board', () => {
    const tenants = [...fixtureSource('feeds/boards.ts').matchAll(/tenant: '([^']+)'/g)].map(
      (match) => match[1] ?? '',
    );
    expect(tenants.length).toBeGreaterThanOrEqual(5);
    for (const tenant of tenants) {
      expect(isForbidden(tenant), `fixture board "${tenant}" is not in PRODUCTION_FORBIDDEN_STRINGS`).toBe(
        true,
      );
    }
  });

  it('cover the sample employer tenant and the fixture provider id', () => {
    const tenant = /SAMPLE_EMPLOYER_TENANT_ID = '([^']+)'/.exec(
      fixtureSource('sample-employer/data.ts'),
    )?.[1];
    expect(tenant).toBeDefined();
    expect(isForbidden(tenant ?? '')).toBe(true);
    expect(isForbidden('sample_employer')).toBe(true);
  });

  it('keep the loopback names and the dev sign-in route', () => {
    for (const value of ['http://localhost:8787', 'http://127.0.0.1:8787', '/v1/auth/dev/start']) {
      expect(isForbidden(value)).toBe(true);
    }
  });

  it('name the schema library markers that no target may bundle', () => {
    expect(SCHEMA_LIBRARY_MARKERS).toEqual(expect.arrayContaining(['ZodError', 'safeParse']));
  });
});
