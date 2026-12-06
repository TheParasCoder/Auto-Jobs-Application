import type { ProfileData } from '@jaa/contracts';

import { skillLabel } from '../skills/find';
import { truncate } from '../text/whitespace';

import { ROLE_FAMILIES } from './families';
import { displayTitle, normalizeTitle } from './normalize-title';

export interface TitleSuggestion {
  title: string;
  /** Why the title is suggested; safe to show to the candidate. */
  reason: string;
}

const MAX_TITLE = 300;
const MAX_REASON = 300;
/** A family is suggested only when the candidate has at least this many of its related skills. */
const MIN_FAMILY_SKILLS = 2;

type Role = ProfileData['roles'][number];

/** Sort key of a role's recency: a current role sorts after every dated one. */
function recencyKey(role: Role): string {
  if (role.end === 'present') return `9999-12|${role.start ?? ''}`;
  return `${role.end ?? role.start ?? '0000-00'}|${role.start ?? ''}`;
}

function roleReason(role: Role): string {
  const where = role.employer !== null && role.employer.trim() !== '' ? ` at ${role.employer.trim()}` : '';
  if (role.end === 'present') return `Your current role${where}`;
  const when =
    role.start !== null && role.end !== null
      ? ` (${role.start} to ${role.end})`
      : role.end !== null
        ? ` (until ${role.end})`
        : '';
  return `Your previous role${where}${when}`;
}

/**
 * Ranked job titles to search for: first the candidate's confirmed roles (most recent first), then
 * role families whose related skills the candidate has (confirmed or backed by CV evidence), most
 * shared skills first. Explicit target titles in the preferences always override these.
 */
export function suggestTitles(profile: ProfileData, max = 8): TitleSuggestion[] {
  const suggestions: TitleSuggestion[] = [];
  const seen = new Set<string>();
  const add = (title: string, reason: string): void => {
    const shown = truncate(displayTitle(title), MAX_TITLE);
    const key = normalizeTitle(shown);
    if (key === '' || seen.has(key)) return;
    seen.add(key);
    suggestions.push({ title: shown, reason: truncate(reason, MAX_REASON) });
  };

  const roles = profile.roles
    .filter((role) => role.confirmed)
    .map((role, position) => ({ role, position, key: recencyKey(role) }))
    .sort((a, b) => (a.key === b.key ? a.position - b.position : a.key < b.key ? 1 : -1));
  for (const { role } of roles) add(role.title, roleReason(role));

  const owned = new Set<string>();
  for (const skill of profile.skills) {
    if (skill.confirmed || skill.evidence.length > 0) owned.add(skill.skillId);
  }
  const families = ROLE_FAMILIES.map((family, position) => ({
    family,
    position,
    shared: family.relatedSkillIds.filter((id) => owned.has(id)),
  }))
    .filter((entry) => entry.shared.length >= MIN_FAMILY_SKILLS)
    .sort((a, b) => b.shared.length - a.shared.length || a.position - b.position);
  for (const { family, shared } of families) {
    const names = shared.slice(0, 4).map(skillLabel).join(', ');
    const more = shared.length > 4 ? ` and ${shared.length - 4} more` : '';
    add(family.title, `Matches ${shared.length} of your skills: ${names}${more}`);
  }

  return suggestions.slice(0, Math.max(0, Math.floor(max)));
}
