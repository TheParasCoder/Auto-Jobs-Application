import type { QuestionSemantic, QuestionType, QuestionUnit, Sensitivity } from '@jaa/contracts';

import { parseLocation } from '../location/parse';
import { isKnownCurrency } from '../money/currencies';
import { findSkills } from '../skills/find';
import { foldKey } from '../text/fold';

export interface LabelClassification {
  /** What the question asks for, when a pattern recognises it. */
  semantic: QuestionSemantic | null;
  /** Anything but `none` means the candidate must confirm it for this job. */
  sensitivity: Sensitivity;
  /** 0..1. Only a classification at or above `CLASSIFY_CONFIDENT` is acted on. */
  confidence: number;
  /** Units the label states (currency, period, gross/net, ...). Empty when it states none. */
  unit: QuestionUnit;
}

/** Below this a guessed meaning is ignored: a wrong guess would send the wrong fact. */
export const CLASSIFY_CONFIDENT = 0.8;

const SENSITIVE_PATTERNS: readonly (readonly [Sensitivity, RegExp])[] = [
  [
    'terms',
    /\b(terms and conditions|terms of (use|service)|privacy (policy|notice|statement)|i (agree|accept|consent)|consent to|data (processing|protection))\b/,
  ],
  [
    'self_identification',
    /\b(gender|sex|race|ethnic\w*|disabilit\w+|disabled|veteran|sexual orientation|religion|marital status|date of birth|dob|pronouns?|caste|age)\b/,
  ],
  [
    'background_check',
    /\b(background (check|screening|verification)|criminal|convict\w*|felony|misdemeanou?r|drug (test|screen\w*)|credit check)\b/,
  ],
  ['sponsorship_attestation', /\b(sponsor\w*|visa)\b/],
  [
    'work_authorization_attestation',
    /\b(authori[sz]ed to work|legally (authori[sz]ed|entitled|eligible|permitted|allowed)|right to work|work (permit|authori[sz]ation)|eligib\w+ to work|citizen\w*|nationality)\b/,
  ],
  [
    'legal_declaration',
    /\b(i (hereby )?(declare|certify|confirm|attest|acknowledge|understand)|declaration|true and (complete|accurate|correct)|non compete|conflict of interest)\b/,
  ],
];

const PERIOD_PATTERNS: readonly (readonly [NonNullable<QuestionUnit['period']>, RegExp])[] = [
  ['hour', /\b(hourly|per hour|an hour)\b/],
  ['day', /\b(daily|per day|a day)\b/],
  ['week', /\b(weekly|per week|a week)\b/],
  ['month', /\b(monthly|per month|a month|pm)\b/],
  ['year', /\b(annual|annually|yearly|per year|a year|per annum|pa|lpa)\b/],
];
const SCALE_PATTERNS: readonly (readonly [NonNullable<QuestionUnit['scale']>, RegExp])[] = [
  ['lakh', /\b(lakhs?|lacs?|lpa)\b/],
  ['crore', /\b(crores?|cr)\b/],
  ['million', /\b(millions?)\b/],
  ['thousand', /\b(thousands?)\b/],
];
const TIME_PATTERNS: readonly (readonly [NonNullable<QuestionUnit['timeUnit']>, RegExp])[] = [
  ['years', /\b(years?|yrs?)\b/],
  ['months', /\b(months?)\b/],
  ['weeks', /\b(weeks?)\b/],
  ['days', /\b(days?)\b/],
];

/** The single value whose pattern matches; undefined when none or more than one does (ambiguous). */
function only<T>(key: string, patterns: readonly (readonly [T, RegExp])[]): T | undefined {
  const hits = patterns.filter(([, pattern]) => pattern.test(key));
  return hits.length === 1 ? hits[0]?.[0] : undefined;
}

/** Units a label states. Nothing is assumed: a label that says "salary" alone yields no unit. */
export function parseUnitHints(label: string): QuestionUnit {
  const key = foldKey(label);
  const unit: QuestionUnit = {};

  const currencies = new Set((label.match(/\b[A-Z]{3}\b/g) ?? []).filter((code) => isKnownCurrency(code)));
  const [currency] = [...currencies];
  if (currencies.size === 1 && currency !== undefined) unit.currency = currency;

  const period = only(key, PERIOD_PATTERNS);
  if (period !== undefined) unit.period = period;
  const gross = /\b(gross|ctc)\b/.test(key);
  const net = /\b(net|take home|in hand)\b/.test(key);
  if (gross !== net) unit.basis = gross ? 'gross' : 'net';
  const base = /\b(base|basic|fixed)\b/.test(key);
  const total = /\b(total|ctc|package|ote)\b/.test(key);
  if (base !== total) unit.component = base ? 'base' : 'total';
  const scale = only(key, SCALE_PATTERNS);
  if (scale !== undefined) unit.scale = scale;
  const timeUnit = only(key, TIME_PATTERNS);
  if (timeUnit !== undefined) unit.timeUnit = timeUnit;
  return unit;
}

