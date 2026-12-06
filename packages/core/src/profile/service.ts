// The candidate profile: one editable draft, one immutable approved revision, and CV proposals that
// are only ever merged in by the candidate's own choice. Every statement is scoped by the user id.
import { ProfileDataSchema } from '@jaa/contracts';
import type {
  ProfileApplyProposalBody,
  ProfileApproveBody,
  ProfileData,
  ProfileKit,
  ProfileRevision,
  ProfileSaveDraftBody,
  ProfileState,
  SuggestedTitles,
} from '@jaa/contracts';
import { cvAssets, cvExtractions, isUniqueViolation, profileRevisions } from '@jaa/db';
import type { Db } from '@jaa/db';
import {
  buildProfileKit,
  confirmProfile,
  emptyProfile,
  isAnswerExpired,
  isProfileEmpty,
  markUserEdits,
  mergeProposal,
  suggestTitles,
  withRecomputedExperience,
} from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';

import { loadActiveAnswers, saveVerifiedAnswer } from '../answers';
import { writeAudit } from '../audit';
import type { AppContext } from '../context';
import { getActiveResume } from '../cv/resumes';

type RevisionRow = typeof profileRevisions.$inferSelect;

export const PROFILE_AUDIT_TYPES = {
  approved: 'profile.approved',
  proposalApplied: 'profile.proposal_applied',
  proposalDismissed: 'profile.proposal_dismissed',
} as const;

const MAX_PENDING_PROPOSALS = 100;

export interface ProfileRequestMeta {
  requestId?: string | null;
}

