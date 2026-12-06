import { normalizeWhitespace } from '../text/whitespace';

export interface ExperienceRequirement {
  /** Lowest number of years the posting asks for (0 for "up to N years"). */
  minYears: number;
  /** Upper end of a stated range ("3-5 years"), else null. */
  maxYears: number | null;
  /** The phrase the numbers were read from, verbatim (whitespace-normalised). */
  matched: string;
}

const WORD_NUMBERS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};

const WORDS = Object.keys(WORD_NUMBERS).join('|');
// "5", "2.5", "five", "five (5)".
const NUMBER = String.raw`(?:(?:${WORDS})(?:\s*\(\s*\d{1,2}\s*\))?|\d{1,2}(?:\.\d)?)`;
const AT_LEAST = String.raw`minimum(?:\s+of)?|min\.?(?:\s+of)?|at\s?least|no\s+less\s+than`;
// Also how companies describe themselves ("for over 30 years"): these need an experience context.
const MORE_THAN = String.raw`more\s+than|over|greater\s+than`;
const AT_MOST = String.raw`up\s?to|maximum(?:\s+of)?|max\.?(?:\s+of)?|no\s+more\s+than|less\s+than|under`;

const REQUIREMENT = new RegExp(
  String.raw`(?<![\p{L}\p{N}.])(?:(?<atLeast>${AT_LEAST})|(?<moreThan>${MORE_THAN})|(?<atMost>${AT_MOST}))?\s*(?<![\p{L}\p{N}.])(?<a>${NUMBER})\s*(?<plusA>\+)?\s*(?:(?:-|–|—|to)\s*(?<b>${NUMBER})\s*)?(?<plusB>\+)?\s*(?<unit>years?|yrs?|months?|mos)(?![\p{L}\p{N}])(?:\.?(?<tail>\s*\+|\s+(?:or|and)\s+(?:more|above|over)|\s+minimum))?`,
  'giu',
);

const EXPERIENCE_CONTEXT =
  /experience|experienced|\bexp\b|background|hands[\s-]on|track record|worked|working|expertise|proficien|in (?:a|an) (?:similar|related|comparable) (?:role|position)|post[\s-]qualification/i;
const NOT_EXPERIENCE = /^\s*(?:of\s+age|old|ago|of\s+(?:history|service|operations?)|in\s+business)\b/i;
const AGE_BEFORE = /\b(?:age|aged)\s*(?:of\s*)?(?:is\s*)?$/i;

function numberOf(text: string): number | null {
  const digits = /\d{1,2}(?:\.\d)?/.exec(text);
  if (digits !== null) return Number(digits[0]);
  return WORD_NUMBERS[text.trim().toLowerCase()] ?? null;
}

// Who the sentence is about. A company describing itself ("Acme has over 25 years of experience",
// "a team with 15+ years combined experience") states no requirement.
const COMPANY_SUBJECT =
  /\b(?:we|we've|we're|our|established|founded|heritage)\b|\b(?:company|firm|organi[sz]ation|teams?|group)\s+(?:with|has|have|brings?|boasts?)\b/i;
// "Acme has (over) 25 years ...": a name directly in front of the figure. Case-sensitive on purpose.
const NAMED_SUBJECT = /\b[A-Z][\w&.'-]*\s+(?:has|brings|boasts|offers)\s*$/;
const COLLECTIVE = /\b(?:combined|collective|collectively|cumulative|between\s+(?:us|them))\b/i;
// What makes a sentence a requirement on the candidate.
const REQUIREMENT_CONTEXT =
  /\b(?:you|you'll|your|candidates?|applicants?|must|should|require[sd]?|requirements?|required|minimum|min|at\s?least|need|needs|needed|ideal|ideally|looking\s+for|seeking|essential|mandatory|preferred|desired|qualifications?)\b/i;
const BULLET = /^\s*(?:[-–—*•·▪◦]|\d{1,2}[.)])\s/;

/** The sentence (or bullet) around a match, split at the match: the scope its context is read from. */
function sentenceAround(text: string, index: number, length: number): { before: string; whole: string } {
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('. '), before.lastIndexOf(';')) + 1;
  const rest = text.slice(index + length);
  // A full stop ends the sentence when a space or the end of the text follows it.
  const ends = [rest.indexOf('\n'), rest.search(/\.(?:\s|$)/), rest.indexOf(';')].filter((i) => i >= 0);
  const end = index + length + (ends.length > 0 ? Math.min(...ends) : rest.length);
  return { before: text.slice(start, index), whole: text.slice(start, end) };
}

/**
 * Reads the experience a posting asks for: "5+ years", "minimum 3 years", "at least two years",
 * "3-5 years", "3 to 5 yrs", "five (5) years of experience", "18 months". A bare "N years" only
 * counts when its sentence talks about experience; ages ("18 years of age") never count, and
 * neither does a company describing itself ("Acme has over 25 years of experience", "a team with
 * 15+ years combined experience"). When a posting states several figures, those in a sentence that
 * addresses the candidate ("you", "must", "minimum", "required", a bullet) come first, and among
 * equals the highest minimum wins (the overall requirement, not the per-tool ones). Null when
 * nothing is stated.
 */
export function parseExperienceRequirement(text: string): ExperienceRequirement | null {
  let best: ExperienceRequirement | null = null;
  let bestIsRequirement = false;
  for (const match of text.matchAll(REQUIREMENT)) {
    const groups = match.groups ?? {};
    const a = numberOf(groups.a ?? '');
    if (a === null) continue;
    const b = groups.b === undefined ? null : numberOf(groups.b);
    const after = text.slice(match.index + match[0].length);
    if (NOT_EXPERIENCE.test(after) || AGE_BEFORE.test(text.slice(0, match.index))) continue;

    const explicit =
      b !== null ||
      groups.atLeast !== undefined ||
      groups.atMost !== undefined ||
      groups.plusA !== undefined ||
      groups.plusB !== undefined ||
      groups.tail !== undefined;
    const perYear = (groups.unit ?? '').toLowerCase().startsWith('m') ? 12 : 1;
    // "N years" on its own, and anything in months, could be a contract length or a warranty.
    const needsContext = !explicit || perYear === 12;
    const sentence = sentenceAround(text, match.index, match[0].length);
    if (needsContext && !EXPERIENCE_CONTEXT.test(sentence.whole)) continue;
    const isRequirement =
      groups.atLeast !== undefined || REQUIREMENT_CONTEXT.test(sentence.whole) || BULLET.test(sentence.whole);
    // The company talking about itself, unless the same sentence turns to the candidate.
    if (COLLECTIVE.test(sentence.whole)) continue;
    if (
      (COMPANY_SUBJECT.test(sentence.before) || NAMED_SUBJECT.test(sentence.before)) &&
      !REQUIREMENT_CONTEXT.test(sentence.before)
    ) {
      continue;
    }

    const years = (value: number): number => Math.round((value / perYear) * 100) / 100;
    let minYears = years(a);
    let maxYears: number | null = null;
    if (b !== null) {
      if (b < a) continue;
      maxYears = years(b);
    } else if (groups.atMost !== undefined) {
      maxYears = minYears;
      minYears = 0;
    }
    if (minYears > 50 || (maxYears !== null && maxYears > 50)) continue;

    const better =
      best === null ||
      (isRequirement && !bestIsRequirement) ||
      (isRequirement === bestIsRequirement && minYears > best.minYears);
    if (better) {
      best = { minYears, maxYears, matched: normalizeWhitespace(match[0]) };
      bestIsRequirement = isRequirement;
    }
  }
  return best;
}
