import type { QuestionSemantic, QuestionType, QuestionUnit, Sensitivity } from '@jaa/contracts';

import { parseLocations } from '../location/parse';
import { isKnownCurrency } from '../money/currencies';
import { findSkills, getSkill } from '../skills/find';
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

// Deliberately broad: a label that is wrongly taken for sensitive only costs the candidate one
// confirmation, while a missed attestation would be answered from saved data without one.
const SENSITIVE_PATTERNS: readonly (readonly [Sensitivity, RegExp])[] = [
  [
    'terms',
    /\b(terms and conditions|terms of (use|service)|privacy (policy|notice|statement)|i (agree|accept|consent)|consent to|data (processing|protection))\b/,
  ],
  [
    'self_identification',
    /\b(gender|sex|race|ethnic\w*|disabilit\w+|disabled|veteran|sexual orientation|religion|marital status|date of birth|dob|pronouns?|caste|age|health|medical\w*|pregnan\w*|illness\w*)\b/,
  ],
  [
    'background_check',
    /\b(background (check|screening|verification)|criminal|convict\w*|felony|misdemeanou?r|drug (test|screen\w*)|credit check|dismiss\w*|terminated|termination|disciplinary|fired|misconduct)\b/,
  ],
  ['sponsorship_attestation', /\b(sponsor\w*|visa)\b/],
  [
    'work_authorization_attestation',
    /\b(authori[sz]ed to work|legally (authori[sz]ed|entitled|eligible|permitted|allowed)|right to (live and )?work|work (permit|authori[sz]ation)|eligib\w+ to work|citizen\w*|nationality|nationals?|immigration|(residence|residency|resident) (permit|visa|status|card)|emirates id|iqama|green card|passport)\b/,
  ],
  [
    'legal_declaration',
    /\b(i (hereby )?(declare|certify|confirm|attest|acknowledge|understand)|declaration|true and (complete|accurate|correct)|non compete|conflict of interest|(are you|you are|is anyone|anyone|member of your family) related to|relatives?|family members?)\b/,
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

/** The sensitive class a label belongs to, or `none`. Read from the wording alone. */
export function labelSensitivity(label: string): Sensitivity {
  const key = foldKey(label);
  for (const [sensitivity, pattern] of SENSITIVE_PATTERNS) {
    if (pattern.test(key)) return sensitivity;
  }
  return 'none';
}

type Guess = { semantic: QuestionSemantic | null; confidence: number };

/** Not recognised (0), or recognised as something we must not answer on a guess (below the threshold). */
function unsure(confidence = 0): Guess {
  return { semantic: null, confidence };
}

function everyWordIn(key: string, allowed: ReadonlySet<string>): boolean {
  return key.split(' ').every((word) => word === '' || allowed.has(word));
}

// --- The CV upload ------------------------------------------------------------------------------

const CV_WORDS = /\b(cv|resume|curriculum vitae)\b/;
// Any other document in the label makes it a different upload (or several), and "not CV" says so outright.
const OTHER_DOCUMENT =
  /\b(passport|id|ids|identity|identification|certificates?|certifications?|letters?|transcripts?|photos?|photographs?|pictures?|portfolio|licen[cs]es?|visa|permit|degrees?|diplomas?|references?|payslips?|statements?|proofs?|forms?|not|other|except|instead|additional|supporting)\b/;

// --- Experience ---------------------------------------------------------------------------------

// Words that only frame a "how much experience" question. Anything else ("in sales", "managing
// people", "as a team lead") narrows it to a field we cannot name, and the total is not an answer.
const TOTAL_FILLER: ReadonlySet<string> = new Set(
  'how many much long number no of total overall years year yrs yr months month in experience exp professional work working career do you have your what is the please enter state indicate specify provide s to date'.split(
    ' ',
  ),
);
// Around a named skill a few more words say nothing new ("hands-on experience with / using ...").
const SKILL_FILLER: ReadonlySet<string> = new Set([
  ...TOTAL_FILLER,
  ...'with using hands on practical a an and technologies technology products tools'.split(' '),
]);

function classifyExperience(label: string, key: string): Guess {
  const skills = findSkills(label);
  const [skill] = skills;
  if (skills.length === 1 && skill !== undefined) {
    // Drop the skill's own words; what is left must be framing only, so that "experience fitting
    // windows and doors" or "Fortinet and Sophos experience" is not answered from one skill record.
    const rest = foldKey(label.split(skill.matched).join(' '));
    const known = getSkill(skill.skillId);
    // A practice ("IT support", "project management") is too broad to stand for one saved figure.
    if (known === undefined || known.category === 'practice' || !everyWordIn(rest, SKILL_FILLER)) {
      return unsure(0.5);
    }
    return {
      semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: skill.skillId } },
      confidence: 0.85,
    };
  }
  // A skill we cannot name must never fall back to the total: only an explicit "total", with
  // nothing but framing around it, qualifies.
  const total =
    /\b(total|overall)\b/.test(key) ||
    /^(how many |number of )?(years|yrs) of (professional |work |working )?experience( do you have)?$/.test(
      key,
    );
  if (skills.length === 0 && total && everyWordIn(key, TOTAL_FILLER)) {
    return { semantic: { type: 'answer', key: 'experience.total' }, confidence: 0.85 };
  }
  return unsure(0.3);
}