function toRevision(row: RevisionRow): ProfileRevision {
  return {
    id: row.id,
    revisionNo: row.revisionNo,
    status: row.status,
    data: row.data,
    version: row.version,
    basedOnCvAssetId: row.basedOnCvAssetId,
    approvedAt: row.approvedAt === null ? null : row.approvedAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function loadRevisions(
  db: Db,
  userId: string,
): Promise<{ draft: RevisionRow | null; approved: RevisionRow | null }> {
  const rows = await db
    .select()
    .from(profileRevisions)
    .where(and(eq(profileRevisions.userId, userId), inArray(profileRevisions.status, ['draft', 'approved'])));
  return {
    draft: rows.find((row) => row.status === 'draft') ?? null,
    approved: rows.find((row) => row.status === 'approved') ?? null,
  };
}

/** The approved revision of a user, or null. `db` may be a transaction handle. */
export async function loadApprovedProfile(
  db: Db,
  userId: string,
): Promise<{ revisionId: string; revisionNo: number; data: ProfileData; approvedAt: Date | null } | null> {
  const { approved } = await loadRevisions(db, userId);
  if (approved === null) return null;
  return {
    revisionId: approved.id,
    revisionNo: approved.revisionNo,
    data: approved.data,
    approvedAt: approved.approvedAt,
  };
}

function versionConflict(currentVersion: number | null): AppError {
  return new AppError(
    'version_conflict',
    'Your profile was changed somewhere else. Reload it and make your change again.',
    { details: { currentVersion } },
  );
}

/** What is about to be stored must satisfy the contract: a stored profile is sent back as it is. */
function checked(data: ProfileData): ProfileData {
  const result = ProfileDataSchema.safeParse(data);
  if (!result.success) {
    throw new AppError('validation_failed', 'This profile cannot be saved as it is.', {
      details: {
        part: 'body',
        issues: result.error.issues.slice(0, 20).map((issue) => ({
          path: ['data', ...issue.path].join('.'),
          code: issue.code,
          message: issue.message,
        })),
      },
    });
  }
  return result.data;
}

/** A profile typed in by hand has no snapshot date yet: its experience suggestion is computed as of today. */
function withExperienceSuggestion(data: ProfileData, now: Date): ProfileData {
  if (data.experience.snapshotDate !== null) return data;
  if (!data.roles.some((role) => role.start !== null)) return data;
  return withRecomputedExperience(data, now.toISOString().slice(0, 10));
}

async function nextRevisionNo(db: Db, userId: string): Promise<number> {
  const [last] = await db
    .select({ revisionNo: sql<number>`coalesce(max(${profileRevisions.revisionNo}), 0)::int` })
    .from(profileRevisions)
    .where(eq(profileRevisions.userId, userId));
  return (last?.revisionNo ?? 0) + 1;
}

/** Two writers created or changed the draft at once: the loser is told to reload. */
function isRevisionRace(error: unknown): boolean {
  return (
    isUniqueViolation(error, 'profile_revisions_one_draft_uq') ||
    isUniqueViolation(error, 'profile_revisions_one_approved_uq') ||
    isUniqueViolation(error, 'profile_revisions_user_id_revision_no_uq')
  );
}

async function inRevisionTransaction<T>(ctx: AppContext, work: (tx: Db) => Promise<T>): Promise<T> {
  try {
    return await ctx.db.transaction(work);
  } catch (error) {
    if (isRevisionRace(error)) throw versionConflict(null);
    throw error;
  }
}

/** `profileGet`: the draft, the approved revision, the active CV and the proposals awaiting a decision. */
export async function getProfileState(ctx: AppContext, userId: string): Promise<ProfileState> {
  const { draft, approved } = await loadRevisions(ctx.db, userId);
  const active = await getActiveResume(ctx.db, userId);
  const pending = await ctx.db
    .select({
      extractionId: cvExtractions.id,
      resumeId: cvExtractions.cvAssetId,
      createdAt: cvExtractions.createdAt,
    })
    .from(cvExtractions)
    .innerJoin(cvAssets, eq(cvAssets.id, cvExtractions.cvAssetId))
    .where(
      and(
        eq(cvExtractions.userId, userId),
        eq(cvAssets.userId, userId),
        eq(cvExtractions.proposalStatus, 'pending'),
        eq(cvAssets.status, 'parsed'),
        isNull(cvAssets.deletedAt),
      ),
    )
    .orderBy(asc(cvExtractions.createdAt), asc(cvExtractions.id))
    .limit(MAX_PENDING_PROPOSALS);
  return {
    draft: draft === null ? null : toRevision(draft),
    approved: approved === null ? null : toRevision(approved),
    activeCvId: active?.id ?? null,
    pendingProposals: pending.map((row) => ({
      extractionId: row.extractionId,
      resumeId: row.resumeId,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

/**
 * `profileSaveDraft`. `expectedVersion` is the draft's version, or null when there is no draft yet
 * (the new draft then starts from the approved revision). Provenance is decided here: what the
 * candidate changed becomes `origin: 'user'`, and evidence a client sends for it is dropped. The
 * approved revision is never modified.
 */
export async function saveProfileDraft(
  ctx: AppContext,
  userId: string,
  body: ProfileSaveDraftBody,
): Promise<ProfileRevision> {
  const now = ctx.clock.now();
  const submitted = checked(body.data);
  return inRevisionTransaction(ctx, async (tx) => {
    const { draft, approved } = await loadRevisions(tx, userId);
    if (draft !== null) {
      if (body.expectedVersion !== draft.version) throw versionConflict(draft.version);
      const data = checked(withExperienceSuggestion(markUserEdits(draft.data, submitted), now));
      const [row] = await tx
        .update(profileRevisions)
        .set({ data, version: draft.version + 1, updatedAt: now })
        .where(
          and(
            eq(profileRevisions.id, draft.id),
            eq(profileRevisions.userId, userId),
            eq(profileRevisions.status, 'draft'),
            eq(profileRevisions.version, draft.version),
          ),
        )
        .returning();
      if (row === undefined) throw versionConflict(null);
      return toRevision(row);
    }

    if (body.expectedVersion !== null) throw versionConflict(null);
    const data = checked(withExperienceSuggestion(markUserEdits(approved?.data ?? null, submitted), now));
    const [row] = await tx
      .insert(profileRevisions)
      .values({
        userId,
        revisionNo: await nextRevisionNo(tx, userId),
        status: 'draft',
        data,
        basedOnCvAssetId: approved?.basedOnCvAssetId ?? null,
        version: 1,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    if (row === undefined) throw new AppError('internal_error');
    return toRevision(row);
  });
}

/**
 * `profileApplyProposal`: merges a pending CV proposal into the draft by the candidate's choices
 * (creating the draft from the approved revision, or from nothing, when there is none). What the
 * candidate typed or confirmed stays unless they chose the proposal for that field; nothing is
 * deleted. The proposal is then marked applied.
 */
export async function applyProfileProposal(
  ctx: AppContext,
  userId: string,
  extractionId: string,
  body: ProfileApplyProposalBody,
  meta: ProfileRequestMeta = {},
): Promise<ProfileRevision> {
  const now = ctx.clock.now();
  return inRevisionTransaction(ctx, async (tx) => {
    const [proposal] = await tx
      .select({
        id: cvExtractions.id,
        cvAssetId: cvExtractions.cvAssetId,
        data: cvExtractions.data,
        proposalStatus: cvExtractions.proposalStatus,
      })
      .from(cvExtractions)
      .innerJoin(cvAssets, eq(cvAssets.id, cvExtractions.cvAssetId))
      .where(
        and(
          eq(cvExtractions.id, extractionId),
          eq(cvExtractions.userId, userId),
          eq(cvAssets.userId, userId),
          eq(cvAssets.status, 'parsed'),
          isNull(cvAssets.deletedAt),
        ),
      )
      .limit(1);
    if (proposal === undefined) throw new AppError('not_found', 'This proposal does not exist.');
    if (proposal.proposalStatus !== 'pending') {
      throw new AppError('conflict', 'This proposal has already been dealt with.', {
        details: { proposalStatus: proposal.proposalStatus },
      });
    }

    const { draft, approved } = await loadRevisions(tx, userId);
    const current = draft?.data ?? approved?.data ?? emptyProfile();
    const data = checked(
      mergeProposal(current, proposal.data, { takeFields: body.takeFields, addNewItems: body.addNewItems }),
    );

    let row: RevisionRow | undefined;
    if (draft !== null) {
      [row] = await tx
        .update(profileRevisions)
        .set({ data, version: draft.version + 1, basedOnCvAssetId: proposal.cvAssetId, updatedAt: now })
        .where(
          and(
            eq(profileRevisions.id, draft.id),
            eq(profileRevisions.userId, userId),
            eq(profileRevisions.status, 'draft'),
            eq(profileRevisions.version, draft.version),
          ),
        )
        .returning();
      if (row === undefined) throw versionConflict(null);
    } else {
      [row] = await tx
        .insert(profileRevisions)
        .values({
          userId,
          revisionNo: await nextRevisionNo(tx, userId),
          status: 'draft',
          data,
          basedOnCvAssetId: proposal.cvAssetId,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      if (row === undefined) throw new AppError('internal_error');
    }

    const resolved = await tx
      .update(cvExtractions)
      .set({ proposalStatus: 'applied', resolvedAt: now, updatedAt: now })
      .where(
        and(
          eq(cvExtractions.id, proposal.id),
          eq(cvExtractions.userId, userId),
          eq(cvExtractions.proposalStatus, 'pending'),
        ),
      )
      .returning({ id: cvExtractions.id });
    if (resolved.length === 0) throw new AppError('conflict', 'This proposal has already been dealt with.');

    await writeAudit(tx, {
      userId,
      type: PROFILE_AUDIT_TYPES.proposalApplied,
      meta: {
        extractionId: proposal.id,
        cvAssetId: proposal.cvAssetId,
        revisionId: row.id,
        takenFields: body.takeFields.length,
        addNewItems: body.addNewItems,
      },
      requestId: meta.requestId ?? null,
      at: now,
    });
    return toRevision(row);
  });
}

/** `profileDismissProposal`: the proposal is set aside; the profile does not change. Repeating it is fine. */
export async function dismissProfileProposal(
  ctx: AppContext,
  userId: string,
  extractionId: string,
  meta: ProfileRequestMeta = {},
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    const [proposal] = await tx
      .select({
        id: cvExtractions.id,
        cvAssetId: cvExtractions.cvAssetId,
        proposalStatus: cvExtractions.proposalStatus,
      })
      .from(cvExtractions)
      .innerJoin(cvAssets, eq(cvAssets.id, cvExtractions.cvAssetId))
      .where(
        and(
          eq(cvExtractions.id, extractionId),
          eq(cvExtractions.userId, userId),
          eq(cvAssets.userId, userId),
          isNull(cvAssets.deletedAt),
        ),
      )
      .limit(1);
    if (proposal === undefined) throw new AppError('not_found', 'This proposal does not exist.');
    if (proposal.proposalStatus === 'dismissed') return;
    if (proposal.proposalStatus === 'applied') {
      throw new AppError('conflict', 'This proposal has already been applied to your profile.', {
        details: { proposalStatus: proposal.proposalStatus },
      });
    }
    await tx
      .update(cvExtractions)
      .set({ proposalStatus: 'dismissed', resolvedAt: now, updatedAt: now })
      .where(
        and(
          eq(cvExtractions.id, proposal.id),
          eq(cvExtractions.userId, userId),
          eq(cvExtractions.proposalStatus, 'pending'),
        ),
      );
    await writeAudit(tx, {
      userId,
      type: PROFILE_AUDIT_TYPES.proposalDismissed,
      meta: { extractionId: proposal.id, cvAssetId: proposal.cvAssetId },
      requestId: meta.requestId ?? null,
      at: now,
    });
  });
}

/**
 * `profileApprove`: the draft becomes the approved revision and is immutable from then on; the
 * previous approved revision is kept as `superseded`. Approving confirms every fact the revision
 * holds. A non-null `confirmedTotalMonths` is saved as the `experience.total` answer in the same
 * transaction: that answer, not the profile, is the confirmed figure everything else reads.
 */
export async function approveProfile(
  ctx: AppContext,
  userId: string,
  body: ProfileApproveBody,
  meta: ProfileRequestMeta = {},
): Promise<ProfileRevision> {
  const now = ctx.clock.now();
  try {
    return await inRevisionTransaction(ctx, async (tx) => {
      const { draft, approved } = await loadRevisions(tx, userId);
      if (draft === null) {
        throw new AppError('conflict', 'There is nothing to approve. Save your profile first.', {
          details: { reason: 'no_draft' },
        });
      }
      if (draft.version !== body.expectedVersion) throw versionConflict(draft.version);
      if (isProfileEmpty(draft.data)) {
        throw new AppError(
          'validation_failed',
          'Your profile is empty. Add your details before approving it.',
          {
            details: {
              part: 'body',
              issues: [{ path: 'data', code: 'profile_empty', message: 'The profile is empty.' }],
            },
          },
        );
      }

      // The old approved revision steps aside first: only one may be approved at any moment.
      if (approved !== null) {
        await tx
          .update(profileRevisions)
          .set({ status: 'superseded', updatedAt: now })
          .where(
            and(
              eq(profileRevisions.id, approved.id),
              eq(profileRevisions.userId, userId),
              eq(profileRevisions.status, 'approved'),
            ),
          );
      }
      const [row] = await tx
        .update(profileRevisions)
        .set({
          status: 'approved',
          data: checked(confirmProfile(draft.data)),
          approvedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(profileRevisions.id, draft.id),
            eq(profileRevisions.userId, userId),
            eq(profileRevisions.status, 'draft'),
            eq(profileRevisions.version, draft.version),
          ),
        )
        .returning();
      if (row === undefined) throw versionConflict(null);

      let answerSaved = false;
      if (body.confirmedTotalMonths !== null) {
        const months = body.confirmedTotalMonths;
        const current = (await loadActiveAnswers(tx, userId)).find(
          (record) => record.key === 'experience.total',
        );
        const unchanged =
          current !== undefined &&
          current.state === 'answered' &&
          current.value?.months === months &&
          !isAnswerExpired(current, now);
        if (!unchanged) {
          await saveVerifiedAnswer(
            ctx,
            tx,
            userId,
            {
              key: 'experience.total',
              scope: {},
              state: 'answered',
              value: { months },
              // A reuse rule the candidate set earlier stays theirs.
              reusePermission: current?.reusePermission ?? 'always',
              expiresAt: null,
            },
            { requestId: meta.requestId ?? null },
          );
          answerSaved = true;
        }
      }

      await writeAudit(tx, {
        userId,
        type: PROFILE_AUDIT_TYPES.approved,
        meta: {
          revisionId: row.id,
          revisionNo: row.revisionNo,
          supersededRevisionId: approved?.id ?? null,
          experienceAnswerSaved: answerSaved,
        },
        requestId: meta.requestId ?? null,
        at: now,
      });
      return toRevision(row);
    });
  } catch (error) {
    if (isUniqueViolation(error, 'verified_answers_current_uq')) {
      throw new AppError('conflict', 'Your answers were changed at the same time. Try again.');
    }
    throw error;
  }
}

/**
 * `profileKit`: approved data only, flattened for per-field copying, with the answers the candidate
 * gave and allows to be reused, and the active CV. Nothing from a draft or a proposal is in it.
 */
export async function getProfileKit(ctx: AppContext, userId: string): Promise<ProfileKit> {
  const { approved } = await loadRevisions(ctx.db, userId);
  if (approved === null) {
    throw new AppError(
      'onboarding_incomplete',
      'Approve your profile first: the kit only shows approved details.',
      {
        details: { missing: ['approved_profile'] },
      },
    );
  }
  const answers = await loadActiveAnswers(ctx.db, userId);
  const active = await getActiveResume(ctx.db, userId);
  return buildProfileKit(approved.data, answers, {
    cv: active === null ? null : { resumeId: active.id, filename: active.filename },
    now: ctx.clock.now(),
  });
}

/** `profileSuggestedTitles`: titles to search for, from the approved profile (the draft until there is one). */
export async function getSuggestedTitles(ctx: AppContext, userId: string): Promise<SuggestedTitles> {
  const { draft, approved } = await loadRevisions(ctx.db, userId);
  const profile = approved?.data ?? draft?.data ?? null;
  return { titles: profile === null ? [] : suggestTitles(profile) };
}
