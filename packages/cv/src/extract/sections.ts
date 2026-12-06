import { parseDateRange } from '@jaa/domain';

import type { ExtractedDocument, TextLine } from '../types';

import { mentionsKnownLanguage } from './education';
import type { Ln } from './lines';
import { collapse, hasLetter, isAllCaps, lnOf, sub, wordCount } from './lines';
import { looksLikeTitle } from './titles';

export const SECTION_KINDS = [
  'summary',
  'experience',
  'education',
  'skills',
  'certifications',
  'languages',
  'projects',
  'contact',
  'other',
] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];

/**
 * The headings the sectioniser knows, in normalised form (lower case, "&" read as "and", punctuation
 * dropped). `other` names sections whose content is deliberately not turned into profile facts.
 */
export const HEADING_VOCABULARY: Record<SectionKind, readonly string[]> = {
  summary: [
    'summary',
    'professional summary',
    'career summary',
    'executive summary',
    'profile',
    'professional profile',
    'career profile',
    'personal profile',
    'personal statement',
    'about',
    'about me',
    'objective',
    'career objective',
    'overview',
  ],
  experience: [
    'experience',
    'work experience',
    'professional experience',
    'relevant experience',
    'employment experience',
    'work history',
    'employment',
    'employment history',
    'career history',
    'professional background',
    'positions held',
    'internships',
    'internship experience',
  ],
  education: [
    'education',
    'education and training',
    'educational qualifications',
    'academic background',
    'academic qualifications',
    'academic details',
    'academics',
    'qualifications',
  ],
  skills: [
    'skills',
    'technical skills',
    'key skills',
    'core skills',
    'it skills',
    'skill set',
    'skills summary',
    'skills and tools',
    'skills and expertise',
    'core competencies',
    'competencies',
    'technologies',
    'tools',
    'tools and technologies',
    'technical proficiencies',
    'technical expertise',
    'areas of expertise',
    'expertise',
  ],
  certifications: [
    'certifications',
    'certification',
    'certificates',
    'professional certifications',
    'licenses and certifications',
    'licences and certifications',
    'certifications and licenses',
    'certifications and licences',
    'courses and certifications',
    'training and certifications',
    'licenses',
    'licences',
    'credentials',
  ],
  languages: ['languages', 'language skills', 'languages known', 'language proficiency', 'spoken languages'],
  projects: [
    'projects',
    'personal projects',
    'key projects',
    'selected projects',
    'academic projects',
    'side projects',
    'open source',
  ],
  contact: [
    'contact',
    'contact details',
    'contact information',
    'contact info',
    'personal details',
    'personal information',
    'get in touch',
  ],
  other: [
    'additional information',
    'other information',
    'other',
    'miscellaneous',
    'interests',
    'hobbies',
    'hobbies and interests',
    'references',
    'referees',
    'awards',
    'achievements',
    'awards and achievements',
    'accomplishments',
    'honors',
    'honours',
    'publications',
    'volunteering',
    'volunteer experience',
    'activities',
    'extracurricular activities',
    'training',
    'courses',
    'memberships',
    'affiliations',
    'declaration',
  ],
};

const KIND_BY_HEADING: ReadonlyMap<string, SectionKind> = new Map(
  SECTION_KINDS.flatMap((kind) => HEADING_VOCABULARY[kind].map((heading) => [heading, kind] as const)),
);

/** "1. ", "2) ", "II. " in front of a numbered heading. */
const ENUMERATOR = /^\s*(?:\d{1,2}|[ivx]{1,4})[.)]\s+/iu;

/**
 * Digits are kept: "+91 98765 43210 EXPERIENCE" and "12+ Certifications" are not headings, and no
 * entry of the vocabulary contains a digit. Only the number of a numbered heading is dropped.
 */
function headingKey(text: string): string {
  return collapse(
    text
      .replace(ENUMERATOR, '')
      .toLowerCase()
      .replace(/&/gu, ' and ')
      .replace(/[^a-z0-9\s]/gu, ' '),
  );
}

/** The section a heading text names, or null when it is not in the vocabulary. */
export function headingKindOf(text: string): SectionKind | null {
  if (text.length > 60) return null;
  return KIND_BY_HEADING.get(headingKey(text)) ?? null;
}

export interface Section {
  kind: SectionKind;
  heading: TextLine;
  lines: Ln[];
}

