import type { Evidence, ProfileData } from '@jaa/contracts';
import { MAX_LINE_TEXT, MAX_PROFILE_SUMMARY } from '@jaa/contracts';
import { computeExperience, slugify } from '@jaa/domain';

import type { ExtractedDocument, TextLine } from '../types';

import { CONFIDENCE } from './confidence';
import { emptyField, extractContact, extractedField, linkIdKey } from './contact';
import { extractCertifications, extractEducation, extractLanguages } from './education';
import type { Ln } from './lines';
import { collapse, createIdAllocator, evidenceOfLines, truncateTo } from './lines';
import { extractRoles } from './roles';
import type { SectionKind } from './sections';
import { hasSection, sectionise, sectionLines } from './sections';
import { extractSkills } from './skills';

export { CONFIDENCE } from './confidence';
export type { ConfidenceLevel } from './confidence';
export { HEADING_VOCABULARY, SECTION_KINDS } from './sections';
export type { SectionKind } from './sections';

export interface ExtractProfileOptions {
  /** `YYYY-MM-DD`: the day "present" means when the experience suggestion is computed. */
  snapshotDate: string;
  /** Written into every evidence entry; null when the text does not come from a stored CV. */
  cvAssetId: string | null;
}

export interface ExtractProfileResult {
  data: ProfileData;
  /** Stable codes (never CV text) naming what could not be found. */
  warnings: string[];
}

/** Every warning code `extractProfile` can return. */
export const EXTRACTION_WARNINGS = [
  'empty_document',
  'no_sections_recognised',
  'name_not_found',
  'email_not_found',
  'phone_not_found',
  'location_not_found',
  'experience_section_not_found',
  'no_roles_found',
  'roles_without_dates',
  'roles_truncated',
  'skills_section_not_found',
  'no_skills_found',
  'education_entry_without_institution',
  /**
   * A section heading was read on one line with text of another column: the reading order of the
   * page is not reliable. Roles, education, certifications, languages and the summary are left
   * empty instead of being built from lines that may belong to two different columns.
   */
  'layout_ambiguous',
  /**
   * At least one role gives its dates as years without months. Such a role is listed in
   * `experience.notCounted` (reason `YEAR_ONLY_NOT_COUNTED_REASON`) and not in the suggested total.
   */
  'year_only_dates',
  /** The document has more lines than `MAX_EXTRACTION_LINES`; only the first ones were read. */
  'document_truncated',
] as const;
export type ExtractionWarning = (typeof EXTRACTION_WARNINGS)[number];

/** `experience.notCounted[].reason` of a role whose dates are years without months. */
export const YEAR_ONLY_NOT_COUNTED_REASON = 'Dates give the year only, not the month';

/**
 * Lines read by `extractProfile`. The parser refuses documents with more than `maxLines` (5,000)
 * lines; this second bound keeps the function cheap whatever a caller hands it.
 */
export const MAX_EXTRACTION_LINES = 20_000;

const MAX_WORKING_LINE = 500;

/**
 * Cuts very long lines (a Word paragraph is one line) at a space, so that no pattern ever runs over
 * more than a few hundred characters. Every piece is still a verbatim part of the document text.
 */
function withBoundedLines(document: ExtractedDocument): ExtractedDocument {
  if (document.lines.every((line) => line.text.length <= MAX_WORKING_LINE)) return document;
  const lines: TextLine[] = [];
  for (const line of document.lines) {
    let rest = line.text;
    while (rest.length > MAX_WORKING_LINE) {
      const space = rest.lastIndexOf(' ', MAX_WORKING_LINE);
      const cut = space > MAX_WORKING_LINE / 2 ? space : MAX_WORKING_LINE;
      lines.push({ ...line, text: rest.slice(0, cut) });
      rest = rest.slice(cut).replace(/^ +/u, '');
    }
    if (rest !== '') lines.push({ ...line, text: rest });
  }
  return { ...document, lines };
}

/**
 * Turns the positioned text of a CV into a profile proposal. Pure and deterministic: the same document
 * and options always give the same result, nothing is read or written, and the CV text is only ever
 * matched against patterns and vocabularies — it is data, never an instruction. Facts that are not in
 * the text stay null or empty; every fact that is found carries the verbatim line it came from.
 */
