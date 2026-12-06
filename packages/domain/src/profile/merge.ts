import type { Field, ItemMeta, ProfileData, ProfileScalarPath } from '@jaa/contracts';

import { normalizeCompany } from '../dedup/company';
import { computeExperience } from '../experience/compute';
import { normalizeTitle } from '../roles/normalize-title';
import { foldKey } from '../text/fold';
// eslint-disable-next-line no-restricted-imports -- the `url` folder is ours; the rule pattern for the Node built-in `url` also matches this path segment
import { canonicalizeUrl } from '../url/canonical';

import { fieldHasValue } from './empty';

/** The candidate's choices when applying a CV proposal (`profileApplyProposal` body). */
export interface MergeDecisions {
  /** Scalar paths where the candidate chose the proposal's value over their own. */
  takeFields: readonly ProfileScalarPath[];
  /** Add list items the profile does not have yet (always unconfirmed). */
  addNewItems: boolean;
}

function mergeField<T>(
  current: Field<T>,
  proposal: Field<T>,
  path: ProfileScalarPath,
  take: ReadonlySet<ProfileScalarPath>,
): Field<T> {
  if (!fieldHasValue(proposal)) return current;
  // An explicit choice of the candidate: the proposal's value, confirmed by that choice.
  if (take.has(path)) return { ...proposal, origin: 'extracted', confirmed: true };
  if (!fieldHasValue(current)) return { ...proposal, origin: 'extracted', confirmed: false };
  // What the candidate typed or confirmed is never overwritten by a new CV.
  if (current.origin !== 'extracted' || current.confirmed) return current;
  // An older extraction nobody reviewed gives way to the newer one.
  return { ...proposal, origin: 'extracted', confirmed: false };
}

/** Normalised identity keys of list items: the same fact from two CVs must not appear twice. */
export const profileItemKeys = {
  role: (r: ProfileData['roles'][number]): string =>
    `${normalizeTitle(r.title)}|${r.employer === null ? '' : normalizeCompany(r.employer)}|${r.start ?? ''}`,
  skill: (s: ProfileData['skills'][number]): string => s.skillId.trim().toLowerCase(),
  education: (e: ProfileData['education'][number]): string =>
    `${foldKey(e.institution)}|${e.degree === null ? '' : foldKey(e.degree)}`,
  certification: (c: ProfileData['certifications'][number]): string => foldKey(c.name),
  language: (l: ProfileData['languages'][number]): string => foldKey(l.name),
  link: (l: ProfileData['contact']['links'][number]): string => canonicalizeUrl(l.url) ?? l.url.trim(),
} as const;

function mergeList<T extends ItemMeta>(
  current: readonly T[],
  proposal: readonly T[],
  keyOf: (item: T) => string,
  add: boolean,
): T[] {
  const merged = [...current];
  if (!add) return merged;
  const keys = new Set(current.map(keyOf));
  const ids = new Set(current.map((item) => item.id));
  for (const item of proposal) {
    const key = keyOf(item);
    if (keys.has(key)) continue;
    keys.add(key);
    // Ids are only stable within one profile: a proposal id may collide with an existing one.
    let id = item.id;
    for (let n = 2; ids.has(id); n += 1) id = `${item.id}-${n}`;
    ids.add(id);
    merged.push({ ...item, id, confirmed: false });
  }
  return merged;
}

/**
 * Applies a CV proposal to the current profile (10-domain section 2). A new CV never overwrites
 * the profile: scalars the candidate typed or confirmed stay unless the candidate chose the
 * proposal for that field; list items are matched by a normalised key, new ones are added
 * unconfirmed, existing ones are kept as they are, and nothing is ever deleted.
 */
export function mergeProposal(
  current: ProfileData,
  proposal: ProfileData,
  decisions: MergeDecisions,
): ProfileData {
  const take = new Set(decisions.takeFields);
  const add = decisions.addNewItems;
  const roles = mergeList(current.roles, proposal.roles, profileItemKeys.role, add);

  let experience = current.experience;
  if (roles.length !== current.roles.length || current.experience.snapshotDate === null) {
    const snapshot = proposal.experience.snapshotDate ?? current.experience.snapshotDate;
    if (snapshot !== null) experience = computeExperience(roles, snapshot);
  }

  return {
    contact: {
      fullName: mergeField(current.contact.fullName, proposal.contact.fullName, 'contact.fullName', take),
      email: mergeField(current.contact.email, proposal.contact.email, 'contact.email', take),
      phone: mergeField(current.contact.phone, proposal.contact.phone, 'contact.phone', take),
      location: mergeField(current.contact.location, proposal.contact.location, 'contact.location', take),
      links: mergeList(current.contact.links, proposal.contact.links, profileItemKeys.link, add),
    },
    headline: mergeField(current.headline, proposal.headline, 'headline', take),
    summary: mergeField(current.summary, proposal.summary, 'summary', take),
    roles,
    skills: mergeList(current.skills, proposal.skills, profileItemKeys.skill, add),
    education: mergeList(current.education, proposal.education, profileItemKeys.education, add),
    certifications: mergeList(
      current.certifications,
      proposal.certifications,
      profileItemKeys.certification,
      add,
    ),
    languages: mergeList(current.languages, proposal.languages, profileItemKeys.language, add),
    experience,
  };
}
