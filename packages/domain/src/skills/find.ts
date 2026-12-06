import { slugify } from '../text/fold';
import { snippetAround } from '../text/whitespace';

import type { Skill } from './taxonomy';
import { SKILLS } from './taxonomy';
import type { SkillToken } from './tokenize';
import { isTightGap, tokenize } from './tokenize';

export interface SkillMatch {
  /** Canonical skill id. */
  skillId: string;
  label: string;
  /** The alias exactly as it appears in the text (first occurrence). */
  matched: string;
  /** The surrounding line, whitespace-normalised: usable as evidence text. */
  snippet: string;
  /** Offset of the first occurrence in the input (UTF-16 units). */
  index: number;
  length: number;
  occurrences: number;
}

interface AliasEntry {
  skill: Skill;
  tokens: readonly string[];
  /** Exact-case tokens when the alias is case-sensitive. */
  exact: readonly string[] | null;
}

interface AliasIndex {
  byFirstToken: ReadonlyMap<string, readonly AliasEntry[]>;
  vocabulary: ReadonlySet<string>;
}

/** A bare one- or two-letter word ("C", "R", "Go") is too ambiguous to be a label alias. */
function isBareShortWord(tokens: readonly SkillToken[]): boolean {
  const only = tokens[0];
  return tokens.length === 1 && only !== undefined && /^\p{L}{1,2}$/u.test(only.norm);
}

function buildIndex(skills: readonly Skill[]): AliasIndex {
  const byFirstToken = new Map<string, AliasEntry[]>();
  const vocabulary = new Set<string>();
  const seen = new Set<string>();

  const add = (skill: Skill, alias: string, caseSensitive: boolean, isLabel: boolean): void => {
    const tokens = tokenize(alias);
    const first = tokens[0];
    if (first === undefined) return;
    // Single letters never match bare; short bare labels need an explicit alias.
    if (tokens.length === 1 && first.norm.length === 1) return;
    if (isLabel && isBareShortWord(tokens)) return;
    const key = `${caseSensitive ? tokens.map((t) => t.raw).join(' ') : ''}|${tokens.map((t) => t.norm).join(' ')}`;
    if (seen.has(key)) return;
    seen.add(key);
    for (const token of tokens) vocabulary.add(token.norm);
    const entry: AliasEntry = {
      skill,
      tokens: tokens.map((t) => t.norm),
      exact: caseSensitive ? tokens.map((t) => t.raw) : null,
    };
    const bucket = byFirstToken.get(first.norm);
    if (bucket === undefined) byFirstToken.set(first.norm, [entry]);
    else bucket.push(entry);
  };

  for (const skill of skills) {
    const labelIsCaseSensitive = skill.caseSensitiveAliases.includes(skill.label);
    if (!labelIsCaseSensitive) add(skill, skill.label, false, true);
    for (const alias of skill.aliases) add(skill, alias, false, false);
    for (const alias of skill.caseSensitiveAliases) add(skill, alias, true, false);
  }
  // Longest alias first, so "Microsoft Teams Rooms" wins over "Microsoft Teams".
  for (const bucket of byFirstToken.values()) bucket.sort((a, b) => b.tokens.length - a.tokens.length);
  return { byFirstToken, vocabulary };
}

const INDEX = buildIndex(SKILLS);
const SKILL_BY_ID: ReadonlyMap<string, Skill> = new Map(SKILLS.map((skill) => [skill.id, skill]));

/**
 * Single-word aliases that are also ordinary words, with the neighbours that show the ordinary
 * meaning: "maintenance windows", "windows of opportunity", "call routing", "oracle of Delphi",
 * "puppet shows", "Swift response", "REST of the team", "Excel in a fast-paced team". Only the
 * one-word alias is affected: "Windows Server", "Oracle Database" and "REST API" match as before.
 */
const ORDINARY_USE: ReadonlyMap<string, { before?: ReadonlySet<string>; after?: ReadonlySet<string> }> =
  new Map([
    [
      'windows',
      {
        before: new Set([
          'maintenance',
          'change',
          'time',
          'outage',
          'delivery',
          'launch',
          'booking',
          'fitting',
          'cleaning',
          'doors',
        ]),
        after: new Set(['of', 'cleaning', 'cleaner', 'fitting', 'fitter']),
      },
    ],
    [
      'routing',
      {
        before: new Set([
          'call',
          'ticket',
          'email',
          'mail',
          'message',
          'order',
          'lead',
          'case',
          'document',
          'payment',
          'skills',
        ]),
      },
    ],
    ['switching', { before: new Set(['context', 'task', 'career', 'job']) }],
    ['oracle', { after: new Set(['of']) }],
    ['puppet', { after: new Set(['show', 'shows', 'theatre', 'theater']) }],
    ['swift', { after: new Set(['response', 'resolution', 'action', 'delivery', 'turnaround', 'manner']) }],
    ['rest', { after: new Set(['of']) }],
    ['excel', { after: new Set(['in', 'at']) }],
    ['dante', { after: new Set(['alighieri']) }],
  ]);

