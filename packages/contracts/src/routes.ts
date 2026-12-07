// The route table: ROUTE_META plus the Zod schemas of every endpoint (30-api section 5).
// The API registers each route from here and parses the handler's result with `response` before
// sending; the extension types its client from the same table through ./route-types.
// Request bodies are strict objects, query schemas coerce strings, responses strip unknown keys.
import { z } from 'zod';

import type { RouteId, RouteMeta } from './route-meta';
import { ROUTE_META } from './route-meta';
import {
  AccountDeleteBodySchema,
  AccountExportSchema,
  AnswerInputSchema,
  AnswerListSchema,
  AnswerRecordSchema,
  ApplicationAnswerBodySchema,
  ApplicationCreateBodySchema,
  ApplicationDetailSchema,
  ApplicationEventPageSchema,
  ApplicationOutcomeBodySchema,
  ApplicationListQuerySchema,
  ApplicationPageSchema,
  ApplicationPrepareDraftBodySchema,
  ApplicationReconcileBodySchema,
  ApplicationSchema,
  ApplicationsPrepareBatchBodySchema,
  AuthDevCallbackBodySchema,
  AutoApplyStateSchema,
  AutoApplySwitchBodySchema,
  AuthGoogleCallbackQuerySchema,
  AuthProvidersSchema,
  AuthRedeemBodySchema,
  AuthRefreshBodySchema,
  AuthStartQuerySchema,
  AutoRunCurrentSchema,
  AutoRunPreviewBodySchema,
  AutoRunPreviewSchema,
  AutoRunSchema,
  AutoRunStartBodySchema,
  CountersQuerySchema,
  CountersSchema,
  EventsQuerySchema,
  ExternalIdSchema,
  GuidedQueueSchema,
  HandoffSchema,
  HomeSummarySchema,
  JobDetailSchema,
  JobDismissDuplicateBodySchema,
  JobImportManualBodySchema,
  JobMergeBodySchema,
  JobSetRouteLabelBodySchema,
  MeSchema,
  MetaSchema,
  NoContentSchema,
  PolicySchema,
  PortalListSchema,
  PreferencesDocumentSchema,
  PreferencesPutBodySchema,
  PrepareBatchResultSchema,
  ProfileApplyProposalBodySchema,
  ProfileApproveBodySchema,
  ProfileKitSchema,
  ProfileRevisionSchema,
  ProfileSaveDraftBodySchema,
  ProfileStateSchema,
  QuestionnaireStatusSchema,
  ReceiptSchema,
  ResumeExtractionSchema,
  ResumeListSchema,
  ResumeSchema,
  ResumeSelectResponseSchema,
  RunEventPageSchema,
  SearchLatestSchema,
  SearchResultsPageSchema,
  SearchResultsQuerySchema,
  SearchRunSchema,
  SearchStartBodySchema,
  SessionTokensSchema,
  SourceListSchema,
  SuggestedTitlesSchema,
  TokenPairSchema,
  UuidSchema,
} from './schemas';

export interface RouteSchemas {
  /** Path parameters (names match the `:param` segments of `path`). */
  params?: z.ZodType;
  /** Query string. Values arrive as strings: these schemas coerce. */
  query?: z.ZodType;
  /** JSON body. Always a strict object: unknown keys are a `validation_failed`. */
  body?: z.ZodType;
  /** What a handler's result is parsed with before it is sent. `z.void()` for 204. */
  response: z.ZodType;
}

export type RouteDef = RouteMeta & RouteSchemas;

function define<M extends RouteMeta, S extends RouteSchemas>(meta: M, schemas: S): M & S {
  return { ...meta, ...schemas };
}

// --- Path parameters -----------------------------------------------------------------------

export const ResumeParamsSchema = z.object({ resumeId: UuidSchema });
export const ExtractionParamsSchema = z.object({ extractionId: UuidSchema });
export const AnswerParamsSchema = z.object({ answerId: UuidSchema });
export const SearchRunParamsSchema = z.object({ runId: UuidSchema });
export const JobParamsSchema = z.object({ jobId: UuidSchema });
export const ApplicationParamsSchema = z.object({ applicationId: UuidSchema });
export const ApplicationQuestionParamsSchema = z.object({
  applicationId: UuidSchema,
  questionId: ExternalIdSchema,
});
export const AutoRunParamsSchema = z.object({ runId: UuidSchema });

