import type { FormQuestion, ProfileData } from '@jaa/contracts';

import { truncate } from '../text/whitespace';

export interface LongAnswerDraft {
  /** A suggestion only. It is never sent without the candidate's review. */
  text: string;
  /** Which profile facts the text was built from (item ids within the profile). */
  basedOn: string[];
}

const MAX_DRAFT = 1_200;
const MAX_SKILLS = 8;
const MAX_CERTIFICATIONS = 4;

/** A fact the candidate confirmed or entered themselves; an unreviewed extraction is not one. */
function isConfirmed(item: { confirmed: boolean; origin: string }): boolean {
  return item.confirmed || item.origin !== 'extracted';
}

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1] ?? ''}`;
}

/**
 * A draft for a free-text question, built strictly from confirmed profile facts (roles, skills,
 * certifications). No claim is added that the profile does not hold. Returns null when there is
 * nothing confirmed to say. The result is a suggestion: the resolver always marks it for review.
 */
export function draftLongAnswer(question: FormQuestion, profile: ProfileData): LongAnswerDraft | null {
  const basedOn: string[] = [];
  const sentences: string[] = [];

  const roles = profile.roles
    .filter(isConfirmed)
    .map((role, position) => ({
      role,
      position,
      key: role.end === 'present' ? '9999-12' : (role.end ?? role.start ?? '0000-00'),
    }))
    .sort((a, b) => (a.key === b.key ? a.position - b.position : a.key < b.key ? 1 : -1));
  const latest = roles[0]?.role;
  if (latest !== undefined) {
    const employer = latest.employer?.trim() ?? '';
    const where = employer === '' ? '' : ` at ${employer}`;
    sentences.push(
      latest.end === 'present'
        ? `I currently work as ${latest.title.trim()}${where}.`
        : `Most recently I worked as ${latest.title.trim()}${where}.`,
    );
    basedOn.push(latest.id);
  }

  const skills = profile.skills.filter(isConfirmed).slice(0, MAX_SKILLS);
  if (skills.length > 0) {
    sentences.push(`My experience covers ${list(skills.map((s) => s.label))}.`);
    basedOn.push(...skills.map((s) => s.id));
  }

  const certifications = profile.certifications.filter(isConfirmed).slice(0, MAX_CERTIFICATIONS);
  if (certifications.length > 0) {
    sentences.push(`I hold ${list(certifications.map((c) => c.name))}.`);
    basedOn.push(...certifications.map((c) => c.id));
  }

  if (sentences.length === 0) return null;
  const limit = Math.min(question.maxLength ?? MAX_DRAFT, MAX_DRAFT);
  return { text: truncate(sentences.join(' '), limit), basedOn };
}
