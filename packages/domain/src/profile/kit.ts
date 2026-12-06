import type { AnswerRecord, ProfileData, ProfileKit } from '@jaa/contracts';

import { describeAnswer } from '../answers/describe';
import { isAnswerExpired } from '../answers/lookup';
import { canonicalScope } from '../answers/scope';
import { formatLocation } from '../location/match';
import { truncate } from '../text/whitespace';

// Mirrors the contract caps of ProfileKit.answers.
const MAX_LABEL = 300;
const MAX_DISPLAY = 4_000;
const MAX_ANSWERS = 500;

export interface ProfileKitOptions {
  /** The active CV, when there is one. */
  cv?: { resumeId: string; filename: string } | null;
  /** When given, expired answers are left out. */
  now?: Date;
}

function text(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * The profile kit: the APPROVED profile flattened for per-field copying, plus the answers the
 * candidate actually gave and allows to be reused. Withheld and unknown answers, and answers
 * marked "never reuse", are not in it — nothing is shown that the candidate did not say.
 */
export function buildProfileKit(
  profile: ProfileData,
  answers: readonly AnswerRecord[],
  options: ProfileKitOptions = {},
): ProfileKit {
  const { now } = options;
  const kitAnswers = answers
    .filter(
      (r) =>
        r.state === 'answered' &&
        r.value !== null &&
        r.reusePermission !== 'never' &&
        (now === undefined || !isAnswerExpired(r, now)),
    )
    .map((record) => ({ record, order: canonicalScope(record.key, record.scope) }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .slice(0, MAX_ANSWERS)
    .map(({ record }) => {
      const { label, display } = describeAnswer(record);
      return {
        label: truncate(label, MAX_LABEL),
        display: truncate(display, MAX_DISPLAY),
        answerId: record.id,
      };
    });

  const location = profile.contact.location.value;
  return {
    headline: text(profile.headline.value),
    summary: text(profile.summary.value),
    contact: {
      fullName: text(profile.contact.fullName.value),
      email: text(profile.contact.email.value),
      phone: text(profile.contact.phone.value),
      location: location === null ? null : text(formatLocation(location)),
      links: profile.contact.links.map((l) => ({ kind: l.kind, url: l.url })),
    },
    skills: profile.skills.map((s) => ({ skillId: s.skillId, label: s.label })),
    experience: profile.roles.map((r) => ({
      title: r.title,
      employer: r.employer,
      location: r.location,
      start: r.start,
      end: r.end,
      description: r.description,
    })),
    education: profile.education.map((e) => ({
      institution: e.institution,
      degree: e.degree,
      field: e.field,
      start: e.start,
      end: e.end,
    })),
    certifications: profile.certifications.map((c) => ({ name: c.name, issuer: c.issuer, date: c.date })),
    languages: profile.languages.map((l) => ({ name: l.name, proficiency: l.proficiency })),
    answers: kitAnswers,
    cv: options.cv ?? null,
  };
}
