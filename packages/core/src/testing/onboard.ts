// A candidate who has finished onboarding the way a person would: the CV goes through the real
// upload, scan and parser, the proposal is applied and approved, and preferences and answers are
// saved through the same services the API routes call. Test harness only (70-tooling section 4).
import { DEFAULT_PREFERENCES } from '@jaa/contracts';
import { PROFILE_SCALAR_PATHS } from '@jaa/contracts/enums';
import type { AnswerInput, Preferences, QuestionnaireStatus } from '@jaa/contracts';
import { users } from '@jaa/db';
import { CV_FIXTURES, readCvFixture } from '@jaa/fixtures/cv';
import type { CvFixtureName } from '@jaa/fixtures/cv';
import { and, eq } from 'drizzle-orm';

import { putAnswer } from '../answers';
import { DEV_AUTH_ISSUER } from '../auth';
import type { AppContext } from '../context';
import { getResume, selectResume, uploadResume } from '../cv';
import { runJobsUntilIdle } from '../jobs';
import { getPreferences, putPreferences } from '../preferences';
import { applyProfileProposal, approveProfile, getProfileState } from '../profile';
import { completeQuestionnaire, getQuestionnaire } from '../questionnaire';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The CV `onboardCandidate` uploads unless told otherwise: Asha Verma, two pages, one column. */
export const ONBOARD_DEFAULT_CV: CvFixtureName = 'asha-verma-single-column.pdf';

/** What the standard candidate is looking for: IT support / network roles in Dubai and Abu Dhabi. */
export const STANDARD_PREFERENCES: Readonly<Preferences> = {
  ...DEFAULT_PREFERENCES,
  targetTitles: ['IT Support Engineer', 'Network Engineer'],
  locations: [
    { city: 'Dubai', country: 'AE' },
    { city: 'Abu Dhabi', country: 'AE' },
  ],
  workModes: ['onsite', 'hybrid'],
  employmentTypes: ['full_time'],
  relocation: { willing: 'yes' },
  market: { country: 'AE', currency: 'AED' },
};

const ALWAYS = { reusePermission: 'always', expiresAt: null } as const;

/**
 * The standard answers (60-fixtures section 1): relocation to both target cities, AED 10,000 per
 * month gross base for the Emirates, 30 days of notice, no local work authorisation, sponsorship
 * needed, 30 months of Fortinet, and the current salary deliberately withheld. The total experience
 * is not here: it is confirmed with the profile approval.
 */
export const STANDARD_ANSWERS: readonly AnswerInput[] = [
  {
    key: 'relocation',
    scope: { country: 'AE', city: 'Dubai' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    ...ALWAYS,
  },
  {
    key: 'relocation',
    scope: { country: 'AE', city: 'Abu Dhabi' },
    state: 'answered',
    value: { answer: 'yes', conditions: null },
    ...ALWAYS,
  },
  {
    key: 'compensation.expected',
    scope: { country: 'AE' },
    state: 'answered',
    value: {
      money: {
        type: 'amount',
        amount: 10_000,
        currency: 'AED',
        period: 'month',
        basis: 'gross',
        component: 'base',
      },
      allowPeriodConversion: false,
    },
    ...ALWAYS,
  },
  { key: 'compensation.current', scope: {}, state: 'prefer_not_to_say', value: null, ...ALWAYS },
  { key: 'notice_period', scope: {}, state: 'answered', value: { days: 30 }, ...ALWAYS },
  { key: 'earliest_start', scope: {}, state: 'answered', value: { afterNoticePeriod: true }, ...ALWAYS },
  {
    key: 'work_authorization',
    scope: { country: 'AE' },
    state: 'answered',
    value: { answer: 'no', detail: null },
    ...ALWAYS,
  },
  {
    key: 'sponsorship_required',
    scope: { country: 'AE' },
    state: 'answered',
    value: { answer: 'yes' },
    ...ALWAYS,
  },
  {
    key: 'experience.skill',
    scope: { skillId: 'fortinet' },
    state: 'answered',
    value: { months: 30 },
    ...ALWAYS,
  },
];

export interface OnboardCandidateOptions {
  /** Which fixture CV to upload. Default: `ONBOARD_DEFAULT_CV`. It must be one that parses. */
  cv?: CvFixtureName;
  /** Merged over `STANDARD_PREFERENCES`. */
  preferences?: Partial<Preferences>;
  /** Replaces `STANDARD_ANSWERS`. */
  answers?: readonly AnswerInput[];
  /** Stop before the questionnaire is marked complete (onboarding stays unfinished). */
  skipQuestionnaire?: boolean;
}

export interface OnboardedCandidate {
  userId: string;
  /** The uploaded CV: parsed, selected as the active one, its bytes really in storage. */
  cvAssetId: string;
  /** The approved profile revision built from the CV's proposal. */
  profileRevisionId: string;
  /** The total experience the candidate confirmed with the approval, in months. */
  confirmedTotalMonths: number | null;
  /**
   * The questionnaire as computed after everything was saved. With `skipQuestionnaire` it can say
   * `complete` (every item is answered) while the account's onboarding is still unfinished, because
   * the completion itself was not recorded.
   */
  questionnaire: QuestionnaireStatus;
}

/** A user id is taken as it is; anything else is the subject of a dev sign-in account. */
async function resolveUserId(ctx: AppContext, subjectOrUserId: string): Promise<string> {
  if (UUID.test(subjectOrUserId)) return subjectOrUserId;
  const [row] = await ctx.db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.issuer, DEV_AUTH_ISSUER), eq(users.subject, subjectOrUserId)))
    .limit(1);
  if (row === undefined)
    throw new Error(`onboardCandidate: no dev account with subject "${subjectOrUserId}"`);
  return row.id;
}