export interface Sectioned {
  /** Everything before the first heading: usually the name, the headline and the contact line. */
  preamble: Ln[];
  sections: Section[];
  /** The font size that carries most of the text (0 when the document states none). */
  bodyFontSize: number;
  /** Number of headings found in the vocabulary. */
  knownHeadings: number;
  /**
   * True when a section heading was found glued to text of another column: the page was probably
   * read across its columns, so facts built from neighbouring lines (roles, education) are not safe.
   */
  layoutAmbiguous: boolean;
}

interface HeadingStyle {
  fontSize: number;
  bold: boolean;
  caps: boolean;
}

function bodyFontSizeOf(lines: readonly TextLine[]): number {
  const weight = new Map<number, number>();
  for (const line of lines) {
    const size = Math.round(line.fontSize * 10) / 10;
    weight.set(size, (weight.get(size) ?? 0) + line.text.length);
  }
  let best = 0;
  let bestWeight = -1;
  for (const [size, total] of weight) {
    if (total > bestWeight) {
      best = size;
      bestWeight = total;
    }
  }
  return best;
}

function hasSignal(line: TextLine, bodyFontSize: number): boolean {
  return (
    line.bold || isAllCaps(line.text) || line.fontSize > bodyFontSize + 0.5 || /[:：]\s*$/u.test(line.text)
  );
}

function exactHeading(line: TextLine, bodyFontSize: number): SectionKind | null {
  // A TAB is a wide gap inside the line: two cells of a table or two columns that were read as one
  // line. Neither is a heading on its own line (see `hasGluedHeading`).
  if (line.text.includes('\t') || wordCount(line.text) > 5) return null;
  const kind = headingKindOf(line.text);
  if (kind === null) return null;
  // "Other", "Training" or "Courses" as a plain line is more likely content than a heading.
  if (kind === 'other' && !hasSignal(line, bodyFontSize)) return null;
  return kind;
}

const INLINE_HEADING = /^([\p{L}][\p{L} &/]{1,40}?)\s*[:：]\s+(?=\S)/u;
const INLINE_KINDS: ReadonlySet<SectionKind> = new Set(['summary', 'skills', 'certifications', 'languages']);
const NO_INLINE_INSIDE: ReadonlySet<SectionKind> = new Set(['experience', 'projects', 'education']);

function inlineHeading(line: TextLine): { kind: SectionKind; rest: Ln } | null {
  const match = INLINE_HEADING.exec(line.text);
  const label = match?.[1];
  if (match === null || label === undefined) return null;
  const kind = headingKindOf(label);
  if (kind === null || !INLINE_KINDS.has(kind)) return null;
  const rest = sub(lnOf(line), match[0].length);
  // "Languages: Python, Go" inside a skills block lists programming languages, not spoken ones.
  if (kind === 'languages' && !mentionsKnownLanguage(rest.text)) return null;
  return { kind, rest };
}

function modalStyle(headings: readonly TextLine[]): HeadingStyle | null {
  const counts = new Map<string, { style: HeadingStyle; n: number }>();
  for (const line of headings) {
    const style: HeadingStyle = {
      fontSize: Math.round(line.fontSize * 10) / 10,
      bold: line.bold,
      caps: isAllCaps(line.text),
    };
    const key = `${String(style.fontSize)}|${String(style.bold)}|${String(style.caps)}`;
    const entry = counts.get(key);
    if (entry === undefined) counts.set(key, { style, n: 1 });
    else entry.n += 1;
  }
  let best: { style: HeadingStyle; n: number } | null = null;
  for (const entry of counts.values()) {
    if (best === null || entry.n > best.n) best = entry;
  }
  return best?.style ?? null;
}

/** A line set like the recognised headings of this document, whose words are not in the vocabulary. */
function looksLikeUnknownHeading(line: TextLine, style: HeadingStyle | null, bodyFontSize: number): boolean {
  if (style === null) return false;
  const text = line.text.trim();
  if (text.length < 3 || text.length > 48 || wordCount(text) > 5) return false;
  if (!hasLetter(text) || /\d/u.test(text) || /[.,;!?]$/u.test(text) || /[@|\t]/u.test(text)) return false;
  if (Math.abs(line.fontSize - style.fontSize) > 0.6) return false;
  if (line.bold !== style.bold || isAllCaps(text) !== style.caps) return false;
  // The style must set headings apart from body text by size or by capitals. Bold alone does not:
  // employer names and skill group names are bold at body size too, and taking them for headings
  // would hide every role and every skill below them.
  return style.caps || line.fontSize > bodyFontSize + 0.5;
}

const SEPARATOR_LIST = /[,;|•·]/gu;

