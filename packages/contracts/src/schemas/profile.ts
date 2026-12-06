import { z } from 'zod';

import { PROFILE_SCALAR_PATHS } from '../enums';
import {
  MAX_COMPANY_NAME,
  MAX_EMAIL_LENGTH,
  MAX_EVIDENCE_PER_FIELD,
  MAX_EVIDENCE_TEXT,
  MAX_EXPERIENCE_MONTHS,
  MAX_ID_LENGTH,
  MAX_JOB_TITLE,
  MAX_LINE_TEXT,
  MAX_LOCATION_TEXT,
  MAX_PHONE_LENGTH,
  MAX_PROFILE_CERTIFICATIONS,
  MAX_PROFILE_EDUCATION,
  MAX_PROFILE_LANGUAGES,
  MAX_PROFILE_LINKS,
  MAX_PROFILE_ROLES,
  MAX_PROFILE_SKILLS,
  MAX_PROFILE_SUMMARY,
  MAX_ROLE_DESCRIPTION,
  MAX_ROLE_SKILLS,
  MAX_SHORT_TEXT,
} from '../limits';
import {
  CountryCodeSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  UrlStringSchema,
  UuidSchema,
  VersionSchema,
  YearMonthSchema,
} from './common';
import {
  FieldOriginSchema,
  LinkKindSchema,
  ProfileRevisionStatusSchema,
  ProfileScalarPathSchema,
} from './enum-schemas';

// ProfileData is written by clients (profileSaveDraft) and by the CV extraction, and stored as
// jsonb: every object in it is strict so a misspelt or invented key fails instead of being kept.