/** The content of a file download: raw bytes, sent as an attachment and never parsed as JSON. */
export const FileBytesSchema = z.instanceof(Uint8Array);

// --- The table -----------------------------------------------------------------------------

export const routes = {
  // Operational and sign-in
  meta: define(ROUTE_META.meta, { response: MetaSchema }),
  authProviders: define(ROUTE_META.authProviders, { response: AuthProvidersSchema }),
  authRedeem: define(ROUTE_META.authRedeem, { body: AuthRedeemBodySchema, response: SessionTokensSchema }),
  authRefresh: define(ROUTE_META.authRefresh, { body: AuthRefreshBodySchema, response: TokenPairSchema }),
  authLogout: define(ROUTE_META.authLogout, { response: NoContentSchema }),
  authRevokeAll: define(ROUTE_META.authRevokeAll, { response: NoContentSchema }),
  me: define(ROUTE_META.me, { response: MeSchema }),

  // Résumés
  resumeUpload: define(ROUTE_META.resumeUpload, { response: ResumeSchema }),
  resumeList: define(ROUTE_META.resumeList, { response: ResumeListSchema }),
  resumeGet: define(ROUTE_META.resumeGet, { params: ResumeParamsSchema, response: ResumeSchema }),
  resumeExtraction: define(ROUTE_META.resumeExtraction, {
    params: ResumeParamsSchema,
    response: ResumeExtractionSchema,
  }),
  resumeSelect: define(ROUTE_META.resumeSelect, {
    params: ResumeParamsSchema,
    response: ResumeSelectResponseSchema,
  }),
  resumeReparse: define(ROUTE_META.resumeReparse, { params: ResumeParamsSchema, response: ResumeSchema }),
  resumeDelete: define(ROUTE_META.resumeDelete, { params: ResumeParamsSchema, response: NoContentSchema }),
  resumeDownload: define(ROUTE_META.resumeDownload, {
    params: ResumeParamsSchema,
    response: FileBytesSchema,
  }),

  // Profile
  profileGet: define(ROUTE_META.profileGet, { response: ProfileStateSchema }),
  profileSaveDraft: define(ROUTE_META.profileSaveDraft, {
    body: ProfileSaveDraftBodySchema,
    response: ProfileRevisionSchema,
  }),
  profileApplyProposal: define(ROUTE_META.profileApplyProposal, {
    params: ExtractionParamsSchema,
    body: ProfileApplyProposalBodySchema,
    response: ProfileRevisionSchema,
  }),
  profileDismissProposal: define(ROUTE_META.profileDismissProposal, {
    params: ExtractionParamsSchema,
    response: NoContentSchema,
  }),
  profileApprove: define(ROUTE_META.profileApprove, {
    body: ProfileApproveBodySchema,
    response: ProfileRevisionSchema,
  }),
  profileKit: define(ROUTE_META.profileKit, { response: ProfileKitSchema }),
  profileSuggestedTitles: define(ROUTE_META.profileSuggestedTitles, { response: SuggestedTitlesSchema }),

  // Preferences, answers, questionnaire
  preferencesGet: define(ROUTE_META.preferencesGet, { response: PreferencesDocumentSchema }),
  preferencesPut: define(ROUTE_META.preferencesPut, {
    body: PreferencesPutBodySchema,
    response: PreferencesDocumentSchema,
  }),
  answersList: define(ROUTE_META.answersList, { response: AnswerListSchema }),
  answerPut: define(ROUTE_META.answerPut, { body: AnswerInputSchema, response: AnswerRecordSchema }),
  answerDelete: define(ROUTE_META.answerDelete, { params: AnswerParamsSchema, response: NoContentSchema }),
  questionnaireGet: define(ROUTE_META.questionnaireGet, { response: QuestionnaireStatusSchema }),
  questionnaireComplete: define(ROUTE_META.questionnaireComplete, { response: QuestionnaireStatusSchema }),

  // Discovery
  portalsList: define(ROUTE_META.portalsList, { response: PortalListSchema }),
  sourcesList: define(ROUTE_META.sourcesList, { response: SourceListSchema }),
  searchStart: define(ROUTE_META.searchStart, { body: SearchStartBodySchema, response: SearchRunSchema }),
  searchGet: define(ROUTE_META.searchGet, { params: SearchRunParamsSchema, response: SearchRunSchema }),
  searchLatest: define(ROUTE_META.searchLatest, { response: SearchLatestSchema }),
  searchResults: define(ROUTE_META.searchResults, {
    params: SearchRunParamsSchema,
    query: SearchResultsQuerySchema,
    response: SearchResultsPageSchema,
  }),
  jobGet: define(ROUTE_META.jobGet, { params: JobParamsSchema, response: JobDetailSchema }),
  jobImportManual: define(ROUTE_META.jobImportManual, {
    body: JobImportManualBodySchema,
    response: JobDetailSchema,
  }),
  jobSetRouteLabel: define(ROUTE_META.jobSetRouteLabel, {
    params: JobParamsSchema,
    body: JobSetRouteLabelBodySchema,
    response: JobDetailSchema,
  }),
  jobMerge: define(ROUTE_META.jobMerge, {
    params: JobParamsSchema,
    body: JobMergeBodySchema,
    response: NoContentSchema,
  }),
  jobUnmerge: define(ROUTE_META.jobUnmerge, { params: JobParamsSchema, response: NoContentSchema }),
  jobDismissDuplicate: define(ROUTE_META.jobDismissDuplicate, {
    params: JobParamsSchema,
    body: JobDismissDuplicateBodySchema,
    response: NoContentSchema,
  }),
  countersGet: define(ROUTE_META.countersGet, { query: CountersQuerySchema, response: CountersSchema }),

  // Applications
  applicationCreate: define(ROUTE_META.applicationCreate, {
    body: ApplicationCreateBodySchema,
    response: ApplicationSchema,
  }),
  applicationList: define(ROUTE_META.applicationList, {
    query: ApplicationListQuerySchema,
    response: ApplicationPageSchema,
  }),
  applicationGet: define(ROUTE_META.applicationGet, {
    params: ApplicationParamsSchema,
    response: ApplicationDetailSchema,
  }),
  applicationPrepareDraft: define(ROUTE_META.applicationPrepareDraft, {
    params: ApplicationParamsSchema,
    body: ApplicationPrepareDraftBodySchema,
    response: ApplicationDetailSchema,
  }),
  applicationAnswer: define(ROUTE_META.applicationAnswer, {
    params: ApplicationQuestionParamsSchema,
    body: ApplicationAnswerBodySchema,
    response: ApplicationDetailSchema,
  }),
  applicationHandoff: define(ROUTE_META.applicationHandoff, {
    params: ApplicationParamsSchema,
    response: HandoffSchema,
  }),
  applicationManualReport: define(ROUTE_META.applicationManualReport, {
    params: ApplicationParamsSchema,
    response: ApplicationSchema,
  }),
  applicationSkip: define(ROUTE_META.applicationSkip, {
    params: ApplicationParamsSchema,
    response: ApplicationSchema,
  }),
  applicationRestore: define(ROUTE_META.applicationRestore, {
    params: ApplicationParamsSchema,
    response: ApplicationSchema,
  }),
  applicationReconcile: define(ROUTE_META.applicationReconcile, {
    params: ApplicationParamsSchema,
    body: ApplicationReconcileBodySchema,
    response: ApplicationSchema,
  }),
  applicationEvents: define(ROUTE_META.applicationEvents, {
    params: ApplicationParamsSchema,
    query: EventsQuerySchema,
    response: ApplicationEventPageSchema,
  }),
  applicationReceipt: define(ROUTE_META.applicationReceipt, {
    params: ApplicationParamsSchema,
    response: ReceiptSchema,
  }),
  applicationOutcome: define(ROUTE_META.applicationOutcome, {
    params: ApplicationParamsSchema,
    body: ApplicationOutcomeBodySchema,
    response: ApplicationSchema,
  }),
  applicationsPrepareBatch: define(ROUTE_META.applicationsPrepareBatch, {
    body: ApplicationsPrepareBatchBodySchema,
    response: PrepareBatchResultSchema,
  }),
  guidedQueue: define(ROUTE_META.guidedQueue, { response: GuidedQueueSchema }),

  // Auto runs
  autoRunPreview: define(ROUTE_META.autoRunPreview, {
    body: AutoRunPreviewBodySchema,
    response: AutoRunPreviewSchema,
  }),
  autoRunStart: define(ROUTE_META.autoRunStart, { body: AutoRunStartBodySchema, response: AutoRunSchema }),
  autoRunCurrent: define(ROUTE_META.autoRunCurrent, { response: AutoRunCurrentSchema }),
  autoRunGet: define(ROUTE_META.autoRunGet, { params: AutoRunParamsSchema, response: AutoRunSchema }),
  autoRunPause: define(ROUTE_META.autoRunPause, { params: AutoRunParamsSchema, response: AutoRunSchema }),
  autoRunResume: define(ROUTE_META.autoRunResume, { params: AutoRunParamsSchema, response: AutoRunSchema }),
  autoRunStop: define(ROUTE_META.autoRunStop, { params: AutoRunParamsSchema, response: AutoRunSchema }),
  autoRunEvents: define(ROUTE_META.autoRunEvents, {
    params: AutoRunParamsSchema,
    query: EventsQuerySchema,
    response: RunEventPageSchema,
  }),

  // The guided journey: Auto apply switch and Home
  autoApplyGet: define(ROUTE_META.autoApplyGet, { response: AutoApplyStateSchema }),
  autoApplySwitch: define(ROUTE_META.autoApplySwitch, {
    body: AutoApplySwitchBodySchema,
    response: AutoApplyStateSchema,
  }),
  homeSummary: define(ROUTE_META.homeSummary, { response: HomeSummarySchema }),

  // Policy and account
  policyGet: define(ROUTE_META.policyGet, { response: PolicySchema }),
  accountExport: define(ROUTE_META.accountExport, { response: AccountExportSchema }),
  accountDelete: define(ROUTE_META.accountDelete, {
    body: AccountDeleteBodySchema,
    response: NoContentSchema,
  }),
} satisfies Record<RouteId, RouteDef>;

