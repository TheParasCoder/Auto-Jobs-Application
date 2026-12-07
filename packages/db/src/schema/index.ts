import {
  applicationAttempts,
  applicationDrafts,
  applicationEvents,
  applications,
  autoApplySettings,
  autoRunItems,
  autoRuns,
  consentReceipts,
  killSwitches,
  providerGrants,
  providerReceipts,
  userDailyCounters,
} from './applications';
import {
  canonicalJobs,
  jobSourceAliases,
  searchResults,
  searchRuns,
  sourceBoards,
  userJobLinks,
} from './discovery';
import { auditEvents, authRefreshTokens, authSessions, authTransactions, users } from './identity';
import { accountDeletions, idempotencyKeys, jobs } from './infra';
import {
  candidateProfiles,
  cvAssets,
  cvExtractions,
  profileRevisions,
  searchPreferences,
  verifiedAnswers,
} from './profile';

export * from './applications';
export * from './discovery';
export * from './identity';
export * from './infra';
export * from './profile';

/** Every table, keyed by its export name. Both drivers are created with exactly this object. */
export const schema = {
  users,
  authTransactions,
  authSessions,
  authRefreshTokens,
  auditEvents,
  cvAssets,
  cvExtractions,
  profileRevisions,
  candidateProfiles,
  searchPreferences,
  verifiedAnswers,
  sourceBoards,
  canonicalJobs,
  jobSourceAliases,
  userJobLinks,
  searchRuns,
  searchResults,
  applications,
  applicationDrafts,
  applicationEvents,
  consentReceipts,
  autoRuns,
  autoRunItems,
  autoApplySettings,
  userDailyCounters,
  applicationAttempts,
  providerReceipts,
  providerGrants,
  killSwitches,
  jobs,
  idempotencyKeys,
  accountDeletions,
};
export type Schema = typeof schema;
