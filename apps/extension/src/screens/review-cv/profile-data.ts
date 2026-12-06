// Pure helpers over ProfileData for the Review CV screen. Provenance (origin, confidence, evidence)
// is decided by the server on save; the client only sends the values and the confirmation flags.
import type { Evidence, Field, ItemMeta, LocationValue, ProfileData } from '@jaa/contracts';
import type { ProfileScalarPath } from '@jaa/contracts/enums';
import type { EvidenceItem } from '../../components';

export const YEAR_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function emptyField<T>(): Field<T> {
  return { value: null, confidence: null, evidence: [], origin: 'manual', confirmed: false };
}

/** The starting point of the manual-entry path: nothing is filled in, nothing is invented. */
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

/** A value the candidate typed: theirs, confirmed, with no CV evidence behind it. */
export function userField<T>(value: T | null): Field<T> {
  return { value, confidence: null, evidence: [], origin: 'user', confirmed: value !== null };
}

export function userMeta(prefix: string): ItemMeta {
  return {
    id: `${prefix}-${crypto.randomUUID().slice(0, 8)}`,
    origin: 'user',
    confirmed: true,
    confidence: null,
    evidence: [],
  };
}

/** The meta of an item after the candidate changed its content. */
export function editedMeta(meta: ItemMeta): ItemMeta {
  return { id: meta.id, origin: 'user', confirmed: true, confidence: null, evidence: [] };
}

export type ListKey = 'roles' | 'skills' | 'education' | 'certifications' | 'languages';

const LIST_KEYS: readonly ListKey[] = ['roles', 'skills', 'education', 'certifications', 'languages'];

function hasValue(field: Field<unknown>): boolean {
  return field.value !== null && field.value !== '';
}

/** Facts that are filled in but that the candidate has not confirmed yet. */
export function countUnconfirmed(data: ProfileData): number {
  const scalars: Field<unknown>[] = [
    data.contact.fullName,
    data.contact.email,
    data.contact.phone,
    data.contact.location,
    data.headline,
    data.summary,
  ];
  let count = scalars.filter((field) => hasValue(field) && !field.confirmed).length;
  count += data.contact.links.filter((item) => !item.confirmed).length;
  for (const key of LIST_KEYS) count += data[key].filter((item: ItemMeta) => !item.confirmed).length;
  return count;
}

export function isEmptyProfile(data: ProfileData): boolean {
  return (
    [data.contact.fullName, data.contact.email, data.contact.phone, data.headline, data.summary].every(
      (field) => !hasValue(field),
    ) &&
    data.contact.location.value === null &&
    data.contact.links.length === 0 &&
    LIST_KEYS.every((key) => data[key].length === 0)
  );
}

export function evidenceItems(evidence: readonly Evidence[]): EvidenceItem[] {
  return evidence.map((entry) => {
    const where = ['CV'];
    if (entry.page !== null) where.push(`page ${entry.page}`);
    if (entry.line !== null) where.push(`line ${entry.line}`);
    return { text: entry.text, source: where.join(', ') };
  });
}

export function confidenceWord(confidence: number): string {
  if (confidence >= 0.8) return 'High';
  if (confidence >= 0.5) return 'Medium';
  return 'Low';
}

/** "Mar 2021" for "2021-03", in the browser language. */
export function formatYearMonth(value: string, locale?: string): string {
  if (!YEAR_MONTH.test(value)) return value;
  const [year, month] = value.split('-').map(Number) as [number, number];
  return new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(Date.UTC(year, month - 1, 1)),
  );
}

export function formatPeriod(start: string | null, end: string | null): string {
  if (start === null && end === null) return 'Dates not given';
  const from = start === null ? 'Start not given' : formatYearMonth(start);
  const to = end === null ? 'end not given' : end === 'present' ? 'present' : formatYearMonth(end);
  return `${from} – ${to}`;
}

export function locationText(value: LocationValue | null): string | null {
  if (value === null) return null;
  if (value.raw.trim() !== '') return value.raw;
  const parts = [value.city, value.region, value.country].filter((part) => part !== null && part !== '');
  return parts.length === 0 ? null : parts.join(', ');
}

// --- scalar paths (the fields a proposal can replace) ----------------------------------------