export type Routes = typeof routes;

/** Every route as a list, in table order (handy for registering and for tests). */
export const ROUTE_LIST: readonly RouteDef[] = Object.values(routes);

// --- Browser-facing sign-in pages ----------------------------------------------------------

export interface AuthBrowserRoute {
  readonly id: string;
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly provider: 'google' | 'dev';
  /** What a successful request answers with: a 302, or a small script-free HTML page. */
  readonly responds: 'redirect' | 'html';
  /** Dev sign-in routes exist only outside production and only when it is enabled. */
  readonly devOnly: boolean;
  readonly query?: z.ZodType;
  /** `application/x-www-form-urlencoded` form body. */
  readonly form?: z.ZodType;
}

/**
 * The sign-in endpoints a browser visits (30-api section 4). They redirect or render HTML, so they
 * are not JSON routes and are not in `routes` / ROUTE_META. Invalid input renders a plain HTML
 * error page: never a redirect to an unvalidated address.
 */
export const AUTH_BROWSER_ROUTES = {
  authGoogleStart: {
    id: 'authGoogleStart',
    method: 'GET',
    path: '/v1/auth/google/start',
    provider: 'google',
    responds: 'redirect',
    devOnly: false,
    query: AuthStartQuerySchema,
  },
  authGoogleCallback: {
    id: 'authGoogleCallback',
    method: 'GET',
    path: '/v1/auth/google/callback',
    provider: 'google',
    responds: 'redirect',
    devOnly: false,
    query: AuthGoogleCallbackQuerySchema,
  },
  authDevStart: {
    id: 'authDevStart',
    method: 'GET',
    path: '/v1/auth/dev/start',
    provider: 'dev',
    responds: 'html',
    devOnly: true,
    query: AuthStartQuerySchema,
  },
  authDevCallback: {
    id: 'authDevCallback',
    method: 'POST',
    path: '/v1/auth/dev/callback',
    provider: 'dev',
    responds: 'redirect',
    devOnly: true,
    form: AuthDevCallbackBodySchema,
  },
} as const satisfies Record<string, AuthBrowserRoute>;

export type AuthBrowserRouteId = keyof typeof AUTH_BROWSER_ROUTES;