/**
 * Takes one account through the whole onboarding: uploads the fixture CV, runs the `cv.process`
 * job (real scan and parser), applies the whole proposal, approves the profile with the suggested
 * total experience, selects the CV, saves the standard preferences and answers and completes the
 * questionnaire. `subjectOrUserId` is a user id or a dev sign-in subject (`demo-candidate-1`).
 * Meant for an account that has not been onboarded yet.
 */
export async function onboardCandidate(
  ctx: AppContext,
  subjectOrUserId: string,
  options: OnboardCandidateOptions = {},
): Promise<OnboardedCandidate> {
  const userId = await resolveUserId(ctx, subjectOrUserId);
  const fixture = CV_FIXTURES[options.cv ?? ONBOARD_DEFAULT_CV];

  const uploaded = await uploadResume(ctx, userId, {
    filename: fixture.name,
    declaredMime: fixture.mediaType,
    bytes: readCvFixture(fixture.name),
  });
  await runJobsUntilIdle(ctx, { kinds: ['cv.process'] });
  const resume = await getResume(ctx, userId, uploaded.id);
  if (resume.status !== 'parsed') {
    throw new Error(
      `onboardCandidate: ${fixture.name} ended as ${resume.status} (${resume.statusReason ?? 'no reason'})`,
    );
  }

  const state = await getProfileState(ctx, userId);
  const proposal = state.pendingProposals.find((item) => item.resumeId === resume.id);
  if (proposal === undefined) throw new Error('onboardCandidate: the parsed CV produced no proposal');
  const draft = await applyProfileProposal(ctx, userId, proposal.extractionId, {
    takeFields: [...PROFILE_SCALAR_PATHS],
    addNewItems: true,
  });
  const confirmedTotalMonths = draft.data.experience.suggestedTotalMonths;
  const approved = await approveProfile(ctx, userId, {
    expectedVersion: draft.version,
    confirmedTotalMonths,
  });
  await selectResume(ctx, userId, resume.id);

  const current = await getPreferences(ctx, userId);
  await putPreferences(ctx, userId, {
    data: { ...structuredClone(STANDARD_PREFERENCES), ...options.preferences },
    expectedVersion: current.version === 0 ? null : current.version,
  });
  for (const answer of options.answers ?? STANDARD_ANSWERS) await putAnswer(ctx, userId, answer);

  const questionnaire =
    options.skipQuestionnaire === true
      ? await getQuestionnaire(ctx, userId)
      : await completeQuestionnaire(ctx, userId);
  return {
    userId,
    cvAssetId: resume.id,
    profileRevisionId: approved.id,
    confirmedTotalMonths,
    questionnaire,
  };
}
