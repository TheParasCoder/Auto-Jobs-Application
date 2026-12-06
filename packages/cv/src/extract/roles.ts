import type { ProfileRole } from '@jaa/contracts';
import {
  MAX_COMPANY_NAME,
  MAX_JOB_TITLE,
  MAX_LOCATION_TEXT,
  MAX_PROFILE_ROLES,
  MAX_ROLE_DESCRIPTION,
  MAX_ROLE_SKILLS,
} from '@jaa/contracts';
import type { DateRange } from '@jaa/domain';
import { findSkillIds, isRemoteText, parseDateRange, parseLocation } from '@jaa/domain';

import { CONFIDENCE, clampConfidence } from './confidence';
import type { Ln } from './lines';
import {
  collapse,
  evidenceOfLines,
  hasLetter,
  splitLn,
  stripBullet,
  sub,
  trimLn,
  truncateTo,
  wordCount,
} from './lines';
import { looksLikeTitle, stripTitleNote } from './titles';

export interface ExtractedRole {
  role: Omit<ProfileRole, 'id'>;
  /** The title line and the description lines: where the skills of this role are looked for. */
  textLines: Ln[];
  /**
   * True when the start or the end was printed as a year without a month ("2024 - 2025"). The role
   * then carries January and December as placeholders, which may overstate it by up to 22 months, so
   * it must not be counted in the experience suggestion.
   */
  yearOnly: boolean;
}

/** Lines of one role that are searched for skills: enough for any real role, bounded for a hostile one. */
const MAX_ROLE_TEXT_LINES = 200;

interface Item {
  /** The line without its list marker. */
  ln: Ln;
  bullet: boolean;
  /** PDF only: set further right than the entry headers of the section. */
  indented: boolean;
  date: DateRange | null;
  headerish: boolean;
}

const PIECE_SEPARATOR = /\t|\s*[|•·]\s*|\s+[–—-]\s+|\s+(?:at|@)\s+/gu;
const EDGE_LEADING = /^[\s|,;:–—-]*\)?[\s|,;:–—-]*/u;
const EDGE_TRAILING = /[\s|,;:–—-]*\(?[\s|,;:–—-]*$/u;
const COMPANY_SUFFIX =
  /\b(?:inc|ltd|llc|llp|plc|gmbh|corp|co|pvt|limited|group|solutions|technologies|systems|services|labs|consulting|partners)\.?$/iu;
const PLACE_SHAPE = /^\p{Lu}[\p{L}.'-]*(?: \p{Lu}[\p{L}.'-]*){0,2}$/u;

function isHeaderish(text: string): boolean {
  return hasLetter(text) && text.length <= 100 && wordCount(text) <= 12 && !/[.!?;]$/u.test(text);
}

function isPlace(text: string): boolean {
  if (isRemoteText(text) && wordCount(text) <= 3) return true;
  const value = parseLocation(text);
  return value.city !== null || value.country !== null;
}

function toItems(lines: readonly Ln[], isPdf: boolean): Item[] {
  const minX = new Map<number, number>();
  for (const ln of lines) minX.set(ln.src.page, Math.min(minX.get(ln.src.page) ?? Infinity, ln.src.x));
  return lines.map((raw) => {
    const { ln, bullet } = stripBullet(raw);
    const date = parseDateRange(ln.text);
    const indented = isPdf && raw.offset === 0 && raw.src.x > (minX.get(raw.src.page) ?? 0) + 6;
    return { ln, bullet, indented, date, headerish: isHeaderish(ln.text) };
  });
}

/** The parts of a line around its date range, cut at the usual separators. */
function piecesAround(item: Item): Ln[] {
  if (item.date === null) return splitLn(item.ln, PIECE_SEPARATOR);
  const before = trimLn(sub(item.ln, 0, item.date.index), EDGE_LEADING, EDGE_TRAILING);
  const after = trimLn(sub(item.ln, item.date.index + item.date.matched.length), EDGE_LEADING, EDGE_TRAILING);
  return [before, after]
    .filter((part) => hasLetter(part.text))
    .flatMap((part) => splitLn(part, PIECE_SEPARATOR));
}

