// Values shared by the Playwright config, the stack server and the tests. No @jaa imports here: the
// tests talk to the product only through the browser and HTTP, like a user and the extension do.
import path from 'node:path';

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
export const E2E_ROOT = path.resolve(import.meta.dirname, '..');

/** Fixed: the local-test extension build hard-codes this API origin (host permissions and CSP). */
export const API_PORT = 8787;
export const FIXTURES_PORT = 8790;
export const API_ORIGIN = `http://127.0.0.1:${String(API_PORT)}`;
export const FIXTURES_ORIGIN = `http://127.0.0.1:${String(FIXTURES_PORT)}`;

/** The id `apps/extension/keys/local-test.json` fixes for the local-test build. */
export const EXTENSION_ID = 'ipngbpodffdgeojggndeniocjnnmohdg';
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

/** Where globalSetup builds the unpacked local-test extension (`--out-root`), unless E2E_EXTENSION_DIR is set. */
export const EXTENSION_BUILD_ROOT = path.join(E2E_ROOT, '.extension');
export const EXTENSION_DIR =
  process.env['E2E_EXTENSION_DIR'] !== undefined && process.env['E2E_EXTENSION_DIR'] !== ''
    ? path.resolve(REPO_ROOT, process.env['E2E_EXTENSION_DIR'])
    : path.join(EXTENSION_BUILD_ROOT, 'dist', 'local-test');

/** The synthetic CV of the fixtures (Asha Verma, two pages, one column). */
export const CV_FILE = path.join(REPO_ROOT, 'fixtures', 'cv', 'asha-verma-single-column.pdf');
export const CV_PERSON = {
  fullName: 'Asha Verma',
  email: 'asha.verma@example.com',
  phone: '+91 98765 43210',
} as const;

/**
 * Key of the sample employer's control endpoint for this run only: a synthetic value, not a secret,
 * passed to the stack through SAMPLE_EMPLOYER_API_KEY.
 */
export const SAMPLE_EMPLOYER_KEY = 'e2e-sample-employer-synthetic-value'; // gitleaks:allow

/** Printed by the stack server once the extra accounts exist; Playwright waits for it. */
export const STACK_READY_LINE = 'E2E stack ready';

/** The seeded demo account of the build (dev sign-in subject). */
export const DEMO_ACCOUNT = {
  subject: 'demo-candidate-1',
  displayName: 'Asha Verma',
  email: 'asha.verma@example.com',
} as const;

/** One fresh account per test and retry attempt, so tests never share server-side state. */
export const E2E_ROLES = ['upload', 'search', 'manual', 'auto', 'restart', 'journey'] as const;
export type E2eRole = (typeof E2E_ROLES)[number];
/** Attempts per role that get their own account (first run + retries). */
export const ACCOUNTS_PER_ROLE = 2;

export interface E2eAccount {
  subject: string;
  displayName: string;
  email: string;
}

export function e2eAccount(role: E2eRole, attempt = 0): E2eAccount {
  const slot = Math.min(attempt, ACCOUNTS_PER_ROLE - 1);
  const subject = `e2e-${role}-${String(slot)}`;
  const label = `${role[0]?.toUpperCase() ?? ''}${role.slice(1)}`;
  return {
    subject,
    displayName: `E2E ${label} Candidate ${String(slot)}`,
    email: `${subject}@example.test`,
  };
}

export function allE2eAccounts(): E2eAccount[] {
  return E2E_ROLES.flatMap((role) =>
    Array.from({ length: ACCOUNTS_PER_ROLE }, (_, attempt) => e2eAccount(role, attempt)),
  );
}
