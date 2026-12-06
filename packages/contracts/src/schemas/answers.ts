import { z } from 'zod';

import {
  MAX_ANSWER_CONDITIONS,
  MAX_ANSWERS_PER_USER,
  MAX_CUSTOM_ANSWER_TEXT,
  MAX_EXPERIENCE_MONTHS,
  MAX_ID_LENGTH,
  MAX_MONEY_AMOUNT,
  MAX_NOTICE_DAYS,
  MAX_QUESTIONNAIRE_ITEMS,
  MAX_SHORT_TEXT,
} from '../limits';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IsoDateSchema,
  IsoDateTimeSchema,
  UuidSchema,
} from './common';
import {
  AnswerSourceSchema,
  AnswerStateSchema,
  PayBasisSchema,
  PayComponentSchema,
  PayPeriodSchema,
  QuestionnaireItemStateSchema,
  ReusePermissionSchema,
  TriStateSchema,
} from './enum-schemas';
import { SkillIdSchema } from './profile';

// --- Money ---------------------------------------------------------------------------------

/** Major currency units (15000 = 15,000 AED). Never converted between currencies. */
const amount = z.number().min(0).max(MAX_MONEY_AMOUNT);

const moneyUnits = {
  currency: CurrencyCodeSchema,
  period: PayPeriodSchema,
  basis: PayBasisSchema,
  component: PayComponentSchema,
};

export const MoneyAmountSchema = z.strictObject({ type: z.literal('amount'), amount, ...moneyUnits });
export const MoneyRangeSchema = z
  .strictObject({ type: z.literal('range'), min: amount, max: amount, ...moneyUnits })
  .refine((m) => m.min <= m.max, { message: 'Range minimum must not exceed the maximum', path: ['min'] });

export const MoneySchema = z.discriminatedUnion('type', [MoneyAmountSchema, MoneyRangeSchema]);
export type Money = z.infer<typeof MoneySchema>;

// --- Scope ---------------------------------------------------------------------------------

/** Free-text question fingerprint (sha256 hex or another stable digest of the normalised label). */
export const FingerprintSchema = z.string().min(8).max(MAX_ID_LENGTH);
const city = z.string().min(1).max(MAX_SHORT_TEXT);

/** The general scope shape (all fields optional). Each key narrows it: see ANSWER_KEY_SCOPE. */
export const AnswerScopeSchema = z.strictObject({
  country: CountryCodeSchema.optional(),
  city: city.optional(),
  skillId: SkillIdSchema.optional(),
  fingerprint: FingerprintSchema.optional(),
});
export type AnswerScope = z.infer<typeof AnswerScopeSchema>;

const noScope = z.strictObject({});
const countryScope = z.strictObject({ country: CountryCodeSchema });
const optionalCountryScope = z.strictObject({ country: CountryCodeSchema.optional() });

export const ANSWER_SCOPE_SCHEMAS = {
  relocation: z.strictObject({ country: CountryCodeSchema, city: city.optional() }),
  'compensation.expected': optionalCountryScope,
  'compensation.current': optionalCountryScope,
  notice_period: noScope,
  earliest_start: noScope,
  'experience.total': noScope,
  'experience.skill': z.strictObject({ skillId: SkillIdSchema }),
  work_authorization: countryScope,
  sponsorship_required: countryScope,
  custom: z.strictObject({ fingerprint: FingerprintSchema }),
} as const;

// --- Values --------------------------------------------------------------------------------

const months = z.number().int().min(0).max(MAX_EXPERIENCE_MONTHS);

export const RelocationValueSchema = z.strictObject({
  answer: TriStateSchema,
  conditions: z.string().max(MAX_ANSWER_CONDITIONS).nullable(),
});
export const CompensationValueSchema = z.strictObject({
  money: MoneySchema,
  /** Allows month <-> year conversion (x12 / ÷12) in the same currency and basis. Nothing else converts. */
  allowPeriodConversion: z.boolean(),
});
export const NoticePeriodValueSchema = z.strictObject({ days: z.number().int().min(0).max(MAX_NOTICE_DAYS) });
export const EarliestStartValueSchema = z.union([
  z.strictObject({ date: IsoDateSchema }),
  z.strictObject({ afterNoticePeriod: z.literal(true) }),
]);
export const ExperienceValueSchema = z.strictObject({ months });
/** Preference-grade only: used for search and ranking, never sent as an attestation. */
export const WorkAuthorizationValueSchema = z.strictObject({
  answer: TriStateSchema,
  detail: z.string().max(MAX_ANSWER_CONDITIONS).nullable(),
});
export const SponsorshipValueSchema = z.strictObject({ answer: TriStateSchema });
export const CustomValueSchema = z.strictObject({ text: z.string().min(1).max(MAX_CUSTOM_ANSWER_TEXT) });

export type RelocationValue = z.infer<typeof RelocationValueSchema>;
export type CompensationValue = z.infer<typeof CompensationValueSchema>;
export type NoticePeriodValue = z.infer<typeof NoticePeriodValueSchema>;
export type EarliestStartValue = z.infer<typeof EarliestStartValueSchema>;
export type ExperienceValue = z.infer<typeof ExperienceValueSchema>;
export type WorkAuthorizationValue = z.infer<typeof WorkAuthorizationValueSchema>;
export type SponsorshipValue = z.infer<typeof SponsorshipValueSchema>;
export type CustomValue = z.infer<typeof CustomValueSchema>;

