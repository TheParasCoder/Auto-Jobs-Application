import type { PortalList } from '@jaa/contracts';
import { countryName, effectiveTitles, isCountryCode } from '@jaa/domain';
import { portalCards } from '@jaa/providers';

import type { AppContext } from '../context';
import { loadPreferences } from '../preferences';
import { loadApprovedProfileData } from './candidate';

/**
 * `portalsList`: the four portal cards. Link data only, built from the candidate's first target title
 * and location; nothing is requested from any site and the source filter plays no part.
 */
export async function listPortals(ctx: AppContext, userId: string): Promise<PortalList> {
  const preferences = await loadPreferences(ctx.db, userId);
  const { titles } = effectiveTitles(preferences, await loadApprovedProfileData(ctx.db, userId));
  const place = preferences.locations[0];
  const location =
    place === undefined
      ? null
      : (place.city ?? (isCountryCode(place.country) ? countryName(place.country) : null));
  return { portals: portalCards({ keywords: titles[0] ?? null, location }) };
}
