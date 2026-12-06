// Form definitions for the list sections of the profile: which fields an item has, how an item
// becomes form text and back, and how it is summarised in the list.
import type {
  ProfileCertification,
  ProfileEducation,
  ProfileLanguage,
  ProfileLink,
  ProfileRole,
  ProfileSkill,
} from '@jaa/contracts';
import { LINK_KINDS, type LinkKind } from '@jaa/contracts/enums';
import type { ItemFieldSpec, ItemForm } from './item-section';
import { editedMeta, formatPeriod, formatYearMonth, userMeta } from './profile-data';

export interface ItemSpec<T> {
  fields: readonly ItemFieldSpec[];
  toForm: (item: T | null) => ItemForm;
  fromForm: (form: ItemForm, base: T | null) => T;
  summarize: (item: T) => { title: string; lines: readonly string[] };
}

const text = (form: ItemForm, key: string): string => (form[key] ?? '').trim();
const optional = (form: ItemForm, key: string): string | null =>
  text(form, key) === '' ? null : text(form, key);
const present = (parts: readonly (string | null)[]): string[] =>
  parts.filter((part): part is string => part !== null && part !== '');

function slug(label: string): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned === '' ? 'skill' : cleaned.slice(0, 100);
}

export const ROLE_SPEC: ItemSpec<ProfileRole> = {
  fields: [
    { key: 'title', label: 'Job title', required: true, maxLength: 300 },
    { key: 'employer', label: 'Employer', maxLength: 200 },
    { key: 'location', label: 'Role location', maxLength: 300 },
    { key: 'start', label: 'Role start month', kind: 'month' },
    { key: 'end', label: 'Role end month', kind: 'month-or-present', presentLabel: 'I work here now' },
    { key: 'description', label: 'Role description', kind: 'long', maxLength: 4000 },
  ],
  toForm: (role) => ({
    title: role?.title ?? '',
    employer: role?.employer ?? '',
    location: role?.location ?? '',
    start: role?.start ?? '',
    end: role?.end ?? '',
    description: role?.description ?? '',
  }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('role') : editedMeta(base)),
    title: text(form, 'title'),
    employer: optional(form, 'employer'),
    location: optional(form, 'location'),
    start: optional(form, 'start'),
    end: optional(form, 'end'),
    description: optional(form, 'description'),
    // Skill tags of a role come from the CV reading; an edit keeps them as they were.
    skills: base?.skills ?? [],
  }),
  summarize: (role) => ({
    title: role.title,
    lines: present([
      present([role.employer, role.location]).join(' · '),
      formatPeriod(role.start, role.end),
      role.description,
    ]),
  }),
};

export const SKILL_SPEC: ItemSpec<ProfileSkill> = {
  fields: [{ key: 'label', label: 'Skill', required: true, maxLength: 120 }],
  toForm: (skill) => ({ label: skill?.label ?? '' }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('skill') : editedMeta(base)),
    // A skill typed by the candidate is a custom one; the server maps known names to its taxonomy.
    skillId: base?.skillId ?? `custom:${slug(text(form, 'label'))}`,
    label: text(form, 'label'),
  }),
  summarize: (skill) => ({ title: skill.label, lines: [] }),
};

export const EDUCATION_SPEC: ItemSpec<ProfileEducation> = {
  fields: [
    { key: 'institution', label: 'School or university', required: true, maxLength: 200 },
    { key: 'degree', label: 'Degree', maxLength: 300 },
    { key: 'field', label: 'Field of study', maxLength: 300 },
    { key: 'start', label: 'Education start month', kind: 'month' },
    { key: 'end', label: 'Education end month', kind: 'month' },
  ],
  toForm: (item) => ({
    institution: item?.institution ?? '',
    degree: item?.degree ?? '',
    field: item?.field ?? '',
    start: item?.start ?? '',
    end: item?.end ?? '',
  }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('education') : editedMeta(base)),
    institution: text(form, 'institution'),
    degree: optional(form, 'degree'),
    field: optional(form, 'field'),
    start: optional(form, 'start'),
    end: optional(form, 'end'),
  }),
  summarize: (item) => ({
    title: item.institution,
    lines: present([
      present([item.degree, item.field]).join(' · '),
      item.start === null && item.end === null ? null : formatPeriod(item.start, item.end),
    ]),
  }),
};

export const CERTIFICATION_SPEC: ItemSpec<ProfileCertification> = {
  fields: [
    { key: 'name', label: 'Certification name', required: true, maxLength: 300 },
    { key: 'issuer', label: 'Issued by', maxLength: 200 },
    { key: 'date', label: 'Certification month', kind: 'month' },
  ],
  toForm: (item) => ({ name: item?.name ?? '', issuer: item?.issuer ?? '', date: item?.date ?? '' }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('certification') : editedMeta(base)),
    name: text(form, 'name'),
    issuer: optional(form, 'issuer'),
    date: optional(form, 'date'),
  }),
  summarize: (item) => ({
    title: item.name,
    lines: present([
      present([item.issuer, item.date === null ? null : formatYearMonth(item.date)]).join(' · '),
    ]),
  }),
};

export const LANGUAGE_SPEC: ItemSpec<ProfileLanguage> = {
  fields: [
    { key: 'name', label: 'Language', required: true, maxLength: 120 },
    { key: 'proficiency', label: 'Proficiency', maxLength: 120 },
  ],
  toForm: (item) => ({ name: item?.name ?? '', proficiency: item?.proficiency ?? '' }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('language') : editedMeta(base)),
    name: text(form, 'name'),
    proficiency: optional(form, 'proficiency'),
  }),
  summarize: (item) => ({ title: item.name, lines: present([item.proficiency]) }),
};

const LINK_KIND_LABELS: Readonly<Record<LinkKind, string>> = {
  linkedin: 'LinkedIn',
  github: 'GitHub',
  portfolio: 'Portfolio',
  other: 'Other link',
};

export const LINK_SPEC: ItemSpec<ProfileLink> = {
  fields: [
    {
      key: 'kind',
      label: 'Kind of link',
      kind: 'select',
      required: true,
      options: LINK_KINDS.map((value) => ({ value, label: LINK_KIND_LABELS[value] })),
    },
    { key: 'url', label: 'Web address', kind: 'url', required: true, maxLength: 2048 },
  ],
  toForm: (item) => ({ kind: item?.kind ?? 'other', url: item?.url ?? '' }),
  fromForm: (form, base) => ({
    ...(base === null ? userMeta('link') : editedMeta(base)),
    kind: (LINK_KINDS as readonly string[]).includes(text(form, 'kind'))
      ? (text(form, 'kind') as LinkKind)
      : 'other',
    url: text(form, 'url'),
  }),
  // Shown as text: the panel never turns profile content into a clickable link.
  summarize: (item) => ({ title: LINK_KIND_LABELS[item.kind], lines: [item.url] }),
};
