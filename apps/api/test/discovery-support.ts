// Shared set-up of the discovery tests: a synthetic candidate who has finished onboarding, written
// straight into the tables the discovery slice reads (approved profile, preferences, answers).
import { DEFAULT_PREFERENCES } from '@jaa/contracts';
import type { AnswerRecord, AnswerRecordOf, AnswerValueOf, Preferences, ProfileData } from '@jaa/contracts';
import { answerScopeHash } from '@jaa/core';
import type { AppContext } from '@jaa/core';
import { createTestProviderRegistry } from '@jaa/core/testing';
import type { TestContext } from '@jaa/core/testing';
import {
  applications,
  canonicalJobs,
  candidateProfiles,
  cvAssets,
  jobSourceAliases,
  profileRevisions,
  searchPreferences,
  sourceBoards,
  verifiedAnswers,
} from '@jaa/db';
import { emptyProfile, skillIdForName } from '@jaa/domain';
import { sha256Hex } from '@jaa/platform';
import { and, eq } from 'drizzle-orm';

/**
 * The test context with every bundled adapter, the sample employer included. Pauses between retries
 * are not waited out (the adapters would wait in real time otherwise).
 */
export function withAllProviders(t: TestContext): AppContext {
  return { ...t.ctx, providers: createTestProviderRegistry(t.ctx.providerEnvironment) };
}

const SKILLS = ['Fortinet', 'Cisco', 'Active Directory', 'Microsoft 365', 'TCP/IP', 'DNS', 'DHCP', 'ITIL'];

/** An IT support / network candidate (invented). Every skill is confirmed and backed by a CV line. */
export function candidateProfile(): ProfileData {
  const profile = emptyProfile();
  const field = <T>(value: T) => ({
    value,
    confidence: 0.9,
    evidence: [{ text: String(value), page: 1, line: 1, cvAssetId: null }],
    origin: 'extracted' as const,
    confirmed: true,
  });
  profile.contact.fullName = field('Asha Verma');
  profile.contact.email = field('asha.verma@example.com');
  profile.headline = field('IT Support Engineer');
  profile.roles = [
    {
      id: 'role-1',
      origin: 'extracted',
      confirmed: true,
      confidence: 0.9,
      evidence: [{ text: 'IT Support Engineer, Acme Networks', page: 1, line: 4, cvAssetId: null }],
      title: 'IT Support Engineer',
      employer: 'Northwind Traders',
      location: 'Bengaluru, India',
      start: '2020-06',
      end: 'present',
      description: 'Supported 300 users.',
      skills: [],
    },
  ];
  profile.skills = SKILLS.map((label, index) => ({
    id: `skill-${index + 1}`,
    origin: 'extracted',
    confirmed: true,
    confidence: 0.9,
    evidence: [{ text: label, page: 1, line: 10 + index, cvAssetId: null }],
    skillId: skillIdForName(label) ?? `custom:${label.toLowerCase()}`,
    label,
  }));
  return profile;
}

export function candidatePreferences(overrides: Partial<Preferences> = {}): Preferences {
  return {
    ...structuredClone(DEFAULT_PREFERENCES),
    targetTitles: ['IT Support Engineer', 'Network Engineer'],
    locations: [{ city: 'Dubai', country: 'AE' }],
    workModes: ['onsite', 'hybrid'],
    employmentTypes: ['full_time'],
    relocation: { willing: 'yes' },
    market: { country: 'AE', currency: 'AED' },
    ...overrides,
  };
}

type AnswerSeed = {
  [K in AnswerRecord['key']]: [K, AnswerRecordOf<K>['scope'], AnswerValueOf<K>];
}[AnswerRecord['key']];