function relocationScope(label: string): { country?: string; city?: string } | undefined {
  const match = /relocat\w*\s+to\s+([^?.;(]+)/i.exec(label);
  if (match?.[1] === undefined) return undefined;
  const place = parseLocation(match[1]);
  if (place.country === null) return undefined;
  return place.city === null ? { country: place.country } : { country: place.country, city: place.city };
}

const PROFILE_OWNER = '(your |my |primary |personal |work |candidate |applicant )?';

function classifySemantic(
  label: string,
  key: string,
  type: QuestionType,
): { semantic: QuestionSemantic | null; confidence: number } {
  const none = (confidence = 0): { semantic: null; confidence: number } => ({ semantic: null, confidence });

  if (type === 'file') {
    return /\b(cv|resume|curriculum vitae)\b/.test(key)
      ? { semantic: { type: 'cv_file' }, confidence: 0.95 }
      : none();
  }

  if (/\bexperience\b/.test(key) && /\b(years?|yrs?|months?|how long|how many)\b/.test(key)) {
    const skills = findSkills(label);
    const [skill] = skills;
    if (skills.length === 1 && skill !== undefined) {
      return {
        semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: skill.skillId } },
        confidence: 0.85,
      };
    }
    // A skill we cannot name must never fall back to the total: only an explicit "total" qualifies.
    const total =
      /\b(total|overall)\b/.test(key) ||
      /^(how many |number of )?(years|yrs) of (professional |work |working )?experience( do you have)?$/.test(
        key,
      );
    if (skills.length === 0 && total) {
      return { semantic: { type: 'answer', key: 'experience.total' }, confidence: 0.85 };
    }
    return none(0.3);
  }

  if (/\brelocat\w*/.test(key)) {
    const scope = relocationScope(label);
    return {
      semantic:
        scope === undefined
          ? { type: 'answer', key: 'relocation' }
          : { type: 'answer', key: 'relocation', scope },
      confidence: 0.85,
    };
  }

  if (/\b(salary|compensation|ctc|remuneration|pay|package|wages?)\b/.test(key)) {
    const expected = /\b(expected|expectations?|desired|asking|target)\b/.test(key);
    const current = /\b(current|present|last drawn|existing)\b/.test(key);
    if (expected === current) return none(0.4);
    return {
      semantic: { type: 'answer', key: expected ? 'compensation.expected' : 'compensation.current' },
      confidence: 0.85,
    };
  }

  if (/\bnotice period\b/.test(key))
    return { semantic: { type: 'answer', key: 'notice_period' }, confidence: 0.85 };

  if (
    /\b(start date|when can you (start|join)|available to (start|join)|earliest (start|joining)|date of joining|joining date)\b/.test(
      key,
    )
  ) {
    return { semantic: { type: 'answer', key: 'earliest_start' }, confidence: 0.85 };
  }

  if (new RegExp(`^${PROFILE_OWNER}(full |legal )?name$`).test(key)) {
    return { semantic: { type: 'profile', field: 'fullName' }, confidence: 0.9 };
  }
  if (new RegExp(`^${PROFILE_OWNER}e ?mail\\b`).test(key)) {
    return { semantic: { type: 'profile', field: 'email' }, confidence: 0.9 };
  }
  if (new RegExp(`^${PROFILE_OWNER}(phone|mobile|telephone|contact number|cell)\\b`).test(key)) {
    return { semantic: { type: 'profile', field: 'phone' }, confidence: 0.9 };
  }
  if (/\blinkedin\b/.test(key)) return { semantic: { type: 'profile', field: 'linkedin' }, confidence: 0.9 };
  if (
    new RegExp(`^${PROFILE_OWNER}(current )?(location|city)( of residence)?$`).test(key) ||
    /^where are you (currently )?(based|located)$/.test(key)
  ) {
    return { semantic: { type: 'profile', field: 'location' }, confidence: 0.85 };
  }
  if (/^(professional |resume |cv )?headline$/.test(key)) {
    return { semantic: { type: 'profile', field: 'headline' }, confidence: 0.85 };
  }
  if (/^(professional |profile |career )?summary$/.test(key)) {
    return { semantic: { type: 'profile', field: 'summary' }, confidence: 0.85 };
  }
  return none();
}

/**
 * Deterministic patterns for forms that arrive without declared semantics. A sensitive class always
 * wins: a question that mentions a visa, a declaration or a protected characteristic is never
 * answered from saved data, whatever else its label looks like.
 */
export function classifyQuestionLabel(label: string, type: QuestionType): LabelClassification {
  const key = foldKey(label);
  const unit = parseUnitHints(label);
  for (const [sensitivity, pattern] of SENSITIVE_PATTERNS) {
    if (pattern.test(key)) return { semantic: null, sensitivity, confidence: 0.9, unit };
  }
  const { semantic, confidence } = classifySemantic(label, key, type);
  return { semantic, sensitivity: 'none', confidence, unit };
}
