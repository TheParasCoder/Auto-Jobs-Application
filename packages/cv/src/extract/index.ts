import type { Evidence, ProfileData } from '@jaa/contracts';
import { MAX_LINE_TEXT, MAX_PROFILE_SUMMARY } from '@jaa/contracts';
import { computeExperience, slugify } from '@jaa/domain';

import type { ExtractedDocument, TextLine } from '../types';

import { CONFIDENCE } from './confidence';
import { emptyField, extractContact, extractedField, linkIdKey } from './contact';
import { extractCertifications, extractEducation, extractLanguages } from './education';
import { collapse, createIdAllocator, evidenceOfLines, truncateTo } from './lines';
import { extractRoles } from './roles';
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
] as const;
export type ExtractionWarning = (typeof EXTRACTION_WARNINGS)[number];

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
  const bounded = withBoundedLines(document);
  const warnings: string[] = [];
  const isPdf = bounded.kind === 'pdf';
  const nextId = createIdAllocator();

  const sectioned = sectionise(bounded);
  if (bounded.lines.length === 0) warnings.push('empty_document');
  else if (sectioned.knownHeadings === 0) warnings.push('no_sections_recognised');

  const contact = extractContact(bounded, sectioned, cvAssetId);
  warnings.push(...contact.warnings);

  // --- roles -----------------------------------------------------------------------------------
  const experienceLines = sectionLines(sectioned, 'experience');
  const extractedRoles = extractRoles(experienceLines, isPdf, cvAssetId);
  warnings.push(...extractedRoles.warnings);
  if (!hasSection(sectioned, 'experience')) warnings.push('experience_section_not_found');
  else if (extractedRoles.roles.length === 0) warnings.push('no_roles_found');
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
  const educationResult = extractEducation(sectionLines(sectioned, 'education'), cvAssetId);
  warnings.push(...educationResult.warnings);
  const education = educationResult.items.map((item) => ({
    id: nextId('education', slugify([item.institution, item.degree ?? ''].join(' '), 80)),
    ...item,
  }));
  const certifications = extractCertifications(certificationLines, cvAssetId).map((item) => ({
    id: nextId('certification', slugify(item.name, 80)),
    ...item,
  }));
  const languages = extractLanguages(sectionLines(sectioned, 'languages'), cvAssetId).map((item) => ({
    id: nextId('language', slugify(item.name, 80)),
    ...item,
  }));

  // --- summary and headline ----------------------------------------------------------------------
  let summary = emptyField<string>();
  const summaryLines = sectionLines(sectioned, 'summary');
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
  const experience = computeExperience(
    roles.map((role) => ({ id: role.id, start: role.start, end: role.end })),
    snapshotDate,
  );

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