// --- Relocation ---------------------------------------------------------------------------------

// The question must ask whether the candidate WOULD relocate. A label that merely mentions
// relocation ("relocation assistance", "have you relocated before") asks something else.
const RELOCATION_ASK =
  /\b((willing|open|able|prepared|ready|happy|comfortable) to relocate|open to relocation|would you (be willing to |consider )?relocat(e|ing)|will you relocate|can you relocate|willingness to relocate)\b/;
const RELOCATION_OTHER_TOPIC =
  /\b(assist\w*|support|package|allowance|costs?|expenses?|reimburs\w*|bonus|benefits?|help|need|require\w*|before|previously|ever|already|past|outside|abroad|overseas|international\w*|anywhere|elsewhere|another|other|any|from|within|family|spouse|dependa?nts?|when|how soon|how long|notice|date|own)\b/;
// "relocate to the job location" names no place of its own: the job's location is meant.
const JOB_LOCATION_WORDS: ReadonlySet<string> = new Set(
  'the this our job role position office work location s of for site'.split(' '),
);

/**
 * The scope a relocation label states. `undefined`: no destination is named, the job's location is
 * meant. `null`: a destination is named but cannot be read as exactly one known place, so the
 * question must not be answered for some other place.
 */
function relocationScope(label: string): { country: string; city?: string } | undefined | null {
  const match = /relocat\w*\s+to\s+([^?.;(]+)/i.exec(label);
  if (match?.[1] === undefined) return undefined;
  const named = match[1].replace(/\s+(?:for|if|when|upon|on)\s+.*$/i, '').trim();
  if (named === '' || everyWordIn(foldKey(named), JOB_LOCATION_WORDS)) return undefined;
  if (/\b(or|and)\b|[/&]/i.test(named)) return null;
  const places = parseLocations(named);
  const [place] = places;
  if (places.length !== 1 || place === undefined || place.country === null) return null;
  return place.city === null ? { country: place.country } : { country: place.country, city: place.city };
}

function classifyRelocation(label: string, key: string): Guess {
  if (!RELOCATION_ASK.test(key) || RELOCATION_OTHER_TOPIC.test(key)) return unsure(0.4);
  const scope = relocationScope(label);
  if (scope === null) return unsure(0.4);
  return {
    semantic:
      scope === undefined
        ? { type: 'answer', key: 'relocation' }
        : { type: 'answer', key: 'relocation', scope },
    confidence: 0.85,
  };
}

// --- Compensation -------------------------------------------------------------------------------

// A pay word next to one of these is a different question: a bonus share, an offer to accept, a
// budget, a raise, a payslip.
const PAY_OTHER_TOPIC =
  /\b(bonus\w*|commission|incentives?|percent\w*|accept\w*|offer\w*|budget\w*|hike|increment|increase|raise|negotia\w*|breakdown|slips?|payslips?|proof|allowances?|variable|equity|stock|esops?|shares|previous|range for this|comfortable|agree\w*|aware|understand)\b/;

function classifyCompensation(label: string, key: string, type: QuestionType): Guess {
  // A figure is typed or picked; a yes/no about pay ("do you accept ...") is never the figure.
  if (type === 'boolean' || type === 'date' || label.includes('%') || PAY_OTHER_TOPIC.test(key)) {
    return unsure(0.4);
  }
  const expected = /\b(expected|expectations?|desired|asking|target)\b/.test(key);
  const current = /\b(current|present|last drawn|existing)\b/.test(key);
  if (expected === current) return unsure(0.4);
  return {
    semantic: { type: 'answer', key: expected ? 'compensation.expected' : 'compensation.current' },
    confidence: 0.85,
  };
}

// --- Profile fields -----------------------------------------------------------------------------

const PROFILE_OWNER = '(your |my |primary |personal |work |candidate |applicant )?';
// The contact details of somebody else are never the candidate's own.
const SOMEONE_ELSE =
  /\b(of your|referees?|references?|referr\w*|managers?|supervisors?|emergency|employers?|company|recruiter|spouse|partner|parents?|guardian|father|mother|friend|kin|colleague|alternate|alternative|secondary|other)\b/;

const whole = (pattern: string): RegExp => new RegExp(`^${PROFILE_OWNER}${pattern}$`);
const FULL_NAME = whole('(full |legal )?name');
const EMAIL = whole('e ?mail( address| id)?');
const PHONE = whole(
  '(phone|mobile|mobile phone|cell|cell phone|telephone|contact)( number| no)?( with country code| including country code)?',
);
const LINKEDIN = whole('linkedin( profile| url| link| profile url| profile link)?');
const LOCATION = whole('(current )?(location|city)( of residence)?');

function classifyProfileField(key: string): Guess {
  if (SOMEONE_ELSE.test(key)) return unsure();
  const field = (
    name: Extract<QuestionSemantic, { type: 'profile' }>['field'],
    confidence: number,
  ): Guess => ({
    semantic: { type: 'profile', field: name },
    confidence,
  });
  if (FULL_NAME.test(key)) return field('fullName', 0.9);
  if (EMAIL.test(key)) return field('email', 0.9);
  // "contact" alone is not a phone number.
  if (PHONE.test(key) && !/^(your |my )?contact$/.test(key)) return field('phone', 0.9);
  if (LINKEDIN.test(key)) return field('linkedin', 0.9);
  if (LOCATION.test(key) || /^where are you (currently )?(based|located)$/.test(key)) {
    return field('location', 0.85);
  }
  if (/^(professional |resume |cv )?headline$/.test(key)) return field('headline', 0.85);
  if (/^(professional |profile |career )?summary$/.test(key)) return field('summary', 0.85);
  return unsure();
}

function classifySemantic(label: string, key: string, type: QuestionType): Guess {
  if (type === 'file') {
    return CV_WORDS.test(key) && !OTHER_DOCUMENT.test(key)
      ? { semantic: { type: 'cv_file' }, confidence: 0.95 }
      : unsure();
  }

  if (/\bexperience\b/.test(key) && /\b(years?|yrs?|months?|how long|how many)\b/.test(key)) {
    return classifyExperience(label, key);
  }
  if (/\brelocat\w*/.test(key)) return classifyRelocation(label, key);
  if (/\b(salary|compensation|ctc|remuneration|pay|package|wages?)\b/.test(key)) {
    return classifyCompensation(label, key, type);
  }

  if (/^(what is )?(your )?notice period( in)?( days| weeks| months)?$/.test(key)) {
    return { semantic: { type: 'answer', key: 'notice_period' }, confidence: 0.85 };
  }

  if (
    /^(what is )?(your )?(earliest |expected |possible |available )*(start date|joining date|date of joining)$/.test(
      key,
    ) ||
    /^(when can you (start|join)|when are you available to (start|join))$/.test(key)
  ) {
    return { semantic: { type: 'answer', key: 'earliest_start' }, confidence: 0.85 };
  }

  return classifyProfileField(key);
}

/**
 * Deterministic patterns for forms that arrive without declared semantics. A sensitive class always
 * wins: a question that mentions a visa, a declaration or a protected characteristic is never
 * answered from saved data, whatever else its label looks like. A meaning is only returned with
 * confidence when the WHOLE label is that question: a label that merely mentions a keyword
 * ("relocation assistance", "email of your referee") is left to the candidate.
 */
export function classifyQuestionLabel(label: string, type: QuestionType): LabelClassification {
  const key = foldKey(label);
  const unit = parseUnitHints(label);
  const sensitivity = labelSensitivity(label);
  if (sensitivity !== 'none') return { semantic: null, sensitivity, confidence: 0.9, unit };
  const { semantic, confidence } = classifySemantic(label, key, type);
  return { semantic, sensitivity: 'none', confidence, unit };
}
