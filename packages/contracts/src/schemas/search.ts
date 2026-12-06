import { z } from 'zod';

import {
  MAX_COMPANY_NAME,
  MAX_COVERAGE_ENTRIES,
  MAX_LINE_TEXT,
  MAX_PORTAL_INSTRUCTIONS,
  MAX_SHORT_TEXT,
  MAX_TARGET_LOCATIONS,
  MAX_TARGET_TITLES,
} from '../limits';
import {
  CodeSchema,
  CountSchema,
  IsoDateTimeSchema,
  PaginationQuerySchema,
  UrlStringSchema,
  UuidSchema,
  pageOf,
} from './common';
import {
  CoverageStateSchema,
  JobSourceKindSchema,
  MatchClassSchema,
  PortalIdSchema,
  PortalModeSchema,
  ProviderIdSchema,
  RouteFilterSchema,
  SearchRunStatusSchema,
} from './enum-schemas';
import { ApplicationRefSchema, JobSummarySchema, MatchResultSchema } from './jobs';
import {
  BoardSelectionSchema,
  PreferencesSchema,
  TargetLocationSchema,
  TargetTitleSchema,
} from './preferences';

// --- Portals and sources -------------------------------------------------------------------

/** A portal card: link data only. No code path performs I/O against these sites. */
export const PortalSchema = z.object({
  id: PortalIdSchema,
  name: z.string().max(MAX_SHORT_TEXT),
  homeUrl: UrlStringSchema,
  /** A search link built from the candidate's first target title and location; null without them. */
  searchUrl: UrlStringSchema.nullable(),
  instructions: z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_PORTAL_INSTRUCTIONS),
  policyNote: z.string().max(MAX_LINE_TEXT),
  mode: PortalModeSchema,
});
export type Portal = z.infer<typeof PortalSchema>;

export const PortalListSchema = z.object({
  portals: z.array(PortalSchema).max(PortalIdSchema.options.length),
});
export type PortalList = z.infer<typeof PortalListSchema>;

export const BoardCoverageSchema = z.object({
  state: CoverageStateSchema,
  lastSuccessAt: IsoDateTimeSchema.nullable(),
  errorCode: CodeSchema.nullable(),
});
export type BoardCoverage = z.infer<typeof BoardCoverageSchema>;

/** An operator-approved feed as the source filter shows it. */
export const SourceBoardSchema = z.object({
  id: UuidSchema,
  provider: ProviderIdSchema,
  companyName: z.string().max(MAX_COMPANY_NAME),
  enabled: z.boolean(),
  isFixture: z.boolean(),
  postingCount: CountSchema,
  coverage: BoardCoverageSchema,
});
export type SourceBoard = z.infer<typeof SourceBoardSchema>;

export const SourceListSchema = z.object({ boards: z.array(SourceBoardSchema).max(MAX_COVERAGE_ENTRIES) });
export type SourceList = z.infer<typeof SourceListSchema>;

// --- Search runs ---------------------------------------------------------------------------

/** `searchStart` body: every field overrides the saved preference for this run only. */
export const SearchStartBodySchema = z.strictObject({
  routeFilter: RouteFilterSchema.optional(),
  boardIds: BoardSelectionSchema.optional(),
  titles: z.array(TargetTitleSchema).max(MAX_TARGET_TITLES).optional(),
  locations: z.array(TargetLocationSchema).max(MAX_TARGET_LOCATIONS).optional(),
});
export type SearchStartBody = z.infer<typeof SearchStartBodySchema>;

/** The effective parameters a run was started with (`search_runs.params`). */
export const SearchParamsSchema = z.object({
  routeFilter: RouteFilterSchema,
  boardIds: BoardSelectionSchema,
  /** The effective titles: explicit ones, else the CV suggestions. */
  titles: z.array(TargetTitleSchema).max(MAX_TARGET_TITLES),
  titlesSource: z.enum(['explicit', 'suggested']),
  locations: z.array(TargetLocationSchema).max(MAX_TARGET_LOCATIONS),
  /** Snapshot of the preferences at start, so results stay explainable after later edits. */
  preferences: PreferencesSchema,
});
export type SearchParams = z.infer<typeof SearchParamsSchema>;

