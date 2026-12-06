import type { Field, ProfileData } from '@jaa/contracts';

function emptyField<T>(): Field<T> {
  return { value: null, confidence: null, evidence: [], origin: 'manual', confirmed: false };
}

/** A profile with no facts: every scalar null, every list empty. Nothing is pre-filled. */
export function emptyProfile(): ProfileData {
  return {
    contact: {
      fullName: emptyField(),
      email: emptyField(),
      phone: emptyField(),
      location: emptyField(),
      links: [],
    },
    headline: emptyField(),
    summary: emptyField(),
    roles: [],
    skills: [],
    education: [],
    certifications: [],
    languages: [],
    experience: { suggestedTotalMonths: null, snapshotDate: null, intervals: [], notCounted: [] },
  };
}

/** True when a scalar field holds something (a blank string is nothing). */
export function fieldHasValue(field: { value: unknown }): boolean {
  if (field.value === null || field.value === undefined) return false;
  return typeof field.value !== 'string' || field.value.trim() !== '';
}

/** True when the profile holds no fact at all. */
export function isProfileEmpty(profile: ProfileData): boolean {
  const scalars = [
    profile.contact.fullName,
    profile.contact.email,
    profile.contact.phone,
    profile.contact.location,
    profile.headline,
    profile.summary,
  ];
  return (
    scalars.every((f) => !fieldHasValue(f)) &&
    profile.contact.links.length === 0 &&
    profile.roles.length === 0 &&
    profile.skills.length === 0 &&
    profile.education.length === 0 &&
    profile.certifications.length === 0 &&
    profile.languages.length === 0
  );
}
