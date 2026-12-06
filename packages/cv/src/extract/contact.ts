import type { Evidence, Field, LocationValue, ProfileLink } from '@jaa/contracts';
import {
  MAX_COMPANY_NAME,
  MAX_EMAIL_LENGTH,
  MAX_LINE_TEXT,
  MAX_LOCATION_TEXT,
  MAX_PHONE_LENGTH,
  MAX_PROFILE_LINKS,
  MAX_URL_LENGTH,
} from '@jaa/contracts';
import { assessUrl, parseLocation, slugify } from '@jaa/domain';

import type { ExtractedDocument, TextLine } from '../types';

import { CONFIDENCE } from './confidence';
import type { Ln } from './lines';
import { collapse, evidenceAt, hasLetter, isAllCaps, lnOf, splitLn, sub, wordCount } from './lines';
import type { Sectioned } from './sections';
import { headingKindOf, sectionLines } from './sections';
import { looksLikeTitle } from './titles';

type LinkKind = ProfileLink['kind'];

export function emptyField<T>(): Field<T> {
  return { value: null, confidence: null, evidence: [], origin: 'extracted', confirmed: false };
}

export function extractedField<T>(value: T, confidence: number, evidence: Evidence[]): Field<T> {
  return { value, confidence, evidence, origin: 'extracted', confirmed: false };
}