interface EmployerSplit {
  employer: string | null;
  location: string | null;
}

/** "Acme Networks, Bengaluru" → employer and place; "Acme, Inc." stays an employer. */
function splitEmployer(text: string): EmployerSplit {
  const segments = text.split(/\s*,\s*/u).filter((segment) => segment !== '');
  for (let k = 0; k < segments.length; k += 1) {
    const head = segments[k];
    if (head === undefined || !isPlace(head)) continue;
    const employer = segments.slice(0, k).join(', ');
    return { employer: employer === '' ? null : employer, location: segments.slice(k).join(', ') };
  }
  const last = segments[segments.length - 1];
  if (segments.length === 2 && last !== undefined && PLACE_SHAPE.test(last) && !COMPANY_SUFFIX.test(last)) {
    return { employer: segments[0] ?? null, location: last };
  }
  return { employer: text, location: null };
}

function isAnchor(item: Item): boolean {
  if (item.date === null || item.bullet || item.ln.text.length > 200) return false;
  const rest = item.ln.text.replace(item.date.matched, ' ');
  return wordCount(rest) <= 12 && !/[.!?]$/u.test(item.ln.text);
}

function canHead(item: Item | undefined): item is Item {
  return item !== undefined && item.headerish && !item.bullet && !item.indented && item.date === null;
}