/** "Cisco, Fortinet, VPN" or "AWS | Azure": a few short items, not a sentence. */
function isSeparatorList(text: string): boolean {
  if (/[.!?]$/u.test(text.trim())) return false;
  const items = text
    .split(SEPARATOR_LIST)
    .map((item) => item.trim())
    .filter((item) => item !== '');
  return items.length >= 2 && items.every((item) => wordCount(item) <= 4);
}

const ENTRY_SECTIONS: ReadonlySet<SectionKind> = new Set(['experience', 'skills', 'education']);
const ENTRY_LOOKAHEAD = 2;

/**
 * True when a dated line or a list of items follows within two lines: the line above them is then
 * the name of an entry (an employer, a school, a skill group), not the heading of a new section.
 */
function headsAnEntry(lines: readonly TextLine[], at: number): boolean {
  let seen = 0;
  for (let i = at + 1; i < lines.length && seen < ENTRY_LOOKAHEAD; i += 1) {
    const text = lines[i]?.text ?? '';
    if (text.trim() === '') continue;
    seen += 1;
    if (parseDateRange(text) !== null || isSeparatorList(text)) return true;
  }
  return false;
}

/**
 * A PDF line in which one TAB cell is a section heading and another cell holds text: a heading of
 * one column was read together with a row of the column beside it ("+91 98765 43210<TAB>EXPERIENCE").
 * The reading order of such a page cannot be trusted. "Label:<TAB>value" rows are not meant.
 */
function hasGluedHeading(line: TextLine): boolean {
  if (!line.text.includes('\t')) return false;
  const cells = line.text
    .split('\t')
    .map((cell) => cell.trim())
    .filter((cell) => cell !== '');
  if (cells.length < 2 || /[:：]$/u.test(cells[0] ?? '') || /^[:：]/u.test(cells[1] ?? '')) return false;
  return cells.some((cell) => {
    if (wordCount(cell) > 5) return false;
    const kind = headingKindOf(cell);
    // "Other", "Training" or "Courses" are ordinary words unless they are set as a heading.
    return kind !== null && (kind !== 'other' || isAllCaps(cell));
  });
}

/**
 * Cuts the document into sections by its headings. A heading is a short line whose words are in
 * `HEADING_VOCABULARY`, or (after the first such heading) a line set in the same typography as the
 * recognised ones. Sections of the same kind may occur more than once (two-column layouts, a second
 * "Skills" block): callers read them together through `sectionLines`.
 */
export function sectionise(document: ExtractedDocument): Sectioned {
  const bodyFontSize = bodyFontSizeOf(document.lines);
  const exact = new Map<TextLine, SectionKind>();
  for (const line of document.lines) {
    const kind = exactHeading(line, bodyFontSize);
    if (kind !== null) exact.set(line, kind);
  }
  const style = modalStyle([...exact.keys()]);

  const preamble: Ln[] = [];
  const sections: Section[] = [];
  let current: Section | null = null;
  let knownHeadings = 0;
  // Only PDF lines are rebuilt from geometry; a TAB in a Word line is a real table cell boundary.
  const layoutAmbiguous = document.kind === 'pdf' && document.lines.some(hasGluedHeading);

  for (const [at, line] of document.lines.entries()) {
    if (line.text.trim() === '') continue;
    const kind = exact.get(line);
    if (kind !== undefined) {
      current = { kind, heading: line, lines: [] };
      sections.push(current);
      knownHeadings += 1;
      continue;
    }
    if (current === null || !NO_INLINE_INSIDE.has(current.kind)) {
      const inline = inlineHeading(line);
      if (inline !== null) {
        current = { kind: inline.kind, heading: line, lines: [inline.rest] };
        sections.push(current);
        knownHeadings += 1;
        continue;
      }
    }
    if (
      current !== null &&
      looksLikeUnknownHeading(line, style, bodyFontSize) &&
      !(current.kind === 'experience' && looksLikeTitle(line.text)) &&
      !(ENTRY_SECTIONS.has(current.kind) && headsAnEntry(document.lines, at))
    ) {
      current = { kind: 'other', heading: line, lines: [] };
      sections.push(current);
      continue;
    }
    if (current === null) preamble.push(lnOf(line));
    else current.lines.push(lnOf(line));
  }

  return { preamble, sections, bodyFontSize, knownHeadings, layoutAmbiguous };
}

/** All lines of every section of one kind, in document order. */
export function sectionLines(sectioned: Sectioned, kind: SectionKind): Ln[] {
  return sectioned.sections.filter((section) => section.kind === kind).flatMap((section) => section.lines);
}

export function hasSection(sectioned: Sectioned, kind: SectionKind): boolean {
  return sectioned.sections.some((section) => section.kind === kind);
}
