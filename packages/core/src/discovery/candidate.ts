import type { AnswerRecord, Preferences, ProfileData } from '@jaa/contracts';
import type { Db } from '@jaa/db';

import { loadActiveAnswers } from '../answers';
import { loadPreferences } from '../preferences';
import { loadApprovedProfile } from '../profile';

/** What matching reads about a candidate. Only approved and saved data: never a draft, never a proposal. */
export interface CandidateInputs {
  /** The approved profile revision; null before the first approval. */
  profile: ProfileData | null;
  /** The current (not superseded) answers; expiry is judged by the rules that read them. */
  answers: AnswerRecord[];
  /** The saved preferences, or the contract defaults when nothing was saved. */
  preferences: Preferences;
}

export async function loadApprovedProfileData(db: Db, userId: string): Promise<ProfileData | null> {
  return (await loadApprovedProfile(db, userId))?.data ?? null;
}

export async function loadCandidateInputs(db: Db, userId: string): Promise<CandidateInputs> {
  return {
    profile: await loadApprovedProfileData(db, userId),
    answers: await loadActiveAnswers(db, userId),
    preferences: await loadPreferences(db, userId),
  };
}
