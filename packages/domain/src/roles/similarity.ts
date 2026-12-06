import type { RoleFamily } from './families';
import { ROLE_FAMILIES } from './families';
import { normalizeTitle } from './normalize-title';

interface FamilyAlias {
  family: RoleFamily;
  normalized: string;
  tokenCount: number;
}

const FAMILY_BY_ID: ReadonlyMap<string, RoleFamily> = new Map(
  ROLE_FAMILIES.map((family) => [family.id, family]),
);

function buildAliases(): { exact: Map<string, RoleFamily>; phrases: FamilyAlias[] } {
  const exact = new Map<string, RoleFamily>();
  const phrases: FamilyAlias[] = [];
  for (const family of ROLE_FAMILIES) {
    for (const alias of [family.title, ...family.aliases]) {
      const normalized = normalizeTitle(alias);
      if (normalized === '' || exact.has(normalized)) continue;
      exact.set(normalized, family);
      const tokenCount = normalized.split(' ').length;
      // One-word aliases ("developer") are too vague to recognise inside a longer title.
      if (tokenCount >= 2) phrases.push({ family, normalized, tokenCount });
    }
  }
  phrases.sort((a, b) => b.tokenCount - a.tokenCount);
  return { exact, phrases };
}

const ALIASES = buildAliases();

export function getRoleFamily(id: string): RoleFamily | undefined {
  return FAMILY_BY_ID.get(id);
}

/**
 * The role family of a title, or null. An exact (normalised) alias wins; otherwise the longest
 * alias contained in the title as a run of whole words ("Network Engineer - Dubai").
 */
export function roleFamilyOf(title: string): RoleFamily | null {
  const normalized = normalizeTitle(title);
  if (normalized === '') return null;
  const exact = ALIASES.exact.get(normalized);
  if (exact !== undefined) return exact;
  const padded = ` ${normalized} `;
  return ALIASES.phrases.find((alias) => padded.includes(` ${alias.normalized} `))?.family ?? null;
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** Similarity floor for two different titles of one role family. */
export const SAME_FAMILY_SIMILARITY = 0.8;

/**
 * 0..1. 1.0 when the normalised titles are equal; 0.8 to 0.95 when both belong to the same role
 * family (higher with more shared words); otherwise the Jaccard index of their words.
 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (na === '' || nb === '') return 0;
  if (na === nb) return 1;
  const overlap = jaccard(new Set(na.split(' ')), new Set(nb.split(' ')));
  const familyA = roleFamilyOf(a);
  const familyB = roleFamilyOf(b);
  if (familyA !== null && familyB !== null && familyA.id === familyB.id) {
    return Math.round((SAME_FAMILY_SIMILARITY + 0.15 * overlap) * 1000) / 1000;
  }
  return Math.round(overlap * 1000) / 1000;
}

/** The best similarity of `title` against any of `candidates` (0 when the list is empty). */
export function bestTitleSimilarity(title: string, candidates: readonly string[]): number {
  let best = 0;
  for (const candidate of candidates) best = Math.max(best, titleSimilarity(title, candidate));
  return best;
}
