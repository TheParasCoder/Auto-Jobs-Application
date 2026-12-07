// One `z.enum` per `as const` array of ../enums. Naming: FOO_BARS -> FooBarSchema.
import { z } from 'zod';

import {
  ANSWER_KEYS,
  ANSWER_SOURCES,
  ANSWER_STATES,
  APP_ENVS,
  APPLICATION_EVENT_TYPES,
  APPLICATION_MODES,
  APPLICATION_OUTCOMES,
  APPLICATION_STATUSES,
  ATTEMPT_STATUSES,
  AUTH_PROVIDERS,
  CAPABILITIES,
  COMPENSATION_KINDS,
  CONSENT_KINDS,
  COUNTER_BUCKETS,
  COVERAGE_STATES,
  CV_ASSET_STATUSES,
  CV_FILE_TYPES,
  CV_MANUAL_REASONS,
  CV_REJECT_REASONS,
  DRAFT_STATUSES,
  EMPLOYMENT_TYPES,
  EVENT_TYPES,
  FIELD_ORIGINS,
  JOB_KINDS,
  JOB_SOURCE_KINDS,
  JOB_STATUSES,
  JOURNEY_STEPS,
  LINK_KINDS,
  MATCH_CLASSES,
  NEXT_ACTION_KINDS,
  OUTCOME_STATUSES,
  PAY_BASES,
  PAY_COMPONENTS,
  PAY_PERIODS,
  PAY_SCALES,
  PORTAL_IDS,
  PORTAL_MODES,
  PROFILE_QUESTION_FIELDS,
  PROFILE_REVISION_STATUSES,
  PROFILE_SCALAR_PATHS,
  PROPOSAL_STATUSES,
  PROVIDER_IDS,
  QUESTION_TYPES,
  QUESTIONNAIRE_ITEM_STATES,
  QUEUE_JOB_STATUSES,
  RECONCILE_RESOLUTIONS,
  REUSE_PERMISSIONS,
  REVIEW_REASONS,
  ROUTE_EVIDENCE_SOURCES,
  ROUTE_FILTERS,
  ROUTE_LABELS,
  ROUTE_TYPES,
  RUN_EVENT_TYPES,
  RUN_ITEM_STATES,
  RUN_STATUSES,
  SEARCH_RUN_STATUSES,
  SENSITIVITIES,
  SUBMIT_AMBIGUOUS_REASONS,
  SUBMIT_REJECT_CODES,
  TIME_UNITS,
  TRI_STATES,
  USER_STATUSES,
  WORK_MODES,
} from '../enums';

export const ApplicationStatusSchema = z.enum(APPLICATION_STATUSES);
export const RouteTypeSchema = z.enum(ROUTE_TYPES);
export const RouteEvidenceSourceSchema = z.enum(ROUTE_EVIDENCE_SOURCES);
export const ProviderIdSchema = z.enum(PROVIDER_IDS);
export const PortalIdSchema = z.enum(PORTAL_IDS);
export const CapabilitySchema = z.enum(CAPABILITIES);
export const TriStateSchema = z.enum(TRI_STATES);
export const WorkModeSchema = z.enum(WORK_MODES);
export const EmploymentTypeSchema = z.enum(EMPLOYMENT_TYPES);
export const PayPeriodSchema = z.enum(PAY_PERIODS);
export const PayBasisSchema = z.enum(PAY_BASES);
export const PayComponentSchema = z.enum(PAY_COMPONENTS);
export const PayScaleSchema = z.enum(PAY_SCALES);
export const CompensationKindSchema = z.enum(COMPENSATION_KINDS);
export const AnswerStateSchema = z.enum(ANSWER_STATES);
export const AnswerSourceSchema = z.enum(ANSWER_SOURCES);
export const ReusePermissionSchema = z.enum(REUSE_PERMISSIONS);
export const CvAssetStatusSchema = z.enum(CV_ASSET_STATUSES);
export const CvRejectReasonSchema = z.enum(CV_REJECT_REASONS);
export const CvManualReasonSchema = z.enum(CV_MANUAL_REASONS);
export const FieldOriginSchema = z.enum(FIELD_ORIGINS);
export const SearchRunStatusSchema = z.enum(SEARCH_RUN_STATUSES);
export const MatchClassSchema = z.enum(MATCH_CLASSES);
export const CoverageStateSchema = z.enum(COVERAGE_STATES);
export const JobStatusSchema = z.enum(JOB_STATUSES);
export const RunStatusSchema = z.enum(RUN_STATUSES);
export const RunItemStateSchema = z.enum(RUN_ITEM_STATES);
export const AttemptStatusSchema = z.enum(ATTEMPT_STATUSES);
export const SensitivitySchema = z.enum(SENSITIVITIES);
export const ReviewReasonSchema = z.enum(REVIEW_REASONS);
export const AppEnvSchema = z.enum(APP_ENVS);

export const AnswerKeySchema = z.enum(ANSWER_KEYS);
export const QuestionnaireItemStateSchema = z.enum(QUESTIONNAIRE_ITEM_STATES);
export const LinkKindSchema = z.enum(LINK_KINDS);
export const ProfileRevisionStatusSchema = z.enum(PROFILE_REVISION_STATUSES);
export const ProposalStatusSchema = z.enum(PROPOSAL_STATUSES);
export const CvFileTypeSchema = z.enum(CV_FILE_TYPES);
export const ProfileScalarPathSchema = z.enum(PROFILE_SCALAR_PATHS);
export const RouteFilterSchema = z.enum(ROUTE_FILTERS);
export const QuestionTypeSchema = z.enum(QUESTION_TYPES);
export const TimeUnitSchema = z.enum(TIME_UNITS);
export const ProfileQuestionFieldSchema = z.enum(PROFILE_QUESTION_FIELDS);
export const JobSourceKindSchema = z.enum(JOB_SOURCE_KINDS);
export const RouteLabelSchema = z.enum(ROUTE_LABELS);
export const PortalModeSchema = z.enum(PORTAL_MODES);
export const ApplicationModeSchema = z.enum(APPLICATION_MODES);
export const DraftStatusSchema = z.enum(DRAFT_STATUSES);
export const ReconcileResolutionSchema = z.enum(RECONCILE_RESOLUTIONS);
export const CounterBucketSchema = z.enum(COUNTER_BUCKETS);
export const ApplicationEventTypeSchema = z.enum(APPLICATION_EVENT_TYPES);
export const RunEventTypeSchema = z.enum(RUN_EVENT_TYPES);
export const EventTypeSchema = z.enum(EVENT_TYPES);
export const ConsentKindSchema = z.enum(CONSENT_KINDS);
export const SubmitRejectCodeSchema = z.enum(SUBMIT_REJECT_CODES);
export const SubmitAmbiguousReasonSchema = z.enum(SUBMIT_AMBIGUOUS_REASONS);
export const AuthProviderSchema = z.enum(AUTH_PROVIDERS);
export const UserStatusSchema = z.enum(USER_STATUSES);
export const JobKindSchema = z.enum(JOB_KINDS);
export const QueueJobStatusSchema = z.enum(QUEUE_JOB_STATUSES);
export const ApplicationOutcomeSchema = z.enum(APPLICATION_OUTCOMES);
export const OutcomeStatusSchema = z.enum(OUTCOME_STATUSES);
export const JourneyStepSchema = z.enum(JOURNEY_STEPS);
export const NextActionKindSchema = z.enum(NEXT_ACTION_KINDS);