/** Everything the questionnaire needs for a candidate targeting Dubai. */
const ANSWERS: AnswerSeed[] = [
  ['relocation', { country: 'AE', city: 'Dubai' }, { answer: 'yes', conditions: null }],
  [
    'compensation.expected',
    { country: 'AE' },
    {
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
  ],
  ['notice_period', {}, { days: 30 }],
  ['earliest_start', {}, { afterNoticePeriod: true }],
  ['experience.total', {}, { months: 78 }],
  ['work_authorization', { country: 'AE' }, { answer: 'no', detail: null }],
  ['sponsorship_required', { country: 'AE' }, { answer: 'yes' }],
];

export interface OnboardOptions {
  preferences?: Partial<Preferences>;
  /** Leave the questionnaire unfinished (onboarding stays incomplete). */
  skipQuestionnaire?: boolean;
}

/** Puts a user through onboarding without the upload pipeline: parsed CV, approved profile, answers. */
export async function onboardCandidate(
  ctx: AppContext,
  userId: string,
  options: OnboardOptions = {},
): Promise<void> {
  const now = ctx.clock.now();
  const stamps = { createdAt: now, updatedAt: now };
  await ctx.db.transaction(async (tx) => {
    const [cv] = await tx
      .insert(cvAssets)
      .values({
        userId,
        versionNo: 1,
        originalFilename: 'cv.pdf',
        declaredMime: 'application/pdf',
        detectedType: 'pdf',
        sizeBytes: 1_024,
        sha256: sha256Hex(`cv-of-${userId}`),
        storageKey: `test/${userId}/cv-1`,
        status: 'parsed',
        parsedAt: now,
        ...stamps,
      })
      .returning({ id: cvAssets.id });
    if (cv === undefined) throw new Error('onboardCandidate: no CV row');
    await tx.insert(profileRevisions).values({
      userId,
      revisionNo: 1,
      status: 'approved',
      data: candidateProfile(),
      basedOnCvAssetId: cv.id,
      approvedAt: now,
      ...stamps,
    });
    await tx.insert(candidateProfiles).values({
      userId,
      activeCvAssetId: cv.id,
      questionnaireCompletedAt: options.skipQuestionnaire === true ? null : now,
      ...stamps,
    });
    await tx
      .insert(searchPreferences)
      .values({ userId, data: candidatePreferences(options.preferences), ...stamps });
    for (const [key, scope, value] of ANSWERS) {
      await tx.insert(verifiedAnswers).values({
        userId,
        key,
        scope,
        scopeHash: answerScopeHash(key, scope),
        state: 'answered',
        value,
        source: 'user',
        reusePermission: 'always',
        approvedAt: now,
        ...stamps,
      });
    }
  });
}

export async function savePreferences(ctx: AppContext, userId: string, data: Preferences): Promise<void> {
  await ctx.db
    .update(searchPreferences)
    .set({ data, updatedAt: ctx.clock.now() })
    .where(eq(searchPreferences.userId, userId));
}

/** The canonical job behind one source posting, with all its aliases. */
export async function jobOfPosting(
  ctx: AppContext,
  posting: { provider: string; tenant: string; id: string },
): Promise<{
  job: typeof canonicalJobs.$inferSelect;
  aliases: (typeof jobSourceAliases.$inferSelect)[];
} | null> {
  const [alias] = await ctx.db
    .select()
    .from(jobSourceAliases)
    .where(
      and(
        eq(jobSourceAliases.provider, posting.provider as typeof jobSourceAliases.$inferSelect.provider),
        eq(jobSourceAliases.tenant, posting.tenant),
        eq(jobSourceAliases.sourceJobId, posting.id),
      ),
    )
    .limit(1);
  if (alias === undefined) return null;
  const [job] = await ctx.db.select().from(canonicalJobs).where(eq(canonicalJobs.id, alias.canonicalJobId));
  if (job === undefined) return null;
  const aliases = await ctx.db
    .select()
    .from(jobSourceAliases)
    .where(eq(jobSourceAliases.canonicalJobId, job.id));
  return { job, aliases };
}

export async function boardRow(ctx: AppContext, boardId: string): Promise<typeof sourceBoards.$inferSelect> {
  const [row] = await ctx.db.select().from(sourceBoards).where(eq(sourceBoards.id, boardId));
  if (row === undefined) throw new Error('board not found');
  return row;
}

/** An application row in a given status, without the application slice (counters only read the status). */
export async function insertApplication(
  ctx: AppContext,
  userId: string,
  jobId: string,
  status: typeof applications.$inferSelect.status,
): Promise<string> {
  const now = ctx.clock.now();
  const [row] = await ctx.db
    .insert(applications)
    .values({ userId, canonicalJobId: jobId, status, createdAt: now, updatedAt: now })
    .returning({ id: applications.id });
  if (row === undefined) throw new Error('insertApplication: no row');
  return row.id;
}
