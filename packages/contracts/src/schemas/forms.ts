import { z } from 'zod';

import {
  MAX_ANSWER_VALUE_TEXT,
  MAX_EVIDENCE_PER_FIELD,
  MAX_EXPLANATION_TEXT,
  MAX_FORM_QUESTIONS,
  MAX_MULTI_SELECT_VALUES,
  MAX_OPTION_TEXT,
  MAX_QUESTION_LABEL,
  MAX_QUESTION_MAX_LENGTH,
  MAX_QUESTION_OPTIONS,
  MAX_REVISION_LENGTH,
  MAX_SHORT_TEXT,
} from '../limits';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  ExternalIdSchema,
  IsoDateTimeSchema,
  UuidSchema,
} from './common';
import {
  AnswerKeySchema,
  CompensationKindSchema,
  PayBasisSchema,
  PayComponentSchema,
  PayPeriodSchema,
  PayScaleSchema,
  ProfileQuestionFieldSchema,
  ProviderIdSchema,
  QuestionTypeSchema,
  ReviewReasonSchema,
  SensitivitySchema,
  TimeUnitSchema,
} from './enum-schemas';
import { EvidenceSchema, SkillIdSchema } from './profile';

// Form questions come from providers (untrusted) and are stored as jsonb. Plain objects: unknown
// keys a provider adds later are dropped, never kept.

/** What unit a question asks for. A missing field means "the question does not say". */
export const QuestionUnitSchema = z.object({
  kind: CompensationKindSchema.optional(),
  currency: CurrencyCodeSchema.optional(),
  period: PayPeriodSchema.optional(),
  basis: PayBasisSchema.optional(),
  component: PayComponentSchema.optional(),
  scale: PayScaleSchema.optional(),
  timeUnit: TimeUnitSchema.optional(),
});
export type QuestionUnit = z.infer<typeof QuestionUnitSchema>;

export const QuestionSemanticScopeSchema = z.object({
  country: CountryCodeSchema.optional(),
  city: z.string().min(1).max(MAX_SHORT_TEXT).optional(),
  skillId: SkillIdSchema.optional(),
});
export type QuestionSemanticScope = z.infer<typeof QuestionSemanticScopeSchema>;

/** Declared by a verified integration; absent for unknown forms. */
export const QuestionSemanticSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('answer'),
    key: AnswerKeySchema,
    scope: QuestionSemanticScopeSchema.optional(),
  }),
  z.object({ type: z.literal('profile'), field: ProfileQuestionFieldSchema }),
  z.object({ type: z.literal('cv_file') }),
]);
export type QuestionSemantic = z.infer<typeof QuestionSemanticSchema>;

export const QuestionOptionSchema = z.object({
  value: z.string().max(MAX_OPTION_TEXT),
  label: z.string().max(MAX_OPTION_TEXT),
});
export type QuestionOption = z.infer<typeof QuestionOptionSchema>;

export const FormQuestionSchema = z.object({
  id: ExternalIdSchema,
  label: z.string().max(MAX_QUESTION_LABEL),
  required: z.boolean(),
  type: QuestionTypeSchema,
  options: z.array(QuestionOptionSchema).max(MAX_QUESTION_OPTIONS).optional(),
  maxLength: z.number().int().min(1).max(MAX_QUESTION_MAX_LENGTH).optional(),
  semantic: QuestionSemanticSchema.optional(),
  /** Anything but `none` always needs a job-specific confirmation by the candidate. */
  sensitivity: SensitivitySchema,
  unit: QuestionUnitSchema.optional(),
});
export type FormQuestion = z.infer<typeof FormQuestionSchema>;

/** Provider value, or sha256 of the canonicalised questions. */
export const RevisionSchema = z.string().min(1).max(MAX_REVISION_LENGTH);

export const FormSchemaSchema = z.object({
  provider: ProviderIdSchema,
  tenant: ExternalIdSchema,
  sourceJobId: ExternalIdSchema,
  revision: RevisionSchema,
  questions: z.array(FormQuestionSchema).max(MAX_FORM_QUESTIONS),
  fetchedAt: IsoDateTimeSchema,
});
export type FormSchema = z.infer<typeof FormSchemaSchema>;

// --- Resolution ----------------------------------------------------------------------------

/** The value sent for a question: text, number, yes/no, or the chosen option values. */
export const QuestionValueSchema = z.union([
  z.string().max(MAX_ANSWER_VALUE_TEXT),
  z.number(),
  z.boolean(),
  z.array(z.string().max(MAX_OPTION_TEXT)).max(MAX_MULTI_SELECT_VALUES),
]);
export type QuestionValue = z.infer<typeof QuestionValueSchema>;

export const ResolvedAnswerSourceSchema = z.object({
  answerId: UuidSchema.optional(),
  profileField: z.string().max(MAX_SHORT_TEXT).optional(),
  cvAssetId: UuidSchema.optional(),
});
export type ResolvedAnswerSource = z.infer<typeof ResolvedAnswerSourceSchema>;

export const ResolvedAnswerSchema = z.discriminatedUnion('status', [
  z.object({
    questionId: ExternalIdSchema,
    status: z.literal('resolved'),
    value: QuestionValueSchema,
    /** What the candidate sees, e.g. "2.5 years (30 months)". */
    display: z.string().max(MAX_ANSWER_VALUE_TEXT),
    /** Empty for a value the candidate typed for this application only. */
    source: ResolvedAnswerSourceSchema,
    evidence: z.array(EvidenceSchema).max(MAX_EVIDENCE_PER_FIELD),
    conversion: z.object({ description: z.string().max(MAX_EXPLANATION_TEXT) }).nullable(),
  }),
  /** Optional question with nothing to send. */
  z.object({ questionId: ExternalIdSchema, status: z.literal('omitted') }),
  z.object({
    questionId: ExternalIdSchema,
    status: z.literal('needs_review'),
    reason: ReviewReasonSchema,
    detail: z.string().max(MAX_EXPLANATION_TEXT),
    suggestion: z.string().max(MAX_ANSWER_VALUE_TEXT).nullable(),
  }),
]);
export type ResolvedAnswer = z.infer<typeof ResolvedAnswerSchema>;
