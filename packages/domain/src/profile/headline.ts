import type { ProfileData } from '@jaa/contracts';

import { displayTitle } from '../roles/normalize-title';
import { truncate } from '../text/whitespace';

const MAX_HEADLINE = 300;

/**
 * A résumé headline such as "IT Support Engineer · 6 years", from the most recent role and the
 * total experience. Pass the candidate-confirmed months (`experience.total` answer) when there is
 * one; otherwise the profile's own suggestion is used. Null when the profile has no role.
 * A suggestion only: the candidate decides what the headline says.
 */
export function headlineSuggestion(
  profile: ProfileData,
  confirmedTotalMonths?: number | null,
): string | null {
  const latest = profile.roles
    .map((role, position) => ({
      role,
      position,
      key: role.end === 'present' ? '9999-12' : (role.end ?? role.start ?? '0000-00'),
    }))
    .sort((a, b) => (a.key === b.key ? a.position - b.position : a.key < b.key ? 1 : -1))[0]?.role;
  if (latest === undefined) return null;
  const title = displayTitle(latest.title);
  if (title === '') return null;
  const months = confirmedTotalMonths ?? profile.experience.suggestedTotalMonths;
  const years = months === null ? 0 : Math.floor(months / 12);
  const text = years >= 1 ? `${title} · ${years} ${years === 1 ? 'year' : 'years'}` : title;
  return truncate(text, MAX_HEADLINE);
}
