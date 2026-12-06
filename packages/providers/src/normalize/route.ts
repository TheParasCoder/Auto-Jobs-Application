import type { RouteInfo } from '@jaa/contracts';

export type FeedProviderId = 'greenhouse' | 'lever' | 'ashby';

/** Hosts of the provider-hosted job boards: an application that starts there stays there. */
export const PROVIDER_HOSTED_BOARD_HOSTS: Readonly<Record<FeedProviderId, readonly string[]>> = {
  greenhouse: [
    'job-boards.greenhouse.io',
    'boards.greenhouse.io',
    'job-boards.eu.greenhouse.io',
    'boards.eu.greenhouse.io',
  ],
  lever: ['jobs.lever.co', 'jobs.eu.lever.co'],
  ashby: ['jobs.ashbyhq.com'],
};

/**
 * The route a posting's own metadata proves, and nothing more: the apply link is on the provider's
 * board host -> native; on any other host -> external; no usable apply link -> unknown. The link is
 * only compared, never fetched. This evidence can never make a job eligible for auto-submit.
 */
export function classifyRoute(provider: FeedProviderId, applyUrl: string | null): RouteInfo {
  if (applyUrl === null) {
    return { type: 'unknown', evidence: { source: 'none', detail: 'The source gave no usable apply link.' } };
  }
  let url: URL;
  try {
    url = new URL(applyUrl);
  } catch {
    return { type: 'unknown', evidence: { source: 'none', detail: 'The source gave no usable apply link.' } };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol === 'https:' && PROVIDER_HOSTED_BOARD_HOSTS[provider].includes(host)) {
    return {
      type: 'native',
      evidence: {
        source: 'source_metadata',
        detail: `The apply link stays on the provider-hosted board (${host}).`,
      },
    };
  }
  return {
    type: 'external',
    evidence: { source: 'source_metadata', detail: `The apply link leaves the job board for ${host}.` },
  };
}
