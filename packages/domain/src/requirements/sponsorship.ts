import { normalizeWhitespace, truncate } from '../text/whitespace';

export interface SponsorshipStatement {
  /** Whether the posting says visa / work-permit sponsorship is offered. */
  available: boolean;
  /** The sentence that says so, for display next to the decision. */
  snippet: string;
}

const VISA_WORDS = String.raw`(?:(?:visa|work[\s-]?permit|work|employment|immigration|h-?1b)\s+)*`;

// "No" comes first: a posting that says both is treated as not offering sponsorship.
const UNAVAILABLE: readonly RegExp[] = [
  new RegExp(
    String.raw`\b(?:no|without|not\s+(?:offer(?:ing)?|provid(?:e|ing)|eligible\s+for))\s+${VISA_WORDS}sponsorship`,
    'i',
  ),
  /\bsponsorship\b[^.\n]{0,40}\b(?:(?:is|are|will)\s+not\b|(?:isn|won|can|aren)['’]t\b|cannot\b|not\s+(?:be\s+)?(?:available|provided|offered|possible)|unavailable)/i,
  /\b(?:unable|not\s+able|cannot|can\s?not|can['’]t|won['’]t|will\s+not|do(?:es)?\s+not|don['’]t|doesn['’]t|not\s+in\s+a\s+position)\b[^.\n]{0,40}\bsponsor(?:ship|ing|ed)?\b/i,
  /\bwithout\s+(?:the\s+)?(?:need|requirement)\s+(?:for|of)\b[^.\n]{0,40}\bsponsor/i,
  /\b(?:must|should)\s+(?:already\s+)?(?:have|hold|possess)\b[^.\n]{0,60}\b(?:right|authori[sz]ation|eligib\w+)\s+to\s+work\b[^.\n]{0,60}\bwithout\b[^.\n]{0,30}\bsponsor/i,
  /\bnot\s+(?:a\s+)?sponsor(?:ed|ing)?\b/i,
];

const AVAILABLE: readonly RegExp[] = [
  /\b(?:visa|work[\s-]?permit|employment\s+visa|residence\s+visa|h-?1b)\s+(?:sponsorship|support|assistance)\s+(?:is\s+|will\s+be\s+|can\s+be\s+)?(?:available|provided|offered|included)/i,
  /\bsponsorship\s+(?:is\s+|will\s+be\s+|can\s+be\s+)?(?:available|provided|offered)\b/i,
  /\b(?:we|company|employer)\s+(?:will|can|do(?:es)?|is\s+able\s+to|are\s+able\s+to)\s+(?:sponsor|provide\s+(?:visa\s+)?sponsorship)\b/i,
  /\b(?:we|company)\s+sponsors?\s+(?:work\s+|employment\s+)?(?:visas?|permits?)\b/i,
  /\b(?:employment|work|residence|residency)\s+visa\s+(?:is\s+|will\s+be\s+)?(?:provided|sponsored|included)\b/i,
  /\bvisa\s+(?:and\s+[\w\s]{1,30}\s+)?(?:provided|sponsored)\b/i,
  /\boffers?\s+(?:visa|work[\s-]?permit)\s+sponsorship\b/i,
];

function sentenceOf(text: string, index: number, length: number): string {
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('. '), before.lastIndexOf('! ')) + 1;
  const rest = text.slice(index + length);
  const ends = [rest.indexOf('\n'), rest.indexOf('. ')].filter((i) => i >= 0);
  const end = index + length + (ends.length > 0 ? Math.min(...ends) + 1 : rest.length);
  return truncate(normalizeWhitespace(text.slice(start, end)), 240);
}

/**
 * Finds what a posting says about visa / work-permit sponsorship. Returns null when it says
 * nothing: silence is not a "no". Used only for ranking and hard rules; it never answers a
 * sponsorship question on an application form.
 */
export function detectSponsorshipStatement(text: string): SponsorshipStatement | null {
  for (const [patterns, available] of [
    [UNAVAILABLE, false],
    [AVAILABLE, true],
  ] as const) {
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match !== null) return { available, snippet: sentenceOf(text, match.index, match[0].length) };
    }
  }
  return null;
}