export const ANSWER_VALUE_SCHEMAS = {
  relocation: RelocationValueSchema,
  'compensation.expected': CompensationValueSchema,
  'compensation.current': CompensationValueSchema,
  notice_period: NoticePeriodValueSchema,
  earliest_start: EarliestStartValueSchema,
  'experience.total': ExperienceValueSchema,
  'experience.skill': ExperienceValueSchema,
  work_authorization: WorkAuthorizationValueSchema,
  sponsorship_required: SponsorshipValueSchema,
  custom: CustomValueSchema,
} as const;

// --- Records -------------------------------------------------------------------------------

/** `value` is present exactly when `state` is `answered`. */
function valueMatchesState(record: { state: string; value: unknown }): boolean {
  return (record.state === 'answered') === (record.value !== null);
}
const VALUE_STATE_ISSUE = {
  message: 'value must be set when state is "answered" and null otherwise',
  path: ['value'],
};

function inputVariant<K extends keyof typeof ANSWER_VALUE_SCHEMAS>(key: K) {
  return z.strictObject({
    key: z.literal(key),
    scope: ANSWER_SCOPE_SCHEMAS[key],
    state: AnswerStateSchema,
    // z.nullable(), not .nullable(): a method call on the generic lookup would widen to every value shape.
    value: z.nullable(ANSWER_VALUE_SCHEMAS[key]),
    reusePermission: ReusePermissionSchema,
    expiresAt: IsoDateTimeSchema.nullable(),
  });
}

/** `answerPut` body: one variant per AnswerKey, each with its own scope and value shape. */
export const AnswerInputSchema = z
  .discriminatedUnion('key', [
    inputVariant('relocation'),
    inputVariant('compensation.expected'),
    inputVariant('compensation.current'),
    inputVariant('notice_period'),
    inputVariant('earliest_start'),
    inputVariant('experience.total'),
    inputVariant('experience.skill'),
    inputVariant('work_authorization'),
    inputVariant('sponsorship_required'),
    inputVariant('custom'),
  ])
  .refine(valueMatchesState, VALUE_STATE_ISSUE);
export type AnswerInput = z.infer<typeof AnswerInputSchema>;

function recordVariant<K extends keyof typeof ANSWER_VALUE_SCHEMAS>(key: K) {
  return z.strictObject({
    id: UuidSchema,
    key: z.literal(key),
    scope: ANSWER_SCOPE_SCHEMAS[key],
    state: AnswerStateSchema,
    // z.nullable(), not .nullable(): a method call on the generic lookup would widen to every value shape.
    value: z.nullable(ANSWER_VALUE_SCHEMAS[key]),
    source: AnswerSourceSchema,
    reusePermission: ReusePermissionSchema,
    approvedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema.nullable(),
  });
}

/** The active record for one (user, key, scope). Saving again supersedes it. */
export const AnswerRecordSchema = z
  .discriminatedUnion('key', [
    recordVariant('relocation'),
    recordVariant('compensation.expected'),
    recordVariant('compensation.current'),
    recordVariant('notice_period'),
    recordVariant('earliest_start'),
    recordVariant('experience.total'),
    recordVariant('experience.skill'),
    recordVariant('work_authorization'),
    recordVariant('sponsorship_required'),
    recordVariant('custom'),
  ])
  .refine(valueMatchesState, VALUE_STATE_ISSUE);
export type AnswerRecord = z.infer<typeof AnswerRecordSchema>;

/** The record variant for one key, e.g. `AnswerRecordOf<'relocation'>`. */
export type AnswerRecordOf<K extends AnswerRecord['key']> = Extract<AnswerRecord, { key: K }>;
/** The value shape for one key, e.g. `AnswerValueOf<'compensation.expected'>`. */
export type AnswerValueOf<K extends AnswerRecord['key']> = NonNullable<AnswerRecordOf<K>['value']>;

export const AnswerListSchema = z.object({ items: z.array(AnswerRecordSchema).max(MAX_ANSWERS_PER_USER) });
export type AnswerList = z.infer<typeof AnswerListSchema>;

// --- Questionnaire -------------------------------------------------------------------------

export const QuestionnaireItemSchema = z.object({
  /** One of QUESTIONNAIRE_ITEM_IDS, optionally suffixed `:<scope>` (e.g. `relocation:AE:Dubai`). */
  id: z.string().min(1).max(MAX_ID_LENGTH),
  required: z.boolean(),
  satisfied: z.boolean(),
  state: QuestionnaireItemStateSchema,
});
export type QuestionnaireItem = z.infer<typeof QuestionnaireItemSchema>;

export const QuestionnaireStatusSchema = z.object({
  complete: z.boolean(),
  items: z.array(QuestionnaireItemSchema).max(MAX_QUESTIONNAIRE_ITEMS),
});
export type QuestionnaireStatus = z.infer<typeof QuestionnaireStatusSchema>;