/** A verbatim CV snippet backing a fact. `page` and `line` are 1-based when known. */
export const EvidenceSchema = z.strictObject({
  text: z.string().max(MAX_EVIDENCE_TEXT),
  page: z.number().int().min(1).max(10_000).nullable(),
  line: z.number().int().min(1).max(1_000_000).nullable(),
  cvAssetId: UuidSchema.nullable(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

const confidence = z.number().min(0).max(1).nullable();
const evidenceList = z.array(EvidenceSchema).max(MAX_EVIDENCE_PER_FIELD);

/** `Field<T>`: a scalar fact with its provenance. `confidence` is null for user-entered values. */
export function fieldSchema<T extends z.ZodType>(value: T) {
  return z.strictObject({
    value: value.nullable(),
    confidence,
    evidence: evidenceList,
    origin: FieldOriginSchema,
    confirmed: z.boolean(),
  });
}
export interface Field<T> {
  value: T | null;
  confidence: number | null;
  evidence: Evidence[];
  origin: z.infer<typeof FieldOriginSchema>;
  confirmed: boolean;
}

export const LocationValueSchema = z.strictObject({
  raw: z.string().max(MAX_LOCATION_TEXT),
  city: z.string().max(MAX_SHORT_TEXT).nullable(),
  region: z.string().max(MAX_SHORT_TEXT).nullable(),
  country: CountryCodeSchema.nullable(),
});
export type LocationValue = z.infer<typeof LocationValueSchema>;

const itemMetaShape = {
  /** Stable within the profile (not a database id). */
  id: z.string().min(1).max(MAX_ID_LENGTH),
  origin: FieldOriginSchema,
  confirmed: z.boolean(),
  confidence,
  evidence: evidenceList,
};
export const ItemMetaSchema = z.strictObject(itemMetaShape);
export type ItemMeta = z.infer<typeof ItemMetaSchema>;

/** Canonical skill id from the domain taxonomy, or `custom:<slug>`. */
export const SkillIdSchema = z.string().min(1).max(MAX_SHORT_TEXT);

export const ProfileLinkSchema = z.strictObject({
  ...itemMetaShape,
  kind: LinkKindSchema,
  url: UrlStringSchema,
});
export type ProfileLink = z.infer<typeof ProfileLinkSchema>;

export const ProfileRoleSchema = z.strictObject({
  ...itemMetaShape,
  title: z.string().min(1).max(MAX_JOB_TITLE),
  employer: z.string().max(MAX_COMPANY_NAME).nullable(),
  location: z.string().max(MAX_LOCATION_TEXT).nullable(),
  start: YearMonthSchema.nullable(),
  /** `present` flags the role as current. */
  end: z.union([YearMonthSchema, z.literal('present')]).nullable(),
  description: z.string().max(MAX_ROLE_DESCRIPTION).nullable(),
  skills: z.array(SkillIdSchema).max(MAX_ROLE_SKILLS),
});
export type ProfileRole = z.infer<typeof ProfileRoleSchema>;

export const ProfileSkillSchema = z.strictObject({
  ...itemMetaShape,
  skillId: SkillIdSchema,
  label: z.string().min(1).max(MAX_SHORT_TEXT),
});
export type ProfileSkill = z.infer<typeof ProfileSkillSchema>;

export const ProfileEducationSchema = z.strictObject({
  ...itemMetaShape,
  institution: z.string().min(1).max(MAX_COMPANY_NAME),
  degree: z.string().max(MAX_LINE_TEXT).nullable(),
  field: z.string().max(MAX_LINE_TEXT).nullable(),
  start: YearMonthSchema.nullable(),
  end: YearMonthSchema.nullable(),
});
export type ProfileEducation = z.infer<typeof ProfileEducationSchema>;

export const ProfileCertificationSchema = z.strictObject({
  ...itemMetaShape,
  name: z.string().min(1).max(MAX_LINE_TEXT),
  issuer: z.string().max(MAX_COMPANY_NAME).nullable(),
  date: YearMonthSchema.nullable(),
});
export type ProfileCertification = z.infer<typeof ProfileCertificationSchema>;

export const ProfileLanguageSchema = z.strictObject({
  ...itemMetaShape,
  name: z.string().min(1).max(MAX_SHORT_TEXT),
  proficiency: z.string().max(MAX_SHORT_TEXT).nullable(),
});
export type ProfileLanguage = z.infer<typeof ProfileLanguageSchema>;

export const ExperienceIntervalSchema = z.strictObject({
  roleId: z.string().min(1).max(MAX_ID_LENGTH),
  start: YearMonthSchema,
  end: YearMonthSchema,
});
export type ExperienceInterval = z.infer<typeof ExperienceIntervalSchema>;

/** The *suggested* total only; the confirmed total is the `experience.total` answer. */
export const ProfileExperienceSchema = z.strictObject({
  suggestedTotalMonths: z.number().int().min(0).max(MAX_EXPERIENCE_MONTHS).nullable(),
  snapshotDate: IsoDateSchema.nullable(),
  intervals: z.array(ExperienceIntervalSchema).max(MAX_PROFILE_ROLES),
  notCounted: z
    .array(
      z.strictObject({
        roleId: z.string().min(1).max(MAX_ID_LENGTH),
        reason: z.string().max(MAX_LINE_TEXT),
      }),
    )
    .max(MAX_PROFILE_ROLES),
});
export type ProfileExperience = z.infer<typeof ProfileExperienceSchema>;

export const ProfileContactSchema = z.strictObject({
  fullName: fieldSchema(z.string().max(MAX_COMPANY_NAME)),
  email: fieldSchema(z.string().max(MAX_EMAIL_LENGTH)),
  phone: fieldSchema(z.string().max(MAX_PHONE_LENGTH)),
  location: fieldSchema(LocationValueSchema),
  links: z.array(ProfileLinkSchema).max(MAX_PROFILE_LINKS),
});
export type ProfileContact = z.infer<typeof ProfileContactSchema>;

export const ProfileDataSchema = z.strictObject({
  contact: ProfileContactSchema,
  headline: fieldSchema(z.string().max(MAX_LINE_TEXT)),
  summary: fieldSchema(z.string().max(MAX_PROFILE_SUMMARY)),
  roles: z.array(ProfileRoleSchema).max(MAX_PROFILE_ROLES),
  skills: z.array(ProfileSkillSchema).max(MAX_PROFILE_SKILLS),
  education: z.array(ProfileEducationSchema).max(MAX_PROFILE_EDUCATION),
  certifications: z.array(ProfileCertificationSchema).max(MAX_PROFILE_CERTIFICATIONS),
  languages: z.array(ProfileLanguageSchema).max(MAX_PROFILE_LANGUAGES),
  experience: ProfileExperienceSchema,
});
export type ProfileData = z.infer<typeof ProfileDataSchema>;

// --- API DTOs ------------------------------------------------------------------------------

export const ProfileRevisionSchema = z.object({
  id: UuidSchema,
  revisionNo: z.number().int().min(1),
  status: ProfileRevisionStatusSchema,
  data: ProfileDataSchema,
  /** Optimistic lock: send it back as `expectedVersion`. */
  version: VersionSchema,
  basedOnCvAssetId: UuidSchema.nullable(),
  approvedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type ProfileRevision = z.infer<typeof ProfileRevisionSchema>;

export const PendingProposalSchema = z.object({
  extractionId: UuidSchema,
  resumeId: UuidSchema,
  createdAt: IsoDateTimeSchema,
});
export type PendingProposal = z.infer<typeof PendingProposalSchema>;

export const ProfileStateSchema = z.object({
  draft: ProfileRevisionSchema.nullable(),
  approved: ProfileRevisionSchema.nullable(),
  activeCvId: UuidSchema.nullable(),
  pendingProposals: z.array(PendingProposalSchema).max(100),
});
export type ProfileState = z.infer<typeof ProfileStateSchema>;

export const ProfileSaveDraftBodySchema = z.strictObject({
  data: ProfileDataSchema,
  /** null = "there is no draft yet"; otherwise the draft's current version. */
  expectedVersion: VersionSchema.nullable(),
});
export type ProfileSaveDraftBody = z.infer<typeof ProfileSaveDraftBodySchema>;

export const ProfileApplyProposalBodySchema = z.strictObject({
  /** Scalar paths to replace with the proposal's value (see PROFILE_SCALAR_PATHS). */
  takeFields: z.array(ProfileScalarPathSchema).max(PROFILE_SCALAR_PATHS.length),
  addNewItems: z.boolean(),
});
export type ProfileApplyProposalBody = z.infer<typeof ProfileApplyProposalBodySchema>;

export const ProfileApproveBodySchema = z.strictObject({
  expectedVersion: VersionSchema,
  /** Non-null is saved as the `experience.total` answer in the same transaction. */
  confirmedTotalMonths: z.number().int().min(0).max(MAX_EXPERIENCE_MONTHS).nullable(),
});
export type ProfileApproveBody = z.infer<typeof ProfileApproveBodySchema>;

/** The profile kit: approved data only, flattened for per-field copy. */
export const ProfileKitSchema = z.object({
  headline: z.string().max(MAX_LINE_TEXT).nullable(),
  summary: z.string().max(MAX_PROFILE_SUMMARY).nullable(),
  contact: z.object({
    fullName: z.string().max(MAX_COMPANY_NAME).nullable(),
    email: z.string().max(MAX_EMAIL_LENGTH).nullable(),
    phone: z.string().max(MAX_PHONE_LENGTH).nullable(),
    location: z.string().max(MAX_LOCATION_TEXT).nullable(),
    links: z.array(z.object({ kind: LinkKindSchema, url: UrlStringSchema })).max(MAX_PROFILE_LINKS),
  }),
  skills: z
    .array(z.object({ skillId: SkillIdSchema, label: z.string().max(MAX_SHORT_TEXT) }))
    .max(MAX_PROFILE_SKILLS),
  experience: z
    .array(
      z.object({
        title: z.string().max(MAX_JOB_TITLE),
        employer: z.string().max(MAX_COMPANY_NAME).nullable(),
        location: z.string().max(MAX_LOCATION_TEXT).nullable(),
        start: YearMonthSchema.nullable(),
        end: z.union([YearMonthSchema, z.literal('present')]).nullable(),
        description: z.string().max(MAX_ROLE_DESCRIPTION).nullable(),
      }),
    )
    .max(MAX_PROFILE_ROLES),
  education: z
    .array(
      z.object({
        institution: z.string().max(MAX_COMPANY_NAME),
        degree: z.string().max(MAX_LINE_TEXT).nullable(),
        field: z.string().max(MAX_LINE_TEXT).nullable(),
        start: YearMonthSchema.nullable(),
        end: YearMonthSchema.nullable(),
      }),
    )
    .max(MAX_PROFILE_EDUCATION),
  certifications: z
    .array(
      z.object({
        name: z.string().max(MAX_LINE_TEXT),
        issuer: z.string().max(MAX_COMPANY_NAME).nullable(),
        date: YearMonthSchema.nullable(),
      }),
    )
    .max(MAX_PROFILE_CERTIFICATIONS),
  languages: z
    .array(
      z.object({
        name: z.string().max(MAX_SHORT_TEXT),
        proficiency: z.string().max(MAX_SHORT_TEXT).nullable(),
      }),
    )
    .max(MAX_PROFILE_LANGUAGES),
  /** Approved, reusable answers as copy-ready text. */
  answers: z
    .array(
      z.object({
        label: z.string().max(MAX_LINE_TEXT),
        display: z.string().max(MAX_PROFILE_SUMMARY),
        answerId: UuidSchema,
      }),
    )
    .max(500),
  cv: z.object({ resumeId: UuidSchema, filename: z.string().max(255) }).nullable(),
});
export type ProfileKit = z.infer<typeof ProfileKitSchema>;

export const SuggestedTitlesSchema = z.object({
  titles: z
    .array(z.object({ title: z.string().max(MAX_JOB_TITLE), reason: z.string().max(MAX_LINE_TEXT) }))
    .max(50),
});
export type SuggestedTitles = z.infer<typeof SuggestedTitlesSchema>;
