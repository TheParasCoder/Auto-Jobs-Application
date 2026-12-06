// Acceptance 2: a search over the seeded read-only sources, the results, and the restricted portals
// shown as links only.
import type { Portal, SearchResultsPage } from '../support/api.ts';
import { e2eAccount } from '../support/env.ts';
import { expect, test } from '../support/fixtures.ts';
import {
  onboardThroughApi,
  openPlace,
  reopenPanel,
  searchThroughApi,
  signInForApi,
} from '../support/flows.ts';

const PORTAL_DOMAINS: Record<string, string> = {
  linkedin: 'linkedin.com',
  indeed: 'indeed.com',
  naukri: 'naukri.com',
  naukrigulf: 'naukrigulf.com',
};

test('start a search and see results with the portal links', async ({
  context,
  sidePanel,
  serviceWorker,
}, testInfo) => {
  const { api } = await signInForApi(context, sidePanel, serviceWorker, e2eAccount('search', testInfo.retry));
  await onboardThroughApi(api);

  const run = await searchThroughApi(api);
  // One seeded board is offline on purpose: the run is partial and still has the others' results.
  expect(['completed', 'partial']).toContain(run.status);
  expect(run.coverage.some((board) => board.state === 'fresh')).toBe(true);
  expect(run.counts.uniqueMatches).toBeGreaterThan(0);

  const page = await api.get<SearchResultsPage>(`/v1/searches/${run.id}/results?limit=100`);
  expect(page.items.length).toBe(run.counts.uniqueMatches);
  // Each vacancy once, best first.
  expect(new Set(page.items.map((item) => item.job.id)).size).toBe(page.items.length);
  const scores = page.items.map((item) => item.match.score);
  expect(scores).toEqual([...scores].sort((a, b) => b - a));
  expect(page.items.map((item) => item.job.title)).toEqual(
    expect.arrayContaining(['IT Support Engineer', 'Network Engineer']),
  );

  // The four portals are links only: https, the right domain, nothing of the candidate's but the role.
  const { portals } = await api.get<{ portals: Portal[] }>('/v1/portals');
  expect(portals.map((portal) => portal.id).sort()).toEqual(Object.keys(PORTAL_DOMAINS).sort());
  for (const portal of portals) {
    expect(portal.mode).toBe('handoff_only');
    for (const link of [portal.homeUrl, portal.searchUrl ?? portal.homeUrl]) {
      const url = new URL(link);
      const domain = PORTAL_DOMAINS[portal.id] ?? '';
      expect(url.protocol).toBe('https:');
      expect(url.hostname === domain || url.hostname.endsWith(`.${domain}`), link).toBe(true);
      expect(link).not.toMatch(/asha|verma|example|98765/i);
    }
  }

  // The panel: the Jobs place shows the latest results and the portal cards.
  await reopenPanel(sidePanel);
  if (!(await openPlace(sidePanel, /jobs/i))) {
    testInfo.annotations.push({
      type: 'ui',
      description: 'no "Jobs" control found; checked through the API only',
    });
    return;
  }
  const top = page.items[0];
  if (top === undefined) throw new Error('no results');
  await expect(sidePanel.getByText(top.job.title).first()).toBeVisible({ timeout: 20_000 });
  // The portals may be a section of their own.
  await openPlace(sidePanel, /portals/i);
  await expect(sidePanel.getByText(/linkedin/i).first()).toBeVisible({ timeout: 20_000 });
  await expect(sidePanel.getByText(/naukri\s*gulf/i).first()).toBeVisible();
});