function isOrdinaryUse(entry: AliasEntry, tokens: readonly SkillToken[], at: number): boolean {
  if (entry.tokens.length !== 1) return false;
  const context = ORDINARY_USE.get(entry.tokens[0] ?? '');
  if (context === undefined) return false;
  const previous = tokens[at - 1]?.norm;
  const next = tokens[at + 1]?.norm;
  return (
    (previous !== undefined && context.before?.has(previous) === true) ||
    (next !== undefined && context.after?.has(next) === true)
  );
}

function entryMatchesAt(entry: AliasEntry, tokens: readonly SkillToken[], at: number, text: string): boolean {
  if (isOrdinaryUse(entry, tokens, at)) return false;
  for (let k = 0; k < entry.tokens.length; k += 1) {
    const token = tokens[at + k];
    if (token === undefined || token.norm !== entry.tokens[k]) return false;
    if (entry.exact !== null && token.raw !== entry.exact[k]) return false;
    if (k > 0) {
      const previous = tokens[at + k - 1];
      if (previous === undefined || !isTightGap(text.slice(previous.end, token.index))) return false;
    }
  }
  return true;
}

/**
 * Finds taxonomy skills in free text (a CV, a job posting). Aliases match case-insensitively on
 * token boundaries: "java" does not match "javascript", a single letter never matches on its own,
 * and the longest alias at a position wins. One entry per skill, in order of first appearance.
 */
export function findSkills(text: string): SkillMatch[] {
  const tokens = tokenize(text, INDEX.vocabulary);
  const found = new Map<string, SkillMatch>();
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (token === undefined) break;
    const hit = INDEX.byFirstToken.get(token.norm)?.find((entry) => entryMatchesAt(entry, tokens, i, text));
    if (hit === undefined) {
      i += 1;
      continue;
    }
    const last = tokens[i + hit.tokens.length - 1] ?? token;
    const existing = found.get(hit.skill.id);
    if (existing === undefined) {
      const length = last.end - token.index;
      found.set(hit.skill.id, {
        skillId: hit.skill.id,
        label: hit.skill.label,
        matched: text.slice(token.index, last.end),
        snippet: snippetAround(text, token.index, length),
        index: token.index,
        length,
        occurrences: 1,
      });
    } else {
      existing.occurrences += 1;
    }
    i += hit.tokens.length;
  }
  return [...found.values()];
}

/** The canonical ids found in `text`, in order of first appearance. */
export function findSkillIds(text: string): string[] {
  return findSkills(text).map((match) => match.skillId);
}

export function getSkill(id: string): Skill | undefined {
  return SKILL_BY_ID.get(id);
}

export function isKnownSkill(id: string): boolean {
  return SKILL_BY_ID.has(id);
}

export const CUSTOM_SKILL_PREFIX = 'custom:';

/** Id for a skill the taxonomy does not know: `custom:<slug>`. Null when the label has no usable characters. */
export function customSkillId(label: string): string | null {
  const slug = slugify(label, 60);
  return slug === '' ? null : `${CUSTOM_SKILL_PREFIX}${slug}`;
}

/** Display label of a skill id. Custom and unknown ids fall back to a readable form of the id. */
export function skillLabel(id: string): string {
  const skill = SKILL_BY_ID.get(id);
  if (skill !== undefined) return skill.label;
  const bare = id.startsWith(CUSTOM_SKILL_PREFIX) ? id.slice(CUSTOM_SKILL_PREFIX.length) : id;
  return bare.replace(/-+/g, ' ').trim() || id;
}

/**
 * The taxonomy id for a single skill name ("FortiGate" -> "fortinet"), or null when the whole
 * string is not exactly one known alias. Use `findSkills` for running text.
 */
export function skillIdForName(name: string): string | null {
  const matches = findSkills(name);
  const only = matches[0];
  if (matches.length !== 1 || only === undefined) return null;
  const tokens = tokenize(name, INDEX.vocabulary);
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (first === undefined || last === undefined) return null;
  return only.index === first.index && only.index + only.length === last.end && only.occurrences === 1
    ? only.skillId
    : null;
}
