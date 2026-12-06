import type { EmploymentType, WorkMode } from '@jaa/contracts';

const HYBRID = /(?<![\p{L}\p{N}])hybrid(?![\p{L}\p{N}])/iu;
const NOT_REMOTE = /(?<![\p{L}\p{N}])(?:no|not|non)[\s-]+(?:a\s+|fully\s+)?remote/iu;
const ONSITE =
  /(?<![\p{L}\p{N}])(?:on[\s-]?site|in[\s-]office|in\s+the\s+office|office[\s-]based|work(?:ing)?\s+from\s+(?:the\s+)?office|wfo|on[\s-]premises?)(?![\p{L}\p{N}])/iu;
// "Remote" as a way of working. In running text the bare word is usually about something else
// ("remote sites", "remote support", "remote desktop"), so it needs one of these shapes there.
const REMOTE_PHRASE =
  /(?<![\p{L}\p{N}])(?:(?:fully|100%|completely|entirely|permanently)\s+remote|remote[\s-]first|remote[\s-]friendly|work(?:ing|s)?\s+remote(?:ly)?|work(?:ing)?[\s-]from[\s-]home|wfh|telecommut(?:e|ing)|work\s+from\s+anywhere|remote\s+(?:position|role|job|opportunity|work(?:ing)?|contract|team\s+member|within|from|in|across|anywhere)|(?:this|the)\s+(?:position|role|job)\s+is\s+remote|(?:position|role|job|location|workplace(?:\s+type)?|work\s+(?:mode|model|arrangement))\s*(?:type)?\s*[:=-]\s*remote)(?![\p{L}\p{N}])/iu;
const REMOTE_WORD = /(?<![\p{L}\p{N}])remote(?:ly)?(?![\p{L}\p{N}])/iu;
const SHORT_TEXT = 60;

/**
 * The work mode a text states, or null. Meant for a posting's location line or a short label, and
 * conservative on long descriptions: "hybrid" wins, an explicit "not remote" or an on-site phrase
 * means on-site, and the bare word "remote" only counts in a short text (a description that
 * mentions "remote sites" or "remote support" says nothing about where the job is done).
 */
export function detectWorkMode(text: string): WorkMode | null {
  if (HYBRID.test(text)) return 'hybrid';
  if (NOT_REMOTE.test(text)) return 'onsite';
  const remote = REMOTE_PHRASE.test(text) || (text.trim().length <= SHORT_TEXT && REMOTE_WORD.test(text));
  const onsite = ONSITE.test(text);
  if (remote && onsite) return 'hybrid';
  if (remote) return 'remote';
  if (onsite) return 'onsite';
  return null;
}

const B = String.raw`(?<![\p{L}\p{N}])`;
const E = String.raw`(?![\p{L}\p{N}])`;
const re = (source: string): RegExp => new RegExp(`${B}(?:${source})${E}`, 'iu');

// Checked in this order: the more specific arrangement wins ("full-time internship" is an internship).
const EMPLOYMENT_PATTERNS: readonly (readonly [EmploymentType, RegExp])[] = [
  ['internship', re(String.raw`internships?|intern|interns|industrial\s+trainee|summer\s+trainee`)],
  ['freelance', re(String.raw`freelance|freelancer|freelancing`)],
  [
    'temporary',
    re(
      String.raw`temporary|temp|seasonal|short[\s-]term\s+(?:role|position|assignment|cover)|maternity\s+cover`,
    ),
  ],
  [
    'contract',
    re(
      String.raw`contract(?:or)?(?:\s+(?:role|position|basis|job|duration|opportunity|to\s+hire|staff))|contract[\s-]to[\s-]hire|c2h|fixed[\s-]term|(?:\d{1,2}|six|twelve)[\s-]months?\s+contract|on\s+(?:a\s+)?contract|contractual|contract\s*[:(-]|(?:type|employment|engagement)\s*[:=-]\s*contract(?:or)?`,
    ),
  ],
  ['part_time', re(String.raw`part[\s-]?time`)],
  ['full_time', re(String.raw`full[\s-]?time|permanent|regular\s+employee`)],
];
const BARE_CONTRACT = re(String.raw`contract(?:or)?`);

/**
 * The employment type a text states, or null. Meant for a posting's type field or a short label;
 * on long text only unambiguous phrases count (the word "contract" alone in a description is
 * usually about vendor contracts).
 */
export function detectEmploymentType(text: string): EmploymentType | null {
  for (const [type, pattern] of EMPLOYMENT_PATTERNS) {
    if (pattern.test(text)) return type;
    // The patterns are ordered: a short label that is just "Contract" belongs before part/full time.
    if (type === 'contract' && text.trim().length <= SHORT_TEXT && BARE_CONTRACT.test(text))
      return 'contract';
  }
  return null;
}