/** `ready + needsReview + excluded = uniqueMatches`; `postingsFound` counts the aliases behind them. */
export const SearchCountsSchema = z.object({
  postingsFound: CountSchema,
  uniqueMatches: CountSchema,
  ready: CountSchema,
  needsReview: CountSchema,
  excluded: CountSchema,
});
export type SearchCounts = z.infer<typeof SearchCountsSchema>;

export const ZERO_SEARCH_COUNTS: Readonly<SearchCounts> = {
  postingsFound: 0,
  uniqueMatches: 0,
  ready: 0,
  needsReview: 0,
  excluded: 0,
};

/** Per selected board: how current the data behind this run was. */
export const SearchCoverageEntrySchema = z.object({
  boardId: UuidSchema,
  state: CoverageStateSchema,
  lastSuccessAt: IsoDateTimeSchema.nullable(),
  errorCode: CodeSchema.nullable(),
});
export type SearchCoverageEntry = z.infer<typeof SearchCoverageEntrySchema>;

export const SearchCoverageSchema = z.array(SearchCoverageEntrySchema).max(MAX_COVERAGE_ENTRIES);
export type SearchCoverage = z.infer<typeof SearchCoverageSchema>;

export const SearchRunSchema = z.object({
  id: UuidSchema,
  status: SearchRunStatusSchema,
  params: SearchParamsSchema,
  /** All zero until the run finishes. */
  counts: SearchCountsSchema,
  coverage: SearchCoverageSchema,
  createdAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  finishedAt: IsoDateTimeSchema.nullable(),
  errorCode: CodeSchema.nullable(),
});
export type SearchRun = z.infer<typeof SearchRunSchema>;

export const SearchLatestSchema = z.object({ run: SearchRunSchema.nullable() });
export type SearchLatest = z.infer<typeof SearchLatestSchema>;

export const SearchResultSchema = z.object({
  job: JobSummarySchema,
  match: MatchResultSchema,
  application: ApplicationRefSchema.nullable(),
  /** A probable duplicate the candidate may merge by hand. Never merged automatically. */
  probableDuplicateOf: JobSummarySchema.nullable(),
  sourceLabel: JobSourceKindSchema,
  aliasCount: CountSchema,
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchResultsQuerySchema = PaginationQuerySchema.extend({
  classification: MatchClassSchema.optional(),
  /** Applied with the effective route (including the user's label). Defaults to the run's filter. */
  route: RouteFilterSchema.optional(),
});
export type SearchResultsQuery = z.infer<typeof SearchResultsQuerySchema>;

export const SearchResultsPageSchema = pageOf(SearchResultSchema);
export type SearchResultsPage = z.infer<typeof SearchResultsPageSchema>;

// --- Counters ------------------------------------------------------------------------------

/** One number per counter bucket; an application is in at most one (see STATUS_BUCKET). */
export const ApplicationCountersSchema = z.object({
  ready: CountSchema,
  needsReview: CountSchema,
  inProgress: CountSchema,
  confirmedSubmitted: CountSchema,
  manuallyReported: CountSchema,
});
export type ApplicationCounters = z.infer<typeof ApplicationCountersSchema>;

export const CountersSchema = z.object({
  /** Counts of the requested (or latest) search run; null when there is none. */
  search: SearchCountsSchema.nullable(),
  applications: ApplicationCountersSchema,
});
export type Counters = z.infer<typeof CountersSchema>;

export const CountersQuerySchema = z.object({ runId: UuidSchema.optional() });
export type CountersQuery = z.infer<typeof CountersQuerySchema>;
