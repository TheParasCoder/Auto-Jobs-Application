import type { Preferences, ProfileData, RouteFilter, RouteInfo, RouteLabel } from '@jaa/contracts';

import { suggestTitles } from '../roles/suggest-titles';

/**
 * The route the filters and badges use. A route the integration verified is never overridden; a
 * candidate's own label replaces weaker evidence and is marked `user_label`, which can qualify a
 * job for Easy / on-site but never for auto-submit.
 */
export function effectiveRoute(
  job: RouteInfo | { route: RouteInfo },
  userLabel: RouteLabel | null | undefined,
): RouteInfo {
  const source = 'route' in job ? job.route : job;
  if (userLabel === null || userLabel === undefined) return source;
  if (source.evidence.source === 'integration_verified') return source;
  return {
    type: userLabel,
    evidence: {
      source: 'user_label',
      detail:
        userLabel === 'native'
          ? 'You marked this job as applied for on the site where it is listed.'
          : 'You marked this job as applied for on another site.',
    },
  };
}

/** Easy / on-site shows native routes only; All shows every route (each with its badge). */
export function routeMatchesFilter(route: RouteInfo, filter: RouteFilter): boolean {
  return filter === 'all' || route.type === 'native';
}

export interface EffectiveTitles {
  titles: string[];
  source: 'explicit' | 'suggested';
}

/** Explicit target titles always win; CV suggestions are used only when there are none and the candidate allows it. */
export function effectiveTitles(preferences: Preferences, profile: ProfileData | null): EffectiveTitles {
  const explicit = preferences.targetTitles.map((t) => t.trim()).filter((t) => t !== '');
  if (explicit.length > 0) return { titles: explicit, source: 'explicit' };
  if (!preferences.useSuggestedTitles || profile === null) return { titles: [], source: 'suggested' };
  return { titles: suggestTitles(profile).map((s) => s.title), source: 'suggested' };
}
