// Test harness, exported as `@jaa/core/testing`. Never imported by production code: it depends on
// @jaa/fixtures and on the test doubles of the other packages.
export { createTestContext, createTestProviderRegistry, TEST_OIDC_CLIENT } from './context';
export type { TestContext, TestContextOptions } from './context';
export { onboardCandidate, ONBOARD_DEFAULT_CV, STANDARD_ANSWERS, STANDARD_PREFERENCES } from './onboard';
export type { OnboardCandidateOptions, OnboardedCandidate } from './onboard';
export { seedDemo } from './seed';
export type { SeedResult } from './seed';
export { createUser, signInAs } from './sign-in';
export type { CreateUserInput, SignedIn } from './sign-in';
export { runJobsUntilIdle, runOneJob } from '../jobs';