/** Joins the lines of a description: a wrapped line continues the one before it, a new point starts a new line. */
function describe(items: readonly Item[]): string | null {
  // Pieces and the separators between them are collected and joined once. Only the piece before is
  // ever looked at, and reading stops when the description is full: the cost is linear in what is
  // kept, however many lines the section has.
  const parts: string[] = [];
  let length = 0;
  let previous: string | undefined;
  // Where points carry a list marker, a line without one can only be the wrapped rest of a point.
  const marked = items.some((item) => item.bullet);
  for (const item of items) {
    if (length >= MAX_ROLE_DESCRIPTION) break;
    const text = collapse(item.ln.text);
    if (text === '') continue;
    const continues =
      previous !== undefined &&
      !item.bullet &&
      (marked || (!/[.!?:;]$/u.test(previous) && /^[\p{Ll}\d(]/u.test(text)));
    if (previous !== undefined) parts.push(continues ? ' ' : '\n');
    parts.push(text);
    length += text.length + 1;
    previous = text;
  }
  if (parts.length === 0) return null;
  return truncateTo(parts.join(''), MAX_ROLE_DESCRIPTION);
}

interface Header {
  first: number;
  last: number;
  anchor: number | null;
  pieces: Ln[];
}

function buildRole(
  header: Header,
  items: readonly Item[],
  bodyEnd: number,
  cvAssetId: string | null,
): ExtractedRole | null {
  const pieces = header.pieces;
  let titleAt = pieces.findIndex((piece) => looksLikeTitle(piece.text));
  const titled = titleAt >= 0;
  if (titleAt < 0) titleAt = pieces.findIndex((piece) => piece.src.bold);
  if (titleAt < 0) titleAt = 0;
  const titlePiece = pieces[titleAt];
  if (titlePiece === undefined) return null;
  const others = pieces.filter((_, i) => i !== titleAt);

  let titleText = titlePiece.text;
  let employer: string | null = null;
  let location: string | null = null;
  const first = others[0];
  if (first === undefined) {
    const comma = titleText.indexOf(', ');
    if (comma > 0) {
      const tail = splitEmployer(titleText.slice(comma + 2).trim());
      titleText = titleText.slice(0, comma);
      employer = tail.employer;
      location = tail.location;
    }
  } else {
    const split = splitEmployer(first.text);
    employer = split.employer;
    location = split.location;
    const second = others[1];
    if (location === null && second !== undefined && isPlace(second.text)) location = second.text;
  }

  const title = truncateTo(stripTitleNote(collapse(titleText)), MAX_JOB_TITLE);
  if (title === '') return null;
  const anchor = header.anchor === null ? undefined : items[header.anchor];
  const date = anchor?.date ?? null;
  const body = items.slice(header.last + 1, bodyEnd);
  const description = describe(body);
  const textLines = [titlePiece, ...body.slice(0, MAX_ROLE_TEXT_LINES).map((item) => item.ln)];
  const skills = findSkillIds([title, description ?? ''].join('\n')).slice(0, MAX_ROLE_SKILLS);

  let confidence: number = date === null ? CONFIDENCE.weak : CONFIDENCE.high;
  if (date !== null) {
    if (employer === null) confidence -= 0.15;
    if (!titled) confidence -= 0.1;
    if (date.startPrecision === 'year') confidence -= 0.1;
  }
  const yearOnly = date !== null && (date.startPrecision === 'year' || date.endPrecision === 'year');

  const evidenceLines = [titlePiece, ...(anchor === undefined ? [] : [anchor.ln]), ...others];
  return {
    role: {
      origin: 'extracted',
      confirmed: false,
      confidence: clampConfidence(Math.max(confidence, CONFIDENCE.weak)),
      evidence: evidenceOfLines(evidenceLines, cvAssetId, 3),
      title,
      employer: employer === null ? null : truncateTo(collapse(employer), MAX_COMPANY_NAME),
      location: location === null ? null : truncateTo(collapse(location), MAX_LOCATION_TEXT),
      start: date?.start ?? null,
      end: date?.end ?? null,
      description,
      skills,
    },
    textLines,
    yearOnly,
  };
}

/**
 * Reads the roles of the experience section. A line with a date range anchors a role; the title and
 * the employer are the other parts of that line and the short lines directly around it; everything up
 * to the next role is the description.
 */
export function extractRoles(
  lines: readonly Ln[],
  isPdf: boolean,
  cvAssetId: string | null,
): { roles: ExtractedRole[]; warnings: string[] } {
  const warnings: string[] = [];
  const items = toItems(lines, isPdf);
  const headers: Header[] = [];
  let consumed = -1;

  items.forEach((item, at) => {
    if (!isAnchor(item)) return;
    const own = piecesAround(item);
    let first = at;
    let last = at;
    const before: Ln[] = [];
    const maxBefore = own.length === 0 ? 2 : 1;
    for (let i = at - 1; i > consumed && i >= at - maxBefore; i -= 1) {
      const candidate = items[i];
      if (!canHead(candidate)) break;
      before.unshift(...splitLn(candidate.ln, PIECE_SEPARATOR));
      first = i;
    }
    const pieces = [...before, ...own];
    const maxAfter = pieces.length === 0 ? 2 : 1;
    for (let i = at + 1; i <= at + maxAfter && pieces.length < 2; i += 1) {
      const candidate = items[i];
      if (!canHead(candidate)) break;
      pieces.push(...splitLn(candidate.ln, PIECE_SEPARATOR));
      last = i;
    }
    if (pieces.length === 0) return;
    headers.push({ first, last, anchor: at, pieces });
    consumed = last;
  });

  if (headers.length === 0 && items.length > 0) {
    // No date anywhere: keep the lines that are clearly titles, with nothing claimed about dates.
    warnings.push('roles_without_dates');
    items.forEach((item, at) => {
      if (at <= consumed || !canHead(item) || !looksLikeTitle(item.ln.text)) return;
      const pieces = splitLn(item.ln, PIECE_SEPARATOR);
      let last = at;
      const next = items[at + 1];
      if (pieces.length < 2 && canHead(next) && !looksLikeTitle(next.ln.text)) {
        pieces.push(...splitLn(next.ln, PIECE_SEPARATOR));
        last = at + 1;
      }
      headers.push({ first: at, last, anchor: null, pieces });
      consumed = last;
    });
  }

  const roles: ExtractedRole[] = [];
  for (const [i, header] of headers.entries()) {
    // A profile holds at most MAX_PROFILE_ROLES: nothing is built that would be thrown away.
    if (roles.length >= MAX_PROFILE_ROLES) {
      warnings.push('roles_truncated');
      break;
    }
    const bodyEnd = headers[i + 1]?.first ?? items.length;
    const role = buildRole(header, items, bodyEnd, cvAssetId);
    if (role !== null) roles.push(role);
  }
  if (roles.some((role) => role.yearOnly)) warnings.push('year_only_dates');
  return { roles, warnings };
}