export const SCALAR_LABELS: Readonly<Record<ProfileScalarPath, string>> = {
  'contact.fullName': 'Full name',
  'contact.email': 'Email',
  'contact.phone': 'Phone',
  'contact.location': 'Location',
  headline: 'Headline',
  summary: 'Summary',
};

/** The text of a scalar field, or null when it is empty. */
export function scalarText(data: ProfileData, path: ProfileScalarPath): string | null {
  const text = (field: Field<string>): string | null =>
    field.value === null || field.value.trim() === '' ? null : field.value;
  switch (path) {
    case 'contact.fullName':
      return text(data.contact.fullName);
    case 'contact.email':
      return text(data.contact.email);
    case 'contact.phone':
      return text(data.contact.phone);
    case 'contact.location':
      return locationText(data.contact.location.value);
    case 'headline':
      return text(data.headline);
    case 'summary':
      return text(data.summary);
    default:
      return null;
  }
}

// --- proposals: which list items are new (the same keys the server merges by) ----------------

const norm = (value: string | null | undefined): string =>
  (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

function countNew<T>(current: readonly T[], proposed: readonly T[], key: (item: T) => string): number {
  const known = new Set(current.map(key));
  return proposed.filter((item) => !known.has(key(item))).length;
}

export interface NewItemCounts {
  roles: number;
  skills: number;
  education: number;
  certifications: number;
  languages: number;
  links: number;
  total: number;
}

export function countNewItems(current: ProfileData, proposal: ProfileData): NewItemCounts {
  const counts = {
    roles: countNew(
      current.roles,
      proposal.roles,
      (r) => `${norm(r.title)}|${norm(r.employer)}|${r.start ?? ''}`,
    ),
    skills: countNew(current.skills, proposal.skills, (s) => s.skillId),
    education: countNew(
      current.education,
      proposal.education,
      (e) => `${norm(e.institution)}|${norm(e.degree)}`,
    ),
    certifications: countNew(current.certifications, proposal.certifications, (c) => norm(c.name)),
    languages: countNew(current.languages, proposal.languages, (l) => norm(l.name)),
    links: countNew(current.contact.links, proposal.contact.links, (l) => norm(l.url)),
  };
  return { ...counts, total: Object.values(counts).reduce((sum, value) => sum + value, 0) };
}

// --- changing scalar facts -------------------------------------------------------------------

export type TextScalarPath = Exclude<ProfileScalarPath, 'contact.location'>;

/** The profile with one text fact replaced by what the candidate typed (null clears it). */
export function withText(data: ProfileData, path: TextScalarPath, value: string | null): ProfileData {
  const field = userField(value);
  switch (path) {
    case 'contact.fullName':
      return { ...data, contact: { ...data.contact, fullName: field } };
    case 'contact.email':
      return { ...data, contact: { ...data.contact, email: field } };
    case 'contact.phone':
      return { ...data, contact: { ...data.contact, phone: field } };
    case 'headline':
      return { ...data, headline: field };
    case 'summary':
      return { ...data, summary: field };
    default:
      return data;
  }
}

export function withLocation(data: ProfileData, value: LocationValue | null): ProfileData {
  return { ...data, contact: { ...data.contact, location: userField(value) } };
}

/** The profile with one scalar fact marked as confirmed; its value and provenance stay as they are. */
export function withConfirmed(data: ProfileData, path: ProfileScalarPath): ProfileData {
  const confirm = <T>(field: Field<T>): Field<T> => ({ ...field, confirmed: true });
  switch (path) {
    case 'contact.fullName':
      return { ...data, contact: { ...data.contact, fullName: confirm(data.contact.fullName) } };
    case 'contact.email':
      return { ...data, contact: { ...data.contact, email: confirm(data.contact.email) } };
    case 'contact.phone':
      return { ...data, contact: { ...data.contact, phone: confirm(data.contact.phone) } };
    case 'contact.location':
      return { ...data, contact: { ...data.contact, location: confirm(data.contact.location) } };
    case 'headline':
      return { ...data, headline: confirm(data.headline) };
    case 'summary':
      return { ...data, summary: confirm(data.summary) };
    default:
      return data;
  }
}