export function extractProfile(
  document: ExtractedDocument,
  options: ExtractProfileOptions,
): ExtractProfileResult {
  const { cvAssetId, snapshotDate } = options;
  const warnings: string[] = [];
  let bounded = withBoundedLines(document);
  if (bounded.lines.length > MAX_EXTRACTION_LINES) {
    bounded = { ...bounded, lines: bounded.lines.slice(0, MAX_EXTRACTION_LINES) };
    warnings.push('document_truncated');
  }
  const isPdf = bounded.kind === 'pdf';
  const nextId = createIdAllocator();

  const sectioned = sectionise(bounded);
  if (bounded.lines.length === 0) warnings.push('empty_document');
  else if (sectioned.knownHeadings === 0) warnings.push('no_sections_recognised');
  // Lines of two columns were read as one: whatever is built from neighbouring lines could pair a
  // title with a stranger's employer or count a degree as a job. Those facts are left out; contact
  // details (validated patterns) and skills (vocabulary words that are in the text) are not affected.
  const ambiguous = sectioned.layoutAmbiguous;
  if (ambiguous) warnings.push('layout_ambiguous');
  const linesOf = (kind: SectionKind): Ln[] => (ambiguous ? [] : sectionLines(sectioned, kind));

  const contact = extractContact(bounded, sectioned, cvAssetId);
  warnings.push(...contact.warnings);

  // --- roles -----------------------------------------------------------------------------------
  const extractedRoles = extractRoles(linesOf('experience'), isPdf, cvAssetId);
  warnings.push(...extractedRoles.warnings);
  if (!hasSection(sectioned, 'experience')) warnings.push('experience_section_not_found');
  else if (extractedRoles.roles.length === 0 && !ambiguous) warnings.push('no_roles_found');
  const roles = extractedRoles.roles.map(({ role }) => ({
    id: nextId('role', slugify([role.title, role.employer ?? '', role.start ?? ''].join(' '), 80)),
    ...role,
  }));

  // --- skills ----------------------------------------------------------------------------------
  const certificationLines = sectionLines(sectioned, 'certifications');
  const skills = extractSkills(
    {
      skillsSection: sectionLines(sectioned, 'skills'),
      roleTexts: extractedRoles.roles.map((role) => role.textLines),
      certifications: certificationLines,
      projects: sectionLines(sectioned, 'projects'),
      isPdf,
    },
    cvAssetId,
  ).map((skill) => ({ id: nextId('skill', skill.skillId), ...skill }));
  if (!hasSection(sectioned, 'skills')) warnings.push('skills_section_not_found');
  if (skills.length === 0) warnings.push('no_skills_found');

  // --- education, certifications, languages ------------------------------------------------------
  const educationResult = extractEducation(linesOf('education'), cvAssetId);
  warnings.push(...educationResult.warnings);
  const education = educationResult.items.map((item) => ({
    id: nextId('education', slugify([item.institution, item.degree ?? ''].join(' '), 80)),
    ...item,
  }));
  const certifications = extractCertifications(ambiguous ? [] : certificationLines, cvAssetId).map(
    (item) => ({
      id: nextId('certification', slugify(item.name, 80)),
      ...item,
    }),
  );
  const languages = extractLanguages(linesOf('languages'), cvAssetId).map((item) => ({
    id: nextId('language', slugify(item.name, 80)),
    ...item,
  }));

  // --- summary and headline ----------------------------------------------------------------------
  let summary = emptyField<string>();
  const summaryLines = linesOf('summary');
  const summaryText = truncateTo(collapse(summaryLines.map((ln) => ln.text).join(' ')), MAX_PROFILE_SUMMARY);
  if (summaryText !== '') {
    summary = extractedField(summaryText, CONFIDENCE.high, evidenceOfLines(summaryLines, cvAssetId, 3));
  }

  let headline = contact.headline;
  const latest = roles[0];
  if (headline.value === null && latest !== undefined) {
    // No headline line under the name: suggest the title of the first (most recent) role instead.
    const evidence: Evidence[] = latest.evidence.slice(0, 1);
    headline = extractedField(truncateTo(latest.title, MAX_LINE_TEXT), CONFIDENCE.weak, evidence);
  }

  // --- experience suggestion ---------------------------------------------------------------------
  // Only roles with explicit months are counted. A year without a month was stored as January or
  // December; counting that would overstate a role by up to 22 months, so such a role is listed as
  // not counted and the candidate states the total.
  const yearOnly = new Set(
    roles.filter((_, i) => extractedRoles.roles[i]?.yearOnly === true).map((r) => r.id),
  );
  const counted = computeExperience(
    roles
      .filter((role) => !yearOnly.has(role.id))
      .map((role) => ({ id: role.id, start: role.start, end: role.end })),
    snapshotDate,
  );
  const experience: ProfileData['experience'] = {
    ...counted,
    // In the order of the roles.
    notCounted: roles.flatMap((role) =>
      yearOnly.has(role.id)
        ? [{ roleId: role.id, reason: YEAR_ONLY_NOT_COUNTED_REASON }]
        : counted.notCounted.filter((entry) => entry.roleId === role.id),
    ),
  };

  const data: ProfileData = {
    contact: {
      fullName: contact.fullName,
      email: contact.email,
      phone: contact.phone,
      location: contact.location,
      links: contact.links.map((link) => ({ id: nextId('link', linkIdKey(link.url)), ...link })),
    },
    headline,
    summary,
    roles,
    skills,
    education,
    certifications,
    languages,
    experience,
  };
  return { data, warnings: [...new Set(warnings)] };
}
