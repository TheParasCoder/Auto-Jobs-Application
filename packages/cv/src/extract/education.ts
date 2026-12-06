import type { ProfileCertification, ProfileEducation, ProfileLanguage } from '@jaa/contracts';
import {
  MAX_COMPANY_NAME,
  MAX_LINE_TEXT,
  MAX_PROFILE_CERTIFICATIONS,
  MAX_PROFILE_EDUCATION,
  MAX_PROFILE_LANGUAGES,
  MAX_SHORT_TEXT,
} from '@jaa/contracts';
import { findSkills, parseDateRange, parseYearMonth } from '@jaa/domain';

import { CONFIDENCE } from './confidence';
import type { Ln } from './lines';
import {
  collapse,
  evidenceAt,
  evidenceOfLines,
  hasLetter,
  splitLn,
  stripBullet,
  sub,
  trimLn,
  truncateTo,
  wordCount,
} from './lines';

const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const SINGLE_DATE = new RegExp(String.raw`(?:\b${MONTH}\.?,?\s+|\b\d{1,2}[/.-])?\b(?:19|20)\d{2}\b`, 'giu');
const EDGE_LEADING = /^[\s|,;:–—-]*\)?[\s|,;:–—-]*/u;
const EDGE_TRAILING = /[\s|,;:–—-]*\(?[\s|,;:–—-]*$/u;

interface DateHit {
  index: number;
  length: number;
  start: string | null;
  end: string | null;
}

/** A date range, or failing that the last single date, in a short line. */
function dateIn(text: string, single: 'start' | 'end'): DateHit | null {
  if (text.length > 300) return null;
  const range = parseDateRange(text);
  if (range !== null) {
    return {
      index: range.index,
      length: range.matched.length,
      start: range.start,
      end: range.end === 'present' ? null : range.end,
    };
  }
  const hits = [...text.matchAll(SINGLE_DATE)];
  const last = hits[hits.length - 1];
  if (last === undefined) return null;
  const value = parseYearMonth(last[0], single) ?? parseYearMonth(last[0].replace(/^\D+/u, ''), single);
  if (value === null) return null;
  return {
    index: last.index,
    length: last[0].length,
    start: single === 'start' ? value : null,
    end: single === 'end' ? value : null,
  };
}

function withoutDate(ln: Ln, hit: DateHit | null): Ln[] {
  if (hit === null) return [ln];
  return [sub(ln, 0, hit.index), sub(ln, hit.index + hit.length)]
    .map((part) => trimLn(part, EDGE_LEADING, EDGE_TRAILING))
    .filter((part) => hasLetter(part.text));
}

// --- education ---------------------------------------------------------------------------------

const EDUCATION_SEPARATOR = /\t|\s*[|•·]\s*|\s+[–—-]\s+|,\s+|\s+(?:at|from)\s+/gu;
const INSTITUTION =
  /\b(?:university|universidad|université|universität|college|institute|institution|school|academy|polytechnic|hochschule|vidyalaya|vidyapeeth|faculty|iit|nit|iiit)\b/iu;
const SCHOOL_LEVEL = /^(?:high school|higher secondary|senior secondary|secondary school)\b/iu;
const DEGREE_LONG =
  /^(?:bachelor|master|doctor|associate)(?:['’]?s)?(?:\s+degree)?(?:\s+(?:of|in)\s+(?:technology|engineering|science|arts|commerce|business administration|computer applications|philosophy|laws?|education|medicine|fine arts|design|architecture|pharmacy|management))?/iu;
const DEGREE_SHORT =
  /^(?:b\.?\s?tech|m\.?\s?tech|b\.?sc|m\.?sc|b\.?com|m\.?com|b\.?c\.?a|m\.?c\.?a|b\.?b\.?a|m\.?b\.?a|b\.?ed|m\.?ed|m\.?phil|ph\.?\s?d|ll\.?b|ll\.?m|b\.?e|m\.?e|b\.?s|m\.?s|b\.?a|m\.?a|pgdm|pgdca|pg diploma|post ?graduate diploma|advanced diploma|diploma|higher secondary(?: certificate)?|senior secondary|secondary school certificate|high school(?: diploma)?|hsc|ssc|a[- ]levels?|gcse|12th|10th)\.?(?=$|[\s,(:-])/iu;

interface Degree {
  degree: string;
  field: string | null;
}

function asDegree(text: string): Degree | null {
  const match = DEGREE_LONG.exec(text) ?? DEGREE_SHORT.exec(text);
  if (match === null || match[0] === '') return null;
  const rest = text
    .slice(match[0].length)
    .replace(/^\s*(?:in\s+|of\s+|[-–—:,(]\s*)?/iu, '')
    .replace(/[)\s]+$/u, '');
  return {
    degree: truncateTo(collapse(match[0]), MAX_LINE_TEXT),
    field: rest === '' || !hasLetter(rest) ? null : truncateTo(collapse(rest), MAX_LINE_TEXT),
  };
}

interface EducationDraft {
  degree: string | null;
  field: string | null;
  institution: string | null;
  fallbackInstitution: string | null;
  start: string | null;
  end: string | null;
  dated: boolean;
  lines: Ln[];
}

function newEducation(): EducationDraft {
  return {
    degree: null,
    field: null,
    institution: null,
    fallbackInstitution: null,
    start: null,
    end: null,
    dated: false,
    lines: [],
  };
}

export function extractEducation(
  lines: readonly Ln[],
  cvAssetId: string | null,
): { items: Omit<ProfileEducation, 'id'>[]; warnings: string[] } {
  const drafts: EducationDraft[] = [];
  let current: EducationDraft | null = null;
  let pending: DateHit | null = null;

  const open = (): EducationDraft => {
    const draft = newEducation();
    if (pending !== null) {
      draft.start = pending.start;
      draft.end = pending.end;
      draft.dated = true;
      pending = null;
    }
    drafts.push(draft);
    return draft;
  };

  for (const raw of lines) {
    const ln = stripBullet(raw).ln;
    if (ln.text.length > 300) continue;
    const hit = dateIn(ln.text, 'end');
    let previousWasDegree = false;
    for (const part of withoutDate(ln, hit)) {
      for (const piece of splitLn(part, EDUCATION_SEPARATOR)) {
        const isInstitution = INSTITUTION.test(piece.text) && !SCHOOL_LEVEL.test(piece.text);
        const degree = isInstitution ? null : asDegree(piece.text);
        if (isInstitution) {
          if (current === null || current.institution !== null) current = open();
          current.institution = truncateTo(collapse(piece.text), MAX_COMPANY_NAME);
          current.lines.push(piece);
          previousWasDegree = false;
        } else if (degree !== null) {
          if (current === null || current.degree !== null) current = open();
          current.degree = degree.degree;
          current.field = degree.field;
          current.lines.push(piece);
          previousWasDegree = true;
        } else if (
          current !== null &&
          previousWasDegree &&
          current.field === null &&
          wordCount(piece.text) <= 6
        ) {
          current.field = truncateTo(collapse(piece.text), MAX_LINE_TEXT);
          previousWasDegree = false;
        } else if (
          current !== null &&
          current.institution === null &&
          current.fallbackInstitution === null &&
          wordCount(piece.text) <= 8 &&
          !/[.!?]$/u.test(piece.text) &&
          !/\d/u.test(piece.text)
        ) {
          current.fallbackInstitution = truncateTo(collapse(piece.text), MAX_COMPANY_NAME);
          current.lines.push(piece);
          previousWasDegree = false;
        }
      }
    }
    if (hit !== null) {
      if (current !== null && !current.dated) {
        current.start = hit.start;
        current.end = hit.end;
        current.dated = true;
        current.lines.push(ln);
      } else pending = hit;
    }
  }

  const warnings: string[] = [];
  const items: Omit<ProfileEducation, 'id'>[] = [];
  for (const draft of drafts) {
    const institution = draft.institution ?? draft.fallbackInstitution;
    if (institution === null || institution === '') {
      warnings.push('education_entry_without_institution');
      continue;
    }
    let confidence: number = CONFIDENCE.high;
    if (draft.institution === null) confidence = CONFIDENCE.medium;
    else if (draft.degree === null || !draft.dated) confidence = CONFIDENCE.good;
    items.push({
      origin: 'extracted',
      confirmed: false,
      confidence,
      evidence: evidenceOfLines(draft.lines, cvAssetId, 3),
      institution,
      degree: draft.degree,
      field: draft.field,
      start: draft.start,
      end: draft.end,
    });
  }
  return { items: items.slice(0, MAX_PROFILE_EDUCATION), warnings };
}

// --- certifications ----------------------------------------------------------------------------

const CERTIFICATION_SEPARATOR = /\t|\s*\|\s*|\s+[–—-]\s+/gu;

export function extractCertifications(
  lines: readonly Ln[],
  cvAssetId: string | null,
): Omit<ProfileCertification, 'id'>[] {
  const items: Omit<ProfileCertification, 'id'>[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const ln = stripBullet(raw).ln;
    if (!hasLetter(ln.text) || ln.text.length > 200 || wordCount(ln.text) > 16) continue;
    const hit = dateIn(ln.text, 'start');
    const pieces = withoutDate(ln, hit).flatMap((part) => splitLn(part, CERTIFICATION_SEPARATOR));
    const namePiece = pieces[0];
    if (namePiece === undefined) continue;
    const name = truncateTo(collapse(namePiece.text), MAX_LINE_TEXT);
    const key = name.toLowerCase();
    if (name === '' || seen.has(key)) continue;
    seen.add(key);
    const issuerPiece = pieces[1];
    const issuer =
      issuerPiece === undefined
        ? null
        : collapse(issuerPiece.text.replace(/^(?:issued by|by|from)\s+/iu, ''));
    items.push({
      origin: 'extracted',
      confirmed: false,
      confidence: hit === null ? CONFIDENCE.good : CONFIDENCE.high,
      evidence: [evidenceAt(namePiece, cvAssetId)],
      name,
      issuer: issuer === null || issuer === '' ? null : truncateTo(issuer, MAX_COMPANY_NAME),
      date: hit?.start ?? hit?.end ?? null,
    });
    if (items.length >= MAX_PROFILE_CERTIFICATIONS) break;
  }
  return items;
}

// --- languages ---------------------------------------------------------------------------------

const LANGUAGE_SEPARATOR = /[,;|•·●▪\t]|\s{3,}|\s+and\s+/gu;
const LANGUAGE_SHAPE = /^(\p{L}[\p{L}'’]*(?: \p{L}[\p{L}'’]*){0,2})\s*(?:[(:：–—-]\s*(.+?)\)?)?$/u;
const PROFICIENCY =
  /^(?:native|mother tongue|first language|bilingual|fluent|proficient|professional|full professional|professional working|limited working|working|business|advanced|upper[- ]intermediate|intermediate|conversational|elementary|basic|beginner|[abc][12])(?:\s+(?:speaker|proficiency|level|knowledge|working proficiency))?$/iu;
const KNOWN_LANGUAGES: ReadonlySet<string> = new Set(
  (
    'afrikaans albanian amharic arabic armenian assamese azerbaijani bengali bangla bosnian bulgarian burmese ' +
    'cantonese catalan chinese croatian czech danish dari dutch english estonian farsi filipino finnish french ' +
    'georgian german greek gujarati hausa hebrew hindi hungarian icelandic igbo indonesian irish italian japanese ' +
    'kannada kazakh khmer konkani korean kurdish lao latvian lithuanian malay malayalam maltese mandarin marathi ' +
    'mongolian nepali norwegian odia oriya pashto persian polish portuguese punjabi romanian russian sanskrit ' +
    'serbian sindhi sinhala slovak slovenian somali spanish swahili swedish tagalog tamil telugu thai tibetan ' +
    'turkish ukrainian urdu uzbek vietnamese welsh yoruba zulu'
  ).split(' '),
);

/** True when any word of the text is the name of a spoken language. */
export function mentionsKnownLanguage(text: string): boolean {
  return (text.toLowerCase().match(/\p{L}+/gu) ?? []).some((word) => KNOWN_LANGUAGES.has(word));
}

export function extractLanguages(
  lines: readonly Ln[],
  cvAssetId: string | null,
): Omit<ProfileLanguage, 'id'>[] {
  const items: Omit<ProfileLanguage, 'id'>[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const ln = stripBullet(raw).ln;
    if (ln.text.length > 300) continue;
    for (const token of splitLn(ln, LANGUAGE_SEPARATOR)) {
      const last = items[items.length - 1];
      if (PROFICIENCY.test(token.text)) {
        // "English" on one line and "Native" on the next.
        if (last?.proficiency === null) last.proficiency = collapse(token.text).slice(0, MAX_SHORT_TEXT);
        continue;
      }
      const match = LANGUAGE_SHAPE.exec(token.text);
      const name = match?.[1];
      if (match === null || name === undefined) continue;
      const known = KNOWN_LANGUAGES.has(name.toLowerCase());
      // An unknown name that is a known skill ("Python" under "Languages") is not a spoken language.
      if (!known && (wordCount(name) > 2 || findSkills(name).length > 0)) continue;
      const key = name.toLowerCase();
      if (seen.has(key) || name.length > MAX_SHORT_TEXT) continue;
      seen.add(key);
      const proficiency = match[2] === undefined ? null : collapse(match[2]).slice(0, MAX_SHORT_TEXT);
      items.push({
        origin: 'extracted',
        confirmed: false,
        confidence: known ? CONFIDENCE.high : CONFIDENCE.medium,
        evidence: [evidenceAt(token, cvAssetId)],
        name,
        proficiency: proficiency === '' ? null : proficiency,
      });
      if (items.length >= MAX_PROFILE_LANGUAGES) return items;
    }
  }
  return items;
}
