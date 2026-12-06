// Search preferences: one document per user with an optimistic version. A user who has saved nothing
// has the contract defaults at version 0; nothing is pre-answered for them.
import { DEFAULT_PREFERENCES, PreferencesSchema } from '@jaa/contracts';
import type { Preferences, PreferencesDocument, PreferencesPutBody } from '@jaa/contracts';
import { isUniqueViolation, searchPreferences, sourceBoards } from '@jaa/db';
import type { Db } from '@jaa/db';
import { isCountryCode, isKnownCurrency } from '@jaa/domain';
import { AppError } from '@jaa/platform';
import { and, eq, inArray } from 'drizzle-orm';

import { writeAudit } from '../audit';
import type { AppContext } from '../context';

export const PREFERENCES_AUDIT_TYPES = { saved: 'preferences.saved' } as const;

interface FieldIssue {
  path: string;
  code: string;
  message: string;
}

function defaultPreferences(): Preferences {
  // A deep copy: the shared default must never be mutated through a returned document.
  return PreferencesSchema.parse(structuredClone(DEFAULT_PREFERENCES));
}

/** The stored document, or the defaults at version 0. `db` may be a transaction handle. */
export async function loadPreferencesDocument(db: Db, userId: string): Promise<PreferencesDocument> {
  const [row] = await db
    .select({ data: searchPreferences.data, version: searchPreferences.version })
    .from(searchPreferences)
    .where(eq(searchPreferences.userId, userId))
    .limit(1);
  if (row === undefined) return { data: defaultPreferences(), version: 0 };
  return { data: row.data, version: row.version };
}

/** The user's preferences (defaults when nothing was saved). For the other slices. */
export async function loadPreferences(db: Db, userId: string): Promise<Preferences> {
  return (await loadPreferencesDocument(db, userId)).data;
}

/** `preferencesGet` */
export async function getPreferences(ctx: AppContext, userId: string): Promise<PreferencesDocument> {
  return loadPreferencesDocument(ctx.db, userId);
}

/** Trimmed, without blanks, first spelling of each entry kept (compared without case). */
function tidyList(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const text = value.trim().replace(/\s+/g, ' ');
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

function tidyLocations(locations: Preferences['locations']): Preferences['locations'] {
  const seen = new Set<string>();
  const out: Preferences['locations'] = [];
  for (const location of locations) {
    const trimmed = location.city?.trim().replace(/\s+/g, ' ') ?? '';
    const city = trimmed === '' ? null : trimmed;
    const key = `${location.country}|${city?.toLowerCase() ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ city, country: location.country });
  }
  return out;
}

/** The document as it is stored: lists tidied, duplicates dropped. Shapes were checked by the contract. */
function normalizePreferences(data: Preferences): Preferences {
  return {
    ...data,
    targetTitles: tidyList(data.targetTitles),
    locations: tidyLocations(data.locations),
    workModes: [...new Set(data.workModes)],
    employmentTypes: [...new Set(data.employmentTypes)],
    hardRules: {
      ...data.hardRules,
      excludeCompanies: tidyList(data.hardRules.excludeCompanies),
      excludeKeywords: tidyList(data.hardRules.excludeKeywords),
    },
    sources: {
      boardIds: data.sources.boardIds === 'all' ? 'all' : [...new Set(data.sources.boardIds)],
    },
  };
}

/** Rules the contract schema cannot express: real country and currency codes. */
function semanticIssues(data: Preferences): FieldIssue[] {
  const issues: FieldIssue[] = [];
  data.locations.forEach((location, index) => {
    if (!isCountryCode(location.country)) {
      issues.push({
        path: `data.locations.${String(index)}.country`,
        code: 'unknown_country',
        message: 'This is not a known country code.',
      });
    }
  });
  if (data.market.country !== null && !isCountryCode(data.market.country)) {
    issues.push({
      path: 'data.market.country',
      code: 'unknown_country',
      message: 'This is not a known country code.',
    });
  }
  if (data.market.currency !== null && !isKnownCurrency(data.market.currency)) {
    issues.push({
      path: 'data.market.currency',
      code: 'unknown_currency',
      message: 'This is not a known currency code.',
    });
  }
  return issues;
}

async function unknownBoardIssues(db: Db, data: Preferences): Promise<FieldIssue[]> {
  const ids = data.sources.boardIds;
  if (ids === 'all' || ids.length === 0) return [];
  const known = await db
    .select({ id: sourceBoards.id })
    .from(sourceBoards)
    .where(and(inArray(sourceBoards.id, ids)));
  const knownIds = new Set(known.map((row) => row.id));
  return ids
    .map((id, index) => ({ id, index }))
    .filter(({ id }) => !knownIds.has(id))
    .map(({ index }) => ({
      path: `data.sources.boardIds.${String(index)}`,
      code: 'unknown_board',
      message: 'This source is not available.',
    }));
}

function versionConflict(currentVersion: number): AppError {
  return new AppError('version_conflict', 'Your preferences were changed elsewhere. Reload and try again.', {
    details: { currentVersion },
  });
}

/**
 * `preferencesPut`: replaces the whole document. `expectedVersion` is the version last read; `null`
 * (or 0) means "nothing saved yet". A mismatch is `version_conflict` and nothing is written.
 */
export async function putPreferences(
  ctx: AppContext,
  userId: string,
  body: PreferencesPutBody,
  meta: { requestId?: string | null } = {},
): Promise<PreferencesDocument> {
  // Re-parsed here so the service is safe to call from anywhere, not only behind the route.
  const parsed = PreferencesSchema.safeParse(body.data);
  if (!parsed.success) {
    throw new AppError('validation_failed', 'These preferences are not valid.', {
      details: {
        issues: parsed.error.issues.slice(0, 20).map((issue) => ({
          path: ['data', ...issue.path].join('.'),
          code: issue.code,
          message: issue.message,
        })),
      },
    });
  }
  const data = normalizePreferences(parsed.data);
  const issues = [...semanticIssues(data), ...(await unknownBoardIssues(ctx.db, data))];
  if (issues.length > 0) {
    throw new AppError('validation_failed', 'These preferences are not valid.', { details: { issues } });
  }

  const expected = body.expectedVersion ?? 0;
  const now = ctx.clock.now();
  try {
    return await ctx.db.transaction(async (tx) => {
      let version: number;
      if (expected === 0) {
        const inserted = await tx
          .insert(searchPreferences)
          .values({ userId, data, version: 1, createdAt: now, updatedAt: now })
          .onConflictDoNothing({ target: searchPreferences.userId })
          .returning({ version: searchPreferences.version });
        if (inserted[0] === undefined) {
          throw versionConflict((await loadPreferencesDocument(tx, userId)).version);
        }
        version = inserted[0].version;
      } else {
        const updated = await tx
          .update(searchPreferences)
          .set({ data, version: expected + 1, updatedAt: now })
          .where(and(eq(searchPreferences.userId, userId), eq(searchPreferences.version, expected)))
          .returning({ version: searchPreferences.version });
        if (updated[0] === undefined) {
          throw versionConflict((await loadPreferencesDocument(tx, userId)).version);
        }
        version = updated[0].version;
      }
      await writeAudit(tx, {
        userId,
        type: PREFERENCES_AUDIT_TYPES.saved,
        meta: { version },
        requestId: meta.requestId ?? null,
        at: now,
      });
      return { data, version };
    });
  } catch (error) {
    // Two first saves at once: the loser must reload, exactly like any other stale write.
    if (isUniqueViolation(error)) throw versionConflict(0);
    throw error;
  }
}