const EMAIL = /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gu;
const URL_IN_TEXT =
  /\b(?:https?:\/\/|www\.)[^\s<>"'|]+|\b(?:[a-z]{2,3}\.)?(?:linkedin\.com\/(?:in|pub)\/|github\.com\/)[^\s<>"'|]+/giu;
const LABELLED_DOMAIN =
  /\b(?:portfolio|website|web ?site|homepage|blog|site|github|linkedin)\s*[:：]\s*((?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'|]*)?)/giu;
const PORTFOLIO_LABEL = /\b(?:portfolio|website|web ?site|homepage|blog|site)\s*[:：]?\s*$/iu;
const PHONE = /(?:\+|\b00)?\(?\d[\d\s().-]{5,}\d/gu;
const PHONE_LABEL =
  /\b(?:phone|telephone|tel|mobile|mob|cell|whatsapp|ph|contact(?:\s+(?:no|number))?)\s*[.:：#-]?\s*$/iu;
const YEAR_PAIR = /^\(?(?:19|20)\d{2}\)?\D+(?:19|20)\d{2}\)?$/u;
const LOCATION_LABEL = /^(?:location|address|based in|lives in|residence|city)\s*[:：-]?\s*/iu;

/** Replaces every match with spaces of the same length, so offsets into the text stay valid. */
function blank(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => ' '.repeat(match.length));
}

function maskContactTokens(text: string): string {
  return blank(blank(blank(text, EMAIL), URL_IN_TEXT), LABELLED_DOMAIN);
}

interface Found {
  ln: Ln;
  index: number;
  value: string;
}

function findEmail(lines: readonly Ln[]): Found | null {
  for (const ln of lines) {
    const match = new RegExp(EMAIL.source, 'u').exec(ln.text);
    if (match !== null && match[0].length <= MAX_EMAIL_LENGTH)
      return { ln, index: match.index, value: match[0] };
  }
  return null;
}

interface PhoneFound extends Found {
  strong: boolean;
}

function findPhone(lines: readonly Ln[], requireStrong: boolean): PhoneFound | null {
  let fallback: PhoneFound | null = null;
  for (const ln of lines) {
    const masked = maskContactTokens(ln.text);
    for (const match of masked.matchAll(PHONE)) {
      const value = collapse(match[0]);
      const digits = value.replace(/\D/gu, '').length;
      if (digits < 7 || digits > 15 || value.length > MAX_PHONE_LENGTH || YEAR_PAIR.test(value)) continue;
      const strong = value.startsWith('+') || PHONE_LABEL.test(masked.slice(0, match.index));
      const found: PhoneFound = { ln, index: match.index, value, strong };
      if (strong) return found;
      if (!requireStrong && digits >= 9) fallback ??= found;
    }
  }
  return fallback;
}

const NAME_SHAPE = /^\p{L}[\p{L}.'’-]*(?: \p{L}[\p{L}.'’-]*){1,4}$/u;
const NAME_PARTICLES: ReadonlySet<string> = new Set([
  'de',
  'del',
  'der',
  'da',
  'di',
  'la',
  'le',
  'van',
  'von',
  'bin',
  'binti',
  'al',
  'el',
  'dos',
  'e',
]);
const NOT_A_NAME =
  /\b(?:curriculum|vitae|resume|résumé|cv|dear|sir|madam|hiring|page|confidential|street|road|avenue|university|college|institute|limited|ltd|inc|llc|pvt|company|the|and|of|for|with|to|from|your|our|report|invoice|agreement|letter|notes?|minutes|meeting|agenda|chapter|introduction|contents)\b/iu;

function isUpperInitial(word: string): boolean {
  const first = word.charAt(0);
  return first.toUpperCase() === first && first.toLowerCase() !== first;
}

/** The text as a person's name, or null when it does not have the shape of one. */
function asName(text: string): string | null {
  const value = collapse(text);
  if (value.length < 3 || value.length > 60 || value.length > MAX_COMPANY_NAME) return null;
  if (!NAME_SHAPE.test(value) || NOT_A_NAME.test(value)) return null;
  const words = value.split(' ');
  if (!words.every((word) => isUpperInitial(word) || NAME_PARTICLES.has(word))) return null;
  if (headingKindOf(value) !== null || looksLikeTitle(value)) return null;
  const located = parseLocation(value);
  if (located.city !== null || located.country !== null) return null;
  if (!isAllCaps(value)) return value;
  // "ASHA VERMA" is typography, not spelling.
  return words.map((word) => word.charAt(0) + word.slice(1).toLowerCase()).join(' ');
}

function hostOf(url: string): string {
  const assessed = assessUrl(url);
  return assessed.ok ? assessed.hostname.toLowerCase() : '';
}

function linkKey(url: string): string {
  return url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//u, '')
    .replace(/^www\./u, '')
    .replace(/[/#?]+$/u, '');
}

function hostKind(host: string): LinkKind | null {
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return 'linkedin';
  if (host === 'github.com' || host.endsWith('.github.com')) return 'github';
  return null;
}

function withScheme(raw: string): string {
  return /^https?:\/\//iu.test(raw) ? raw : `https://${raw}`;
}

interface LinkCandidate {
  url: string;
  kind: LinkKind;
  confidence: number;
  evidence: Evidence[];
}

export interface ContactResult {
  fullName: Field<string>;
  email: Field<string>;
  phone: Field<string>;
  location: Field<LocationValue>;
  links: Omit<ProfileLink, 'id'>[];
  headline: Field<string>;
  warnings: string[];
}

const ZONE_PREAMBLE_LINES = 15;

export function extractContact(
  document: ExtractedDocument,
  sectioned: Sectioned,
  cvAssetId: string | null,
): ContactResult {
  const warnings: string[] = [];
  const structured = sectioned.knownHeadings > 0;
  const all = document.lines.map(lnOf);
  const preamble = sectioned.preamble.slice(0, structured ? ZONE_PREAMBLE_LINES : 6);
  const zone = [...preamble, ...sectionLines(sectioned, 'contact')];
  const zoneLines = new Set<TextLine>(zone.map((ln) => ln.src));

  // --- email -----------------------------------------------------------------------------------
  let email = emptyField<string>();
  const emailInZone = findEmail(zone);
  const emailAnywhere = emailInZone ?? findEmail(all);
  if (emailAnywhere !== null) {
    email = extractedField(emailAnywhere.value, emailInZone === null ? CONFIDENCE.good : CONFIDENCE.certain, [
      evidenceAt(emailAnywhere.ln, cvAssetId, emailAnywhere.index, emailAnywhere.value.length),
    ]);
  } else {
    const mailto = document.links.find((link) => /^mailto:/iu.test(link.url));
    const address = mailto?.url.replace(/^mailto:/iu, '').replace(/\?.*$/u, '') ?? '';
    if (new RegExp(`^${EMAIL.source}$`, 'u').test(address) && address.length <= MAX_EMAIL_LENGTH) {
      // Carried by a link annotation only: there is no line of text to quote.
      email = extractedField(address, CONFIDENCE.medium, []);
    } else warnings.push('email_not_found');
  }

  // --- phone -----------------------------------------------------------------------------------
  let phone = emptyField<string>();
  const phoneInZone = findPhone(zone, false);
  const phoneAnywhere = phoneInZone ?? findPhone(all, true);
  if (phoneAnywhere !== null) {
    const confidence =
      phoneInZone === null ? CONFIDENCE.medium : phoneAnywhere.strong ? CONFIDENCE.certain : CONFIDENCE.good;
    phone = extractedField(phoneAnywhere.value, confidence, [
      evidenceAt(phoneAnywhere.ln, cvAssetId, phoneAnywhere.index, phoneAnywhere.value.length),
    ]);
  } else warnings.push('phone_not_found');

  const contactSignal = email.value !== null || phone.value !== null;

  // --- name ------------------------------------------------------------------------------------
  let fullName = emptyField<string>();
  let nameLine: TextLine | null = null;
  const firstPage = document.lines.filter((line) => line.page === (document.lines[0]?.page ?? 1));
  const largest = firstPage.reduce((max, line) => Math.max(max, line.fontSize), 0);
  const isLargest = (line: TextLine): boolean =>
    largest > sectioned.bodyFontSize + 0.5 && line.fontSize >= largest - 0.01;
  const nameCandidates = preamble.slice(0, 8).filter((ln) => asName(ln.text) !== null);
  const preferred = nameCandidates.find((ln) => isLargest(ln.src)) ?? nameCandidates[0];
  if (structured && preferred !== undefined) {
    const first = preamble[0]?.src === preferred.src;
    const confidence = isLargest(preferred.src)
      ? CONFIDENCE.high
      : first
        ? CONFIDENCE.good
        : CONFIDENCE.medium;
    fullName = extractedField(asName(preferred.text) ?? '', confidence, [evidenceAt(preferred, cvAssetId)]);
    nameLine = preferred.src;
  } else if (structured) {
    // No preamble (the document opens with a heading): the name is still the largest line of page one.
    const top = firstPage.find((line) => isLargest(line) && asName(line.text) !== null);
    if (top !== undefined) {
      fullName = extractedField(asName(top.text) ?? '', CONFIDENCE.medium, [
        evidenceAt(lnOf(top), cvAssetId),
      ]);
      nameLine = top;
    }
  } else if (
    preferred !== undefined &&
    contactSignal &&
    isLargest(preferred.src) &&
    preamble.indexOf(preferred) < 3
  ) {
    // Without any recognised section only a name set apart by its size, next to contact details, counts.
    fullName = extractedField(asName(preferred.text) ?? '', CONFIDENCE.weak, [
      evidenceAt(preferred, cvAssetId),
    ]);
    nameLine = preferred.src;
  }
  if (fullName.value === null) warnings.push('name_not_found');

  // --- headline --------------------------------------------------------------------------------
  let headline = emptyField<string>();
  let headlineLine: TextLine | null = null;
  if (structured && nameLine !== null) {
    const at = preamble.findIndex((ln) => ln.src === nameLine);
    const next = at >= 0 ? preamble[at + 1] : undefined;
    if (next !== undefined) {
      const text = collapse(next.text);
      const plain = collapse(blank(maskContactTokens(next.text), PHONE));
      const located = parseLocation(text);
      const isPlace = located.city !== null || located.country !== null;
      if (
        plain === text &&
        hasLetter(text) &&
        text.length <= 100 &&
        wordCount(text) <= 12 &&
        text.length <= MAX_LINE_TEXT
      ) {
        if (looksLikeTitle(text) || !isPlace) {
          headline = extractedField(text, looksLikeTitle(text) ? CONFIDENCE.good : CONFIDENCE.medium, [
            evidenceAt(next, cvAssetId),
          ]);
          headlineLine = next.src;
        }
      }
    }
  }

  // --- location --------------------------------------------------------------------------------
  let location = emptyField<LocationValue>();
  if (structured) {
    let best: { ln: Ln; value: LocationValue; complete: boolean } | null = null;
    for (const ln of zone) {
      if (ln.src === nameLine || ln.src === headlineLine) continue;
      const masked = blank(maskContactTokens(ln.text), PHONE);
      const view: Ln = { text: masked, src: ln.src, offset: ln.offset };
      for (const part of splitLn(view, /[|•·\t]|\s{3,}/gu)) {
        const label = LOCATION_LABEL.exec(part.text);
        const segment = label === null ? part : sub(part, label[0].length);
        if (!hasLetter(segment.text) || segment.text.length > 80 || wordCount(segment.text) > 6) continue;
        if (segment.text.length > MAX_LOCATION_TEXT) continue;
        const value = parseLocation(segment.text);
        if (value.city === null && value.country === null) continue;
        const complete = value.city !== null && value.country !== null;
        if (best === null || (complete && !best.complete)) best = { ln: segment, value, complete };
      }
      if (best?.complete === true) break;
    }
    if (best !== null) {
      location = extractedField(best.value, best.complete ? CONFIDENCE.high : CONFIDENCE.medium, [
        evidenceAt(best.ln, cvAssetId, 0, best.ln.text.length),
      ]);
    } else warnings.push('location_not_found');
  }

  // --- links -----------------------------------------------------------------------------------
  const candidates = new Map<string, LinkCandidate>();
  const offer = (raw: string, ln: Ln | null, index: number, labelled: boolean): void => {
    const cleaned = raw.replace(/[.,;:!?)\]}>'"]+$/u, '');
    const url = withScheme(cleaned);
    if (url.length > MAX_URL_LENGTH || !assessUrl(url).ok) return;
    const inZone = ln !== null && zoneLines.has(ln.src);
    const byHost = hostKind(hostOf(url));
    // Outside the contact block only unmistakably personal links count; a URL in a role description
    // is usually the employer's.
    if (byHost === null && !inZone) return;
    const before = ln === null ? '' : ln.text.slice(0, index);
    const kind: LinkKind =
      byHost ?? (labelled || PORTFOLIO_LABEL.test(before) || inZone ? 'portfolio' : 'other');
    const confidence = ln === null ? CONFIDENCE.medium : inZone ? CONFIDENCE.certain : CONFIDENCE.medium;
    const key = linkKey(url);
    const evidence = ln === null ? [] : [evidenceAt(ln, cvAssetId, index, cleaned.length)];
    const have = candidates.get(key);
    if (have === undefined) candidates.set(key, { url, kind, confidence, evidence });
    else if (confidence > have.confidence) candidates.set(key, { url: have.url, kind, confidence, evidence });
  };
  if (structured) {
    for (const ln of all) {
      for (const match of ln.text.matchAll(URL_IN_TEXT)) offer(match[0], ln, match.index, false);
      for (const match of ln.text.matchAll(LABELLED_DOMAIN)) {
        const domain = match[1];
        if (domain !== undefined) offer(domain, ln, match.index + match[0].length - domain.length, true);
      }
    }
    for (const link of document.links) {
      if (!/^https?:\/\//iu.test(link.url)) continue;
      const needle = link.text.trim() === '' ? link.url : link.text.trim();
      const home =
        all.find((ln) => ln.text.includes(needle)) ?? all.find((ln) => ln.text.includes(link.url)) ?? null;
      offer(link.url, home, home === null ? 0 : Math.max(0, home.text.indexOf(needle)), false);
    }
  }
  const links = [...candidates.values()].slice(0, MAX_PROFILE_LINKS).map((candidate) => ({
    kind: candidate.kind,
    url: candidate.url,
    origin: 'extracted' as const,
    confirmed: false,
    confidence: candidate.confidence,
    evidence: candidate.evidence,
  }));

  return { fullName, email, phone, location, links, headline, warnings };
}

export function linkIdKey(url: string): string {
  return slugify(linkKey(url), 80);
}
