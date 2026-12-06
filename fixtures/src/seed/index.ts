import type { Capability, ProviderId } from '@jaa/contracts/enums';

/** A dev sign-in identity (issuer + subject); no profile is pre-created: the demo starts with the CV upload. */
export interface SeedUser {
  readonly subject: string;
  readonly email: string;
  readonly displayName: string;
}

/** One `source_boards` row. The base URL is not part of the seed: fixture boards are fetched from `FIXTURES_BASE_URL`. */
export interface SeedBoard {
  readonly provider: ProviderId;
  /** Greenhouse board token, Lever site, Ashby job-board name or sample employer tenant. */
  readonly tenant: string;
  readonly companyName: string;
  /** Lever instance (`us` | `eu`); null for every other provider. */
  readonly region: 'us' | 'eu' | null;
  readonly enabled: boolean;
  readonly refreshIntervalSeconds: number;
  readonly isFixture: true;
  readonly allowedUseNote: string;
}

/** One `provider_grants` row; the seed applies it with the current environment and no expiry. */
export interface SeedGrant {
  readonly provider: ProviderId;
  readonly tenant: string;
  readonly capability: Capability;
  readonly scope: Readonly<Record<string, never>>;
  readonly isFixture: true;
  readonly grantedBy: string;
  readonly evidenceRef: string;
}

export interface SeedData {
  /** Issuer of the dev sign-in identities. */
  readonly issuer: string;
  readonly users: readonly SeedUser[];
  /** The provider feed fixture boards (served by `@jaa/fixtures/feeds`). */
  readonly boards: readonly SeedBoard[];
  /** The owned sample employer board (served by `@jaa/fixtures/sample-employer`), seeded like a board. */
  readonly sampleEmployer: SeedBoard;
  readonly grants: readonly SeedGrant[];
}

const FIXTURE_REFRESH_INTERVAL_SECONDS = 3600;
const FEED_ALLOWED_USE_NOTE =
  'Synthetic fixture feed owned by this project (fixtures/src/feeds); it is not a real employer board.';
const SAMPLE_EMPLOYER_ALLOWED_USE_NOTE =
  'Sample employer service owned by this project (fixtures/src/sample-employer); it is not a real employer.';

function feedBoard(
  provider: ProviderId,
  tenant: string,
  companyName: string,
  region: SeedBoard['region'] = null,
): SeedBoard {
  return {
    provider,
    tenant,
    companyName,
    region,
    enabled: true,
    refreshIntervalSeconds: FIXTURE_REFRESH_INTERVAL_SECONDS,
    isFixture: true,
    allowedUseNote: FEED_ALLOWED_USE_NOTE,
  };
}

const SAMPLE_EMPLOYER: SeedBoard = {
  provider: 'sample_employer',
  tenant: 'acme-demo',
  companyName: 'Acme Networks',
  region: null,
  enabled: true,
  refreshIntervalSeconds: FIXTURE_REFRESH_INTERVAL_SECONDS,
  isFixture: true,
  allowedUseNote: SAMPLE_EMPLOYER_ALLOWED_USE_NOTE,
};

/** The capabilities the sample employer integration is granted in non-production environments. */
const SAMPLE_EMPLOYER_CAPABILITIES = [
  'discover',
  'readQuestions',
  'submit',
  'reconcile',
] as const satisfies readonly Capability[];

export const SEED: SeedData = {
  issuer: 'https://dev-auth.jaa.invalid',
  users: [
    { subject: 'demo-candidate-1', email: 'asha.verma@example.com', displayName: 'Asha Verma' },
    { subject: 'demo-candidate-2', email: 'rohan.mehta@example.com', displayName: 'Rohan Mehta' },
  ],
  boards: [
    feedBoard('greenhouse', 'acmenetworks', 'Acme Networks'),
    feedBoard('lever', 'globexsystems', 'Globex Systems', 'us'),
    feedBoard('ashby', 'initech', 'Initech'),
    feedBoard('ashby', 'globex', 'Globex Systems'),
    // Always answers 503: the demo's partial source error.
    feedBoard('lever', 'umbrella-offline', 'Umbrella Facilities', 'us'),
  ],
  sampleEmployer: SAMPLE_EMPLOYER,
  grants: SAMPLE_EMPLOYER_CAPABILITIES.map((capability) => ({
    provider: SAMPLE_EMPLOYER.provider,
    tenant: SAMPLE_EMPLOYER.tenant,
    capability,
    scope: {},
    isFixture: true,
    grantedBy: 'seed',
    evidenceRef: 'fixtures/src/sample-employer/README.md',
  })),
};
