import { z } from 'zod';

import {
  DEFAULT_PER_DAY_CAP,
  DEFAULT_PER_RUN_CAP,
  MAX_BOARD_IDS,
  MAX_COMPANY_NAME,
  MAX_EXCLUDE_ENTRIES,
  MAX_JOB_TITLE,
  MAX_PER_DAY_CAP,
  MAX_PER_RUN_CAP,
  MAX_SHORT_TEXT,
  MAX_TARGET_LOCATIONS,
  MAX_TARGET_TITLES,
  RANKING_WEIGHT_TOTAL,
} from '../limits';
import { CountryCodeSchema, CurrencyCodeSchema, UuidSchema, VersionSchema } from './common';
import { EmploymentTypeSchema, RouteFilterSchema, TriStateSchema, WorkModeSchema } from './enum-schemas';

const weight = z.number().int().min(0).max(RANKING_WEIGHT_TOTAL);

/** Integers that sum to exactly 100. */
export const RankingWeightsSchema = z
  .strictObject({
    skills: weight,
    title: weight,
    location: weight,
    experience: weight,
    compensation: weight,
  })
  .refine((w) => w.skills + w.title + w.location + w.experience + w.compensation === RANKING_WEIGHT_TOTAL, {
    message: 'Ranking weights must sum to 100',
  });
export type RankingWeights = z.infer<typeof RankingWeightsSchema>;

export const DEFAULT_RANKING_WEIGHTS: Readonly<RankingWeights> = {
  skills: 35,
  title: 25,
  location: 20,
  experience: 15,
  compensation: 5,
};

/** A target location: a country, optionally narrowed to a city. */
export const TargetLocationSchema = z.strictObject({
  city: z.string().min(1).max(MAX_SHORT_TEXT).nullable(),
  country: CountryCodeSchema,
});
export type TargetLocation = z.infer<typeof TargetLocationSchema>;

export const TargetTitleSchema = z.string().min(1).max(MAX_JOB_TITLE);

/** `'all'`, or the ids of the source boards a search may use. Never affects the portal cards. */
export const BoardSelectionSchema = z.union([z.literal('all'), z.array(UuidSchema).max(MAX_BOARD_IDS)]);
export type BoardSelection = z.infer<typeof BoardSelectionSchema>;

export const HardRulesSchema = z.strictObject({
  compensationMinimum: z.boolean(),
  locationRequired: z.boolean(),
  workModeRequired: z.boolean(),
  excludeCompanies: z.array(z.string().min(1).max(MAX_COMPANY_NAME)).max(MAX_EXCLUDE_ENTRIES),
  excludeKeywords: z.array(z.string().min(1).max(MAX_SHORT_TEXT)).max(MAX_EXCLUDE_ENTRIES),
  sponsorshipUnavailableIsDealBreaker: z.boolean(),
});
export type HardRules = z.infer<typeof HardRulesSchema>;

export const AutoApplyCapsSchema = z.strictObject({
  perRunCap: z.number().int().min(1).max(MAX_PER_RUN_CAP),
  perDayCap: z.number().int().min(1).max(MAX_PER_DAY_CAP),
});
export type AutoApplyCaps = z.infer<typeof AutoApplyCapsSchema>;

export const PreferencesSchema = z.strictObject({
  targetTitles: z.array(TargetTitleSchema).max(MAX_TARGET_TITLES),
  useSuggestedTitles: z.boolean(),
  locations: z.array(TargetLocationSchema).max(MAX_TARGET_LOCATIONS),
  workModes: z.array(WorkModeSchema).max(WorkModeSchema.options.length),
  employmentTypes: z.array(EmploymentTypeSchema).max(EmploymentTypeSchema.options.length),
  relocation: z.strictObject({ willing: TriStateSchema }),
  market: z.strictObject({ country: CountryCodeSchema.nullable(), currency: CurrencyCodeSchema.nullable() }),
  routeFilter: RouteFilterSchema,
  rankingWeights: RankingWeightsSchema,
  hardRules: HardRulesSchema,
  sources: z.strictObject({ boardIds: BoardSelectionSchema }),
  autoApply: AutoApplyCapsSchema,
});
export type Preferences = z.infer<typeof PreferencesSchema>;

/** What a user has before saving anything. Nothing is pre-answered; no market is assumed. */
export const DEFAULT_PREFERENCES: Readonly<Preferences> = {
  targetTitles: [],
  useSuggestedTitles: true,
  locations: [],
  workModes: [],
  employmentTypes: [],
  relocation: { willing: 'unknown' },
  market: { country: null, currency: null },
  routeFilter: 'all',
  rankingWeights: { ...DEFAULT_RANKING_WEIGHTS },
  hardRules: {
    compensationMinimum: false,
    locationRequired: false,
    workModeRequired: false,
    excludeCompanies: [],
    excludeKeywords: [],
    sponsorshipUnavailableIsDealBreaker: false,
  },
  sources: { boardIds: 'all' },
  autoApply: { perRunCap: DEFAULT_PER_RUN_CAP, perDayCap: DEFAULT_PER_DAY_CAP },
};

/** `preferencesGet` / `preferencesPut` response. `version` is 0 until the first save. */
export const PreferencesDocumentSchema = z.object({
  data: PreferencesSchema,
  version: VersionSchema,
});
export type PreferencesDocument = z.infer<typeof PreferencesDocumentSchema>;

export const PreferencesPutBodySchema = z.strictObject({
  data: PreferencesSchema,
  /** null = "nothing saved yet"; otherwise the version last read. */
  expectedVersion: VersionSchema.nullable(),
});
export type PreferencesPutBody = z.infer<typeof PreferencesPutBodySchema>;
