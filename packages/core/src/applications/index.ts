// Applications: one history per user and canonical job, drafts, manual handoff, the candidate's own
// reports, and what the auto-run slice needs to send one.
export { buildApplication, buildApplicationDetail } from './detail';
export { answerDraftQuestion, prepareDraft, selectDraftCv } from './draft';
export { recordOutcome } from './outcome';
export { currentDraft, findApplication, requireApplication } from './records';
export type {
  ApplicationCvRow,
  ApplicationDraftRow,
  ApplicationEventRow,
  ApplicationRow,
  ProviderReceiptRow,
} from './records';
export {
  applicationIdempotencyKey,
  buildReceiptSummary,
  buildSubmitRequest,
  draftRequiredReviewCount,
  evaluateApplicationEligibility,
  hashSubmitRequest,
  hasUnsettledAttempt,
  integrationAliasOf,
  jobRefOf,
  loadApplicationForRun,
  submitContactOf,
} from './run-support';
export type { ApplicationForRun, SubmitContact, SubmitCv, SubmitTarget } from './run-support';
export {
  createApplication,
  getApplication,
  getApplicationReceipt,
  listApplicationEvents,
  listApplications,
  openHandoff,
  reconcileManually,
  reportManual,
  restoreApplication,
  skipApplication,
} from './service';
export { transitionApplication, writeApplicationEvent } from './transition';
export type { ApplicationEventInput, ApplicationTransitionInput } from './transition';
