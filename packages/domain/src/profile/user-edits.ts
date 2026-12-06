import type { Field, ItemMeta, ProfileData } from '@jaa/contracts';

import { computeExperience } from '../experience/compute';

import { emptyProfile, fieldHasValue } from './empty';

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key, i) =>
      key === keysB[i] && deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

function markField<T>(previous: Field<T>, next: Field<T>): Field<T> {
  // Unchanged: provenance comes from the stored profile, never from the client. Only the
  // confirmation flag is the candidate's to set.
  if (deepEqual(previous.value, next.value)) {
    return { ...previous, confirmed: fieldHasValue(previous) && next.confirmed };
  }
  if (!fieldHasValue(next)) {
    return { value: null, confidence: null, evidence: [], origin: 'user', confirmed: false };
  }
  // Changed by the candidate: it is their statement now, so CV evidence no longer backs it.
  return { value: next.value, confidence: null, evidence: [], origin: 'user', confirmed: true };
}

const META_KEYS: ReadonlySet<string> = new Set(['id', 'origin', 'confirmed', 'confidence', 'evidence']);

function contentOf(item: ItemMeta): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([key]) => !META_KEYS.has(key)));
}

function markItems<T extends ItemMeta>(previous: readonly T[], next: readonly T[]): T[] {
  const stored = new Map(previous.map((item) => [item.id, item]));
  const used = new Set<string>();
  return next.map((item) => {
    // A repeated id would make two facts indistinguishable: the repeat becomes a new item.
    let id = item.id;
    for (let n = 2; used.has(id); n += 1) id = `${item.id}-${n}`;
    used.add(id);
    const before = id === item.id ? stored.get(id) : undefined;
    if (before !== undefined && deepEqual(contentOf(before), contentOf(item))) {
      return { ...item, id, origin: before.origin, confidence: before.confidence, evidence: before.evidence };
    }
    return { ...item, id, origin: 'user', confirmed: true, confidence: null, evidence: [] };
  });
}

function sameIntervals(a: ProfileData['roles'], b: ProfileData['roles']): boolean {
  const key = (roles: ProfileData['roles']): string =>
    roles.map((r) => `${r.id}|${r.start ?? ''}|${r.end ?? ''}`).join('\n');
  return key(a) === key(b);
}

/**
 * Turns a client-sent profile into what may be stored (`profileSaveDraft`). Provenance is decided
 * here, not by the client: a scalar or list item the candidate changed or added becomes
 * `origin: 'user'`, confirmed, with no confidence and no evidence (client-sent evidence is
 * dropped); an untouched one keeps the stored origin, confidence and evidence, and only its
 * `confirmed` flag is taken from the client. The experience suggestion is recomputed when role
 * dates changed (with the stored snapshot date) and is otherwise kept.
 */
export function markUserEdits(previous: ProfileData | null, next: ProfileData): ProfileData {
  const before = previous ?? emptyProfile();
  const roles = markItems(before.roles, next.roles);

  let experience = before.experience;
  if (!sameIntervals(before.roles, roles)) {
    experience =
      before.experience.snapshotDate === null
        ? { suggestedTotalMonths: null, snapshotDate: null, intervals: [], notCounted: [] }
        : computeExperience(roles, before.experience.snapshotDate);
  }

  return {
    contact: {
      fullName: markField(before.contact.fullName, next.contact.fullName),
      email: markField(before.contact.email, next.contact.email),
      phone: markField(before.contact.phone, next.contact.phone),
      location: markField(before.contact.location, next.contact.location),
      links: markItems(before.contact.links, next.contact.links),
    },
    headline: markField(before.headline, next.headline),
    summary: markField(before.summary, next.summary),
    roles,
    skills: markItems(before.skills, next.skills),
    education: markItems(before.education, next.education),
    certifications: markItems(before.certifications, next.certifications),
    languages: markItems(before.languages, next.languages),
    experience,
  };
}

/** The profile with its experience suggestion recomputed for `snapshotDate` (`YYYY-MM-DD` or a Date, UTC). */
export function withRecomputedExperience(profile: ProfileData, snapshotDate: string | Date): ProfileData {
  return { ...profile, experience: computeExperience(profile.roles, snapshotDate) };
}

/**
 * Approval is the candidate confirming everything the revision holds: every scalar with a value and
 * every list item becomes `confirmed`. Origin, confidence and evidence are untouched.
 */
export function confirmProfile(profile: ProfileData): ProfileData {
  const field = <T>(f: Field<T>): Field<T> => (fieldHasValue(f) ? { ...f, confirmed: true } : f);
  const items = <T extends ItemMeta>(list: readonly T[]): T[] => list.map((i) => ({ ...i, confirmed: true }));
  return {
    ...profile,
    contact: {
      fullName: field(profile.contact.fullName),
      email: field(profile.contact.email),
      phone: field(profile.contact.phone),
      location: field(profile.contact.location),
      links: items(profile.contact.links),
    },
    headline: field(profile.headline),
    summary: field(profile.summary),
    roles: items(profile.roles),
    skills: items(profile.skills),
    education: items(profile.education),
    certifications: items(profile.certifications),
    languages: items(profile.languages),
  };
}
