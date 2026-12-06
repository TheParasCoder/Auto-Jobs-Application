import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { FEED_BOARDS, FEED_SCENARIOS, feedListingPath, feedPostingId } from './boards';
import type { FeedPosting, FeedProvider } from './boards';

const DATA_DIR = new URL('./data/', import.meta.url);
const FILES = readdirSync(fileURLToPath(DATA_DIR)).filter((name) => name.endsWith('.json'));

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Hosts where each provider hosts the application itself (research brief: apply-route classification). */
const PROVIDER_HOSTED: Record<FeedProvider, readonly string[]> = {
  greenhouse: ['job-boards.greenhouse.io', 'boards.greenhouse.io'],
  lever: ['jobs.lever.co'],
  ashby: ['jobs.ashbyhq.com'],
};

function load(name: string): unknown {
  return JSON.parse(readFileSync(new URL(name, DATA_DIR), 'utf8'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function board(provider: FeedProvider, tenant: string): readonly FeedPosting[] {
  const found = FEED_BOARDS.find((entry) => entry.provider === provider && entry.tenant === tenant);
  if (found === undefined) throw new Error(`no fixture board ${provider}/${tenant}`);
  return found.postings;
}

function posting(ref: { provider: FeedProvider; tenant: string; id: string }): FeedPosting {
  const found = board(ref.provider, ref.tenant).find((entry) => feedPostingId(entry) === ref.id);
  if (found === undefined) throw new Error(`no posting ${ref.provider}/${ref.tenant}/${ref.id}`);
  return found;
}

function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('expected a string');
  return value;
}

function applyUrl(provider: FeedProvider, entry: FeedPosting): URL {
  return new URL(text(provider === 'greenhouse' ? entry['absolute_url'] : entry['applyUrl']));
}

function titleOf(provider: FeedProvider, entry: FeedPosting): string {
  return text(provider === 'lever' ? entry['text'] : entry['title']);
}

describe('feed data files', () => {
  it('has one file per seeded board that serves data', () => {
    const expected = FEED_BOARDS.filter((entry) => entry.alwaysFailsWith === null)
      .map((entry) => `${entry.provider}.${entry.tenant}.json`)
      .sort();
    expect([...FILES].sort()).toEqual(expected);
  });

  it.each(FILES.filter((name) => name.startsWith('greenhouse.')))(
    '%s has the Greenhouse list shape',
    (name) => {
      const document = load(name);
      if (!isRecord(document) || !Array.isArray(document['jobs']))
        throw new Error('expected { jobs: [...] }');
      const jobs = document['jobs'] as unknown[];
      expect(document['meta']).toEqual({ total: jobs.length });
      expect(jobs.length).toBeGreaterThan(0);
      for (const job of jobs) {
        if (!isRecord(job)) throw new Error('expected a job object');
        expect(Number.isSafeInteger(job['id'])).toBe(true);
        expect(Number.isSafeInteger(job['internal_job_id'])).toBe(true);
        expect(text(job['title'])).not.toBe('');
        expect(text(job['updated_at'])).toMatch(ISO_WITH_OFFSET);
        expect(text(job['first_published'])).toMatch(ISO_WITH_OFFSET);
        expect(text(job['company_name'])).toBe('Acme Networks');
        expect(isRecord(job['location']) && typeof job['location']['name'] === 'string').toBe(true);
        expect(new URL(text(job['absolute_url'])).protocol).toBe('https:');
        expect(job['requisition_id'] === null || typeof job['requisition_id'] === 'string').toBe(true);
        expect(job['metadata'] === null || Array.isArray(job['metadata'])).toBe(true);
        // Greenhouse content is HTML that is entity-encoded exactly once.
        expect(text(job['content'])).toContain('&lt;p&gt;');
        expect(text(job['content'])).not.toMatch(/<[a-z]/i);
        expect(Array.isArray(job['departments'])).toBe(true);
        expect(Array.isArray(job['offices'])).toBe(true);
      }
    },
  );

  it.each(FILES.filter((name) => name.startsWith('lever.')))('%s has the Lever list shape', (name) => {
    const document = load(name);
    if (!Array.isArray(document)) throw new Error('expected a bare array');
    expect(document.length).toBeGreaterThan(0);
    for (const item of document as unknown[]) {
      if (!isRecord(item)) throw new Error('expected a posting object');
      expect(text(item['id'])).toMatch(UUID);
      expect(text(item['text'])).not.toBe('');
      expect(isRecord(item['categories']) && typeof item['categories']['location'] === 'string').toBe(true);
      expect(Number.isSafeInteger(item['createdAt'])).toBe(true);
      expect(['onsite', 'on-site', 'hybrid', 'remote', 'unspecified']).toContain(item['workplaceType']);
      expect(text(item['hostedUrl'])).toMatch(/^https:\/\/jobs\.lever\.co\/[a-z0-9-]+\/[0-9a-f-]{36}$/);
      expect(item['applyUrl']).toBe(`${text(item['hostedUrl'])}/apply`);
      expect(typeof item['description']).toBe('string');
      expect(typeof item['descriptionPlain']).toBe('string');
      expect(Array.isArray(item['lists'])).toBe(true);
      expect(typeof item['additional']).toBe('string');
    }
  });

  it.each(FILES.filter((name) => name.startsWith('ashby.')))('%s has the Ashby job-board shape', (name) => {
    const document = load(name);
    if (!isRecord(document) || !Array.isArray(document['jobs'])) throw new Error('expected { jobs: [...] }');
    expect(document['apiVersion']).toBe('1');
    const jobs = document['jobs'] as unknown[];
    expect(jobs.length).toBeGreaterThan(0);
    for (const job of jobs) {
      if (!isRecord(job)) throw new Error('expected a job object');
      expect(text(job['id'])).toMatch(UUID);
      expect(text(job['title'])).not.toBe('');
      expect(typeof job['location']).toBe('string');
      expect(['OnSite', 'Remote', 'Hybrid']).toContain(job['workplaceType']);
      expect(['FullTime', 'PartTime', 'Intern', 'Contract', 'Temporary']).toContain(job['employmentType']);
      expect(text(job['publishedAt'])).toMatch(ISO_WITH_OFFSET);
      expect(job['isListed']).toBe(true);
      expect(text(job['jobUrl'])).toMatch(/^https:\/\/jobs\.ashbyhq\.com\/[a-z0-9-]+\/[0-9a-f-]{36}$/);
      expect(new URL(text(job['applyUrl'])).protocol).toBe('https:');
      expect(typeof job['descriptionHtml']).toBe('string');
      expect(typeof job['descriptionPlain']).toBe('string');
      expect(isRecord(job['compensation'])).toBe(true);
    }
  });
});

describe('seeded boards', () => {
  it('have unique provider / tenant pairs and unique posting ids', () => {
    const keys = FEED_BOARDS.map((entry) => `${entry.provider}/${entry.tenant}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of FEED_BOARDS) {
      const ids = entry.postings.map((item) => feedPostingId(item));
      expect(ids).not.toContain(null);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it('carry the postings of the fixture table', () => {
    const titles = (provider: FeedProvider, tenant: string): string[] =>
      board(provider, tenant).map((entry) => titleOf(provider, entry));

    expect(titles('greenhouse', 'acmenetworks')).toEqual([
      'Network Engineer',
      'IT Support Engineer',
      'Senior Network Security Engineer',
      'AV Support Engineer',
      'Accountant',
    ]);
    expect(titles('lever', 'globexsystems')).toEqual([
      'IT Support Engineer',
      'Desktop Support Specialist',
      'Network Administrator',
      'Marketing Manager',
    ]);
    expect(titles('ashby', 'initech')).toEqual([
      'AV Support Engineer',
      'Network Operations Engineer',
      'IT Helpdesk Technician',
      'Chef',
    ]);
    expect(titles('ashby', 'globex')).toEqual(['IT Support Engineer', 'Network Administrator']);
    expect(board('lever', 'umbrella-offline')).toEqual([]);
  });

  it('use only synthetic hosts, apart from the provider-hosted board hosts', () => {
    const allowed = new Set(Object.values(PROVIDER_HOSTED).flat());
    for (const name of FILES) {
      const urls = readFileSync(new URL(name, DATA_DIR), 'utf8').match(/https?:\/\/[^\s"'<>\\&]+/g) ?? [];
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) {
        const { hostname } = new URL(url);
        expect(
          allowed.has(hostname) || hostname.endsWith('.example') || hostname.endsWith('.invalid'),
          `${name}: ${hostname}`,
        ).toBe(true);
      }
    }
  });

  it('mix provider-hosted and employer-site apply URLs on the Greenhouse board', () => {
    const hosts = board('greenhouse', 'acmenetworks').map((entry) => applyUrl('greenhouse', entry).hostname);
    const hosted = hosts.filter((host) => PROVIDER_HOSTED.greenhouse.includes(host));
    const external = hosts.filter((host) => host === 'careers.acmenetworks.example');
    expect(hosted).toHaveLength(3);
    expect(external).toHaveLength(2);
    // Among the four network / IT roles of the table: two stay on the board, two leave for the employer site.
    expect(hosts.slice(0, 4).filter((host) => PROVIDER_HOSTED.greenhouse.includes(host))).toHaveLength(2);
  });

  it('keep every Lever application on the provider host (native route)', () => {
    for (const entry of board('lever', 'globexsystems')) {
      expect(applyUrl('lever', entry).hostname).toBe('jobs.lever.co');
    }
  });

  it('cover on-site, hybrid and remote postings', () => {
    const lever = board('lever', 'globexsystems').map((entry) => entry['workplaceType']);
    expect(lever).toEqual(expect.arrayContaining(['onsite', 'on-site', 'hybrid']));
    const ashby = board('ashby', 'initech').map((entry) => entry['workplaceType']);
    expect(ashby).toEqual(expect.arrayContaining(['OnSite', 'Hybrid', 'Remote']));
    // Ashby reports isRemote for hybrid roles too: adapters must read workplaceType.
    const hybrid = board('ashby', 'initech').find((entry) => entry['workplaceType'] === 'Hybrid');
    expect(hybrid?.['isRemote']).toBe(true);
  });
});

describe('scenarios', () => {
  it('REQ-1042 is on the Greenhouse Network Engineer posting in Dubai, and nowhere else', () => {
    const shared = posting(FEED_SCENARIOS.sharedRequisition);
    expect(shared['requisition_id']).toBe('REQ-1042');
    expect(shared['title']).toBe('Network Engineer');
    expect(shared['location']).toEqual({ name: 'Dubai, UAE' });
    expect(shared['company_name']).toBe('Acme Networks');

    const occurrences = FILES.map(
      (name) => readFileSync(new URL(name, DATA_DIR), 'utf8').split('REQ-1042').length - 1,
    );
    expect(occurrences.reduce((sum, count) => sum + count, 0)).toBe(1);
  });

  it('two sources share one canonical apply URL', () => {
    const { first, second, canonicalApplyUrl } = FEED_SCENARIOS.sharedApplyUrl;
    const firstUrl = applyUrl(first.provider, posting(first));
    const secondUrl = applyUrl(second.provider, posting(second));

    expect(firstUrl.href).toBe(canonicalApplyUrl);
    // The second source differs only by a tracking parameter that canonicalisation removes.
    expect([...secondUrl.searchParams.keys()]).toEqual(['utm_source']);
    secondUrl.search = '';
    expect(secondUrl.href).toBe(canonicalApplyUrl);
    // Its own posting page stays on the Ashby board, so only the apply URL can merge the two.
    expect(new URL(text(posting(second)['jobUrl'])).hostname).toBe('jobs.ashbyhq.com');
  });

  it('the probable duplicate has the same title and location but no shared reliable identifier', () => {
    const { first, second } = FEED_SCENARIOS.probableDuplicate;
    const lever = posting(first);
    const ashby = posting(second);
    const companyOf = (ref: { provider: FeedProvider; tenant: string }): string | undefined =>
      FEED_BOARDS.find((entry) => entry.provider === ref.provider && entry.tenant === ref.tenant)
        ?.companyName;

    expect(companyOf(first)).toBe('Globex Systems');
    expect(companyOf(second)).toBe('Globex Systems');
    expect(ashby['title']).toBe(lever['text']);
    expect(ashby['location']).toBe((lever['categories'] as Record<string, unknown>)['location']);

    const leverUrls = [text(lever['hostedUrl']), text(lever['applyUrl'])];
    const ashbyUrls = [text(ashby['jobUrl']), text(ashby['applyUrl'])];
    expect(leverUrls.filter((url) => ashbyUrls.includes(url))).toEqual([]);
    expect(ashby['applyUrl']).toBe(`${text(ashby['jobUrl'])}/application`);
    expect(ashby['id']).not.toBe(lever['id']);
  });

  it('states Ashby compensation in AED per month', () => {
    const compensation = posting(FEED_SCENARIOS.aedMonthlyCompensation)['compensation'] as {
      compensationTierSummary: string;
      summaryComponents: Record<string, unknown>[];
    };
    expect(compensation.compensationTierSummary).toContain('AED');
    expect(compensation.summaryComponents).toEqual([
      {
        compensationType: 'Salary',
        interval: '1 MONTH',
        currencyCode: 'AED',
        minValue: 9000,
        maxValue: 12000,
      },
    ]);
  });

  it('states a Lever salary range in INR per year', () => {
    expect(posting(FEED_SCENARIOS.inrYearlySalary)['salaryRange']).toEqual({
      min: 1800000,
      max: 2400000,
      currency: 'INR',
      interval: 'per-year-salary',
    });
  });

  it('includes unrelated roles for relevance filtering to exclude', () => {
    for (const ref of FEED_SCENARIOS.unrelated) {
      expect(titleOf(ref.provider, posting(ref))).toBe(ref.title);
    }
    expect(FEED_SCENARIOS.unrelated.map((ref) => ref.title)).toEqual([
      'Accountant',
      'Marketing Manager',
      'Chef',
    ]);
  });

  it('marks the offline board as always failing', () => {
    const { provider, tenant, status } = FEED_SCENARIOS.offlineBoard;
    const offline = FEED_BOARDS.find((entry) => entry.provider === provider && entry.tenant === tenant);
    expect(offline?.alwaysFailsWith).toBe(status);
    expect(FEED_BOARDS.filter((entry) => entry.alwaysFailsWith !== null)).toHaveLength(1);
  });

  it('builds the listing paths of the three providers', () => {
    expect(feedListingPath('greenhouse', 'acmenetworks')).toBe('/greenhouse/v1/boards/acmenetworks/jobs');
    expect(feedListingPath('lever', 'globexsystems')).toBe('/lever/v0/postings/globexsystems');
    expect(feedListingPath('ashby', 'initech')).toBe('/ashby/posting-api/job-board/initech');
  });
});
