// The API as the extension calls it, from the test process: the bearer token is the one the extension
// stored in chrome.storage.session after a real sign-in, and every request carries the extension's
// Origin (the API refuses writes from anywhere else). Most of each flow is driven from here; the UI is
// asserted at the key points only, because the panel's copy and layout change often.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { API_ORIGIN, EXTENSION_ORIGIN } from './env.ts';

/** Routes whose writes must carry an Idempotency-Key (route-meta `idempotencyKey: 'required'`). */
const KEYED = [
  /^POST \/v1\/searches$/,
  /^POST \/v1\/jobs\/manual$/,
  /^POST \/v1\/applications$/,
  /^POST \/v1\/applications\/[^/]+\/manual-report$/,
  /^POST \/v1\/auto-runs$/,
];

export class ApiFailure extends Error {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly body: unknown;

  constructor(method: string, path: string, status: number, body: unknown) {
    super(`${method} ${path} -> ${String(status)} ${JSON.stringify(body).slice(0, 500)}`);
    this.name = 'ApiFailure';
    this.method = method;
    this.path = path;
    this.status = status;
    this.body = body;
  }
}

export interface RequestOptions {
  body?: unknown;
  /** The statuses that count as success. Default: any 2xx. */
  expect?: readonly number[];
}

export class Api {
  readonly #accessToken: string;

  constructor(accessToken: string) {
    this.#accessToken = accessToken;
  }

  async request<T>(method: string, route: string, options: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.#accessToken}`,
      origin: EXTENSION_ORIGIN,
      accept: 'application/json',
    };
    if (KEYED.some((pattern) => pattern.test(`${method} ${route}`))) {
      headers['idempotency-key'] = `e2e-${randomUUID()}`;
    }
    let body: string | FormData | undefined;
    if (options.body instanceof FormData) body = options.body;
    else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${API_ORIGIN}${route}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    const parsed: unknown = text === '' ? null : safeJson(text);
    const ok = options.expect === undefined ? response.ok : options.expect.includes(response.status);
    if (!ok) throw new ApiFailure(method, route, response.status, parsed);
    return parsed as T;
  }

  get<T>(route: string, options?: RequestOptions): Promise<T> {
    return this.request<T>('GET', route, options);
  }

  post<T>(route: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', route, { ...options, body });
  }

  put<T>(route: string, body: unknown): Promise<T> {
    return this.request<T>('PUT', route, { body });
  }

  /** Status code only (for 404 checks and the like). */
  async status(method: string, route: string): Promise<number> {
    try {
      await this.request(method, route, { expect: [] });
      return 200;
    } catch (error) {
      if (error instanceof ApiFailure) return error.status;
      throw error;
    }
  }

  async uploadCv(file: string): Promise<Resume> {
    const bytes = await readFile(file);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: 'application/pdf' }), path.basename(file));
    return this.request<Resume>('POST', '/v1/resumes', { body: form, expect: [201, 202] });
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Polls `read` until `done` holds (or throws after `timeoutMs`); returns the last value. */
export async function waitFor<T>(
  what: string,
  read: () => Promise<T>,
  done: (value: T) => boolean,
  { timeoutMs = 60_000, intervalMs = 250 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: T = await read();
  while (!done(last)) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}; last value: ${JSON.stringify(last).slice(0, 800)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    last = await read();
  }
  return last;
}

// --- The response shapes the tests read (a subset of @jaa/contracts) ---------------------------

export interface User {
  id: string;
  email: string;
  displayName: string | null;
}

export interface Me {
  user: User;
  onboarding: {
    hasParsedCv: boolean;
    activeCvId: string | null;
    hasApprovedProfile: boolean;
    questionnaireComplete: boolean;
    complete: boolean;
  };
  features: { submissionsEnabled: boolean } & Record<string, unknown>;
}

export interface Resume {
  id: string;
  status: string;
  statusReason: string | null;
  isActive: boolean;
}

interface Field<T> {
  value: T;
  origin: string;
  evidence: { text: string }[];
}

export interface ResumeExtraction {
  proposalStatus: string;
  data: {
    contact: { fullName: Field<string | null>; email: Field<string | null>; phone: Field<string | null> };
    roles: { title: string }[];
    experience: { suggestedTotalMonths: number | null };
  };
}

export interface ProfileState {
  pendingProposals: { resumeId: string; extractionId: string }[];
}

export interface ProfileRevision {
  id: string;
  status: string;
  version: number;
  data: { experience: { suggestedTotalMonths: number | null } } & Record<string, unknown>;
}

export interface PreferencesDocument {
  data: Record<string, unknown>;
  version: number;
}

export interface JobSummary {
  id: string;
  title: string;
  company: string;
  locationText: string | null;
  route: { type: string };
}

export interface JobDetail extends JobSummary {
  sources: { provider: string; tenant: string; sourceJobId: string; url: string }[];
  autoEligibility: { eligible: boolean; blockers: string[] };
}

export interface SearchRun {
  id: string;
  status: string;
  counts: {
    postingsFound: number;
    uniqueMatches: number;
    ready: number;
    needsReview: number;
    excluded: number;
  };
  coverage: { boardId: string; state: string }[];
}

export interface SearchResultItem {
  job: JobSummary;
  aliasCount: number;
  match: { score: number; classification: string; autoEligible: boolean };
}

export interface SearchResultsPage {
  items: SearchResultItem[];
  nextCursor: string | null;
}

export interface Portal {
  id: string;
  name: string;
  homeUrl: string;
  searchUrl: string | null;
  mode: string;
}

export interface Application {
  id: string;
  status: string;
  statusReason: string | null;
  bucket: string;
  mode: string | null;
  submittedAt: string | null;
  manualReportedAt: string | null;
}

export interface ApplicationDetail extends Application {
  draft: {
    fieldsSource: string;
    answers: { questionId: string; status: string; value?: unknown }[];
  } | null;
  autoEligibility: { eligible: boolean; blockers: string[] };
  receipt: unknown;
}

export interface Counters {
  applications: {
    ready: number;
    needsReview: number;
    inProgress: number;
    confirmedSubmitted: number;
    manuallyReported: number;
  };
}

export interface AutoRunPreview {
  eligible: { applicationId: string; provider: string; tenant: string }[];
  notEligible: { applicationId: string; blockers: string[] }[];
  caps: { perRun: number; perDay: number; remainingToday: number };
  defaultExpiresAt: string;
  consent: { textVersion: string; text: string };
}

export interface AutoRun {
  id: string;
  status: string;
  sentCount: number;
  items: { applicationId: string; state: string; applicationStatus: string }[];
}

export interface Receipt {
  provider: string;
  tenant: string;
  providerReceiptId: string;
  summary: Record<string, unknown>;
}

export interface SampleEmployerStats {
  totalPosts: number;
  acceptedTotal: number;
  acceptedByKey: Record<string, number>;
}
