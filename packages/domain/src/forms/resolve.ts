import type {
  AnswerRecord,
  Evidence,
  FieldOrigin,
  FormQuestion,
  Money,
  Preferences,
  ProfileData,
  QuestionOption,
  QuestionSemantic,
  QuestionUnit,
  QuestionValue,
  ResolvedAnswer,
  ReviewReason,
  Sensitivity,
} from '@jaa/contracts';

import { describeAnswerValue, describeMonths, isPreferenceGradeKey } from '../answers/describe';
import type { CompensationKey } from '../answers/lookup';
import { findAnswer, findCompensationAnswer, findRelocationAnswer, isAnswerExpired } from '../answers/lookup';
import { monthsToYears } from '../experience/format';
import { countryName, isCountryCode } from '../location/countries';
import { formatLocation } from '../location/match';
import { convertPeriod, toScaledNumber } from '../money/convert';
import { formatAmount, formatMoney } from '../money/format';
import { skillLabel } from '../skills/find';
import { truncate } from '../text/whitespace';

import { classifyQuestionLabel, CLASSIFY_CONFIDENT, labelSensitivity } from './classify';
import { draftLongAnswer } from './draft-long-answer';
import { questionFingerprint } from './fingerprint';
import { optionForNumber, optionForYesNo, optionMatching } from './options';

// Mirrors the contract caps (MAX_EXPLANATION_TEXT, MAX_ANSWER_VALUE_TEXT) so a result always validates.
const MAX_DETAIL = 500;
const MAX_VALUE_TEXT = 20_000;

/** The CV chosen for this application. */
export interface SelectedCvRef {
  cvAssetId: string;
  filename: string;
}

export interface ResolveContext {
  /** The APPROVED profile revision: its facts are what the candidate confirmed. */
  profile: ProfileData;
  /** The candidate's active answer records. */
  answers: readonly AnswerRecord[];
  preferences: Preferences;
  /** The job's market; a question without its own scope is read against it. */
  job: { country: string | null; city: string | null; currency: string | null };
  now: Date;
  /** The selected CV, or null/absent when none is selected. */
  cv?: SelectedCvRef | null;
}

type Resolved = Extract<ResolvedAnswer, { status: 'resolved' }>;
type Source = Resolved['source'];
type AnswerSemantic = Extract<QuestionSemantic, { type: 'answer' }>;

const SENSITIVE_DETAIL: Readonly<Record<Exclude<Sensitivity, 'none'>, string>> = {
  legal_declaration: 'A legal declaration must be confirmed by you for this specific application.',
  background_check: 'A background-check question must be answered by you for this specific application.',
  self_identification: 'Self-identification is always your own choice for each application.',
  work_authorization_attestation:
    'A work-authorization statement must be confirmed by you for this specific job. Your saved preference is used for search only.',
  sponsorship_attestation:
    'A sponsorship statement must be confirmed by you for this specific job. Your saved preference is used for search only.',
  terms: 'Terms must be accepted by you for this specific application.',
};

function review(
  question: FormQuestion,
  reason: ReviewReason,
  detail: string,
  suggestion: string | null = null,
): ResolvedAnswer {
  return {
    questionId: question.id,
    status: 'needs_review',
    reason,
    detail: truncate(detail, MAX_DETAIL),
    suggestion: suggestion === null ? null : truncate(suggestion, MAX_VALUE_TEXT),
  };
}

/** Nothing to send: a required question needs the candidate, an optional one is left out. */
function absent(
  question: FormQuestion,
  reason: ReviewReason,
  detail: string,
  suggestion: string | null = null,
): ResolvedAnswer {
  return question.required
    ? review(question, reason, detail, suggestion)
    : { questionId: question.id, status: 'omitted' };
}

type TimeUnit = NonNullable<QuestionUnit['timeUnit']>;

type Raw =
  | { kind: 'yesno'; value: boolean }
  /** `timeUnit`: the unit `value` is counted in, so an option band in another unit is not matched. */
  | { kind: 'number'; value: number; text: string; timeUnit?: TimeUnit }
  | { kind: 'text'; value: string }
  | { kind: 'date'; value: string };

type Shaped =
  /** `optionLabel`: the label of the option a select resolved to, i.e. what the employer will read. */
  | { ok: true; value: QuestionValue; optionLabel?: string }
  | { ok: false; reason: ReviewReason; detail: string };

function typeMismatch(expected: string): Shaped {
  return {
    ok: false,
    reason: 'unit_mismatch',
    detail: `The question expects ${expected}, which the saved answer cannot be turned into safely.`,
  };
}

const NOT_AN_OPTION: Shaped = {
  ok: false,
  reason: 'value_not_in_options',
  detail: 'The saved answer does not match exactly one of the offered options.',
};

/** Fits a known fact into the question's input type; a select must map to exactly one option. */
function shapeValue(question: FormQuestion, raw: Raw): Shaped {
  const options = question.options ?? [];
  // An option is chosen by what its label says. Its value is a code and is never matched as a
  // number, a "1"/"0" or a single letter (see options.ts).
  const select = (option: QuestionOption | null): Shaped => {
    if (option === null) return NOT_AN_OPTION;
    return {
      ok: true,
      value: question.type === 'multi_select' ? [option.value] : option.value,
      optionLabel: option.label,
    };
  };
  const text = (value: string): Shaped => {
    if (question.maxLength !== undefined && value.length > question.maxLength) {
      return {
        ok: false,
        reason: 'value_not_in_options',
        detail: `The saved answer is longer than the ${question.maxLength} characters this field allows.`,
      };
    }
    return { ok: true, value };
  };

  switch (question.type) {
    case 'boolean':
      return raw.kind === 'yesno' ? { ok: true, value: raw.value } : typeMismatch('a yes/no answer');
    case 'number':
      if (raw.kind === 'number') return { ok: true, value: raw.value };
      if (raw.kind === 'text' && /^-?\d+(\.\d+)?$/.test(raw.value.trim())) {
        return { ok: true, value: Number(raw.value.trim()) };
      }
      return typeMismatch('a number');
    case 'single_select':
    case 'multi_select':
      if (raw.kind === 'yesno') return select(optionForYesNo(options, raw.value));
      if (raw.kind === 'number') return select(optionForNumber(options, raw.value, raw.timeUnit));
      return select(optionMatching(options, [raw.value]));
    case 'date':
      return raw.kind === 'date' ? { ok: true, value: raw.value } : typeMismatch('a date');
    case 'text':
    case 'textarea':
      if (raw.kind === 'yesno') return text(raw.value ? 'Yes' : 'No');
      if (raw.kind === 'number') return text(raw.text);
      return text(raw.value);
    case 'file':
      return typeMismatch('a file');
  }
}

function resolved(
  question: FormQuestion,
  raw: Raw,
  display: string,
  source: Source,
  extra: { evidence?: Evidence[]; conversion?: string | null } = {},
): ResolvedAnswer {
  const shaped = shapeValue(question, raw);
  if (!shaped.ok) return review(question, shaped.reason, shaped.detail, display);
  const conversion = extra.conversion ?? null;
  // For a select the candidate must see the option that will be chosen, not only the saved fact.
  const shown =
    shaped.optionLabel === undefined ? display : `${display}; selects "${shaped.optionLabel}"`;
  return {
    questionId: question.id,
    status: 'resolved',
    value: shaped.value,
    display: truncate(shown, MAX_VALUE_TEXT),
    source,
    evidence: extra.evidence ?? [],
    conversion: conversion === null ? null : { description: truncate(conversion, MAX_DETAIL) },
  };
}

function countryText(code: string): string {
  return isCountryCode(code) ? countryName(code) : code;
}

// --- Rule 1: sensitive questions ---------------------------------------------------------------

function sensitive(
  question: FormQuestion,
  sensitivity: Exclude<Sensitivity, 'none'>,
  semantic: QuestionSemantic | undefined,
  ctx: ResolveContext,
): ResolvedAnswer {
  let suggestion: string | null = null;
  if (semantic?.type === 'answer' && isPreferenceGradeKey(semantic.key)) {
    // The saved preference may be SHOWN; it is never sent as the attestation.
    const country = semantic.scope?.country ?? ctx.job.country;
    const record = country === null ? null : findAnswer(ctx.answers, semantic.key, { country });
    if (record !== null && record.state === 'answered' && !isAnswerExpired(record, ctx.now)) {
      suggestion = `Your saved preference for ${countryText(record.scope.country)}: ${describeAnswerValue(record)}`;
    }
  }
  return review(question, 'sensitive_confirmation_required', SENSITIVE_DETAIL[sensitivity], suggestion);
}

// --- Rule 3: profile fields and the CV ---------------------------------------------------------

function resolveProfileField(
  question: FormQuestion,
  field: Extract<QuestionSemantic, { type: 'profile' }>['field'],
  ctx: ResolveContext,
): ResolvedAnswer {
  const { profile } = ctx;
  // "The confirmed profile value": what the candidate typed, or an extraction they confirmed. A
  // value that was only read from the CV and never confirmed is shown, never sent.
  const fromText = (
    value: string | null,
    meta: { origin: FieldOrigin; confirmed: boolean; evidence: Evidence[] } | null,
    path: string,
  ): ResolvedAnswer => {
    const text = value?.trim() ?? '';
    if (text === '' || meta === null) {
      return absent(question, 'profile_field_missing', 'Your approved profile has no value for this field.');
    }
    if (!meta.confirmed && meta.origin === 'extracted') {
      return absent(
        question,
        'profile_field_missing',
        'This value was read from your CV and you have not confirmed it yet. Confirm it in your profile or answer here.',
        text,
      );
    }
    return resolved(
      question,
      { kind: 'text', value: text },
      text,
      { profileField: path },
      { evidence: meta.evidence },
    );
  };

  switch (field) {
    case 'fullName':
      return fromText(profile.contact.fullName.value, profile.contact.fullName, 'contact.fullName');
    case 'email':
      return fromText(profile.contact.email.value, profile.contact.email, 'contact.email');
    case 'phone':
      return fromText(profile.contact.phone.value, profile.contact.phone, 'contact.phone');
    case 'headline':
      return fromText(profile.headline.value, profile.headline, 'headline');
    case 'summary':
      return fromText(profile.summary.value, profile.summary, 'summary');
    case 'location': {
      const location = profile.contact.location;
      return fromText(
        location.value === null ? null : formatLocation(location.value),
        location,
        'contact.location',
      );
    }
    case 'linkedin': {
      // A confirmed link wins over an unconfirmed one that happens to come first.
      const links = profile.contact.links.filter((l) => l.kind === 'linkedin');
      const link = links.find((l) => l.confirmed || l.origin !== 'extracted') ?? links[0] ?? null;
      return fromText(link?.url ?? null, link, 'contact.links.linkedin');
    }
  }
}

function resolveCvFile(question: FormQuestion, ctx: ResolveContext): ResolvedAnswer {
  const cv = ctx.cv ?? null;
  if (cv === null) return absent(question, 'cv_not_selected', 'No CV is selected for this application.');
  return {
    questionId: question.id,
    status: 'resolved',
    value: cv.filename,
    display: cv.filename,
    source: { cvAssetId: cv.cvAssetId },
    evidence: [],
    conversion: null,
  };
}

// --- Rule 4: saved answers ----------------------------------------------------------------------

/**
 * The checks every saved answer passes before its value is looked at, in the order of the spec:
 * missing, withheld, unknown, expired, reuse permission. Returns the outcome, or null to go on.
 */
function gate(
  question: FormQuestion,
  record: AnswerRecord | null,
  now: Date,
  what: string,
): ResolvedAnswer | null {
  if (record === null) return absent(question, 'missing_answer', `You have not saved ${what}.`);
  if (record.state === 'prefer_not_to_say') {
    // Withheld means withheld: nothing is derived, estimated or filled in.
    return absent(
      question,
      'withheld',
      `You chose not to share ${what}. Nothing is sent unless you answer it here.`,
    );
  }
  if (record.state === 'unknown' || record.value === null) {
    return absent(question, 'missing_answer', `You marked ${what} as not known yet.`);
  }
  const shown = describeAnswerValue(record);
  if (isAnswerExpired(record, now)) {
    return review(
      question,
      'answer_expired',
      `Your saved answer for ${what} has expired. Confirm or update it.`,
      shown,
    );
  }
  if (record.reusePermission !== 'always') {
    return review(
      question,
      'reuse_not_permitted',
      record.reusePermission === 'never'
        ? `You asked that ${what} is never reused automatically.`
        : `You asked to confirm ${what} each time.`,
      shown,
    );
  }
  return null;
}

function resolveRelocation(
  question: FormQuestion,
  semantic: AnswerSemantic,
  ctx: ResolveContext,
): ResolvedAnswer {
  const country = semantic.scope?.country ?? ctx.job.country;
  if (country === null) {
    return absent(question, 'missing_answer', 'The relocation destination of this job is not known.');
  }
  const city = semantic.scope?.country === undefined ? ctx.job.city : (semantic.scope.city ?? null);
  const place = city === null ? countryText(country) : `${city}, ${countryText(country)}`;
  const record = findRelocationAnswer(ctx.answers, { country, city });
  if (record === null && city !== null && findAnswer(ctx.answers, 'relocation', { country }) !== null) {
    // A "yes" for the country does not approve a city that was never listed.
    return absent(
      question,
      'missing_answer',
      `Relocation to ${place} is not explicitly approved: your saved answer covers ${countryText(country)} in general, not this city.`,
    );
  }
  const blocked = gate(question, record, ctx.now, `a relocation answer for ${place}`);
  if (blocked !== null) return blocked;
  if (record === null || record.value === null) {
    return absent(question, 'missing_answer', 'No relocation answer.');
  }

  const { answer, conditions } = record.value;
  switch (answer) {
    case 'conditional': {
      const stated = conditions === null || conditions.trim() === '' ? '' : `: ${conditions.trim()}`;
      return review(
        question,
        'condition_unmet',
        `Your relocation to ${place} depends on conditions${stated}. Decide for this job.`,
      );
    }
    case 'prefer_not_to_say':
      return absent(question, 'withheld', `You chose not to share a relocation answer for ${place}.`);
    case 'unknown':
      return absent(question, 'missing_answer', `You have not decided about relocating to ${place}.`);
    case 'yes':
    case 'no':
      return resolved(
        question,
        { kind: 'yesno', value: answer === 'yes' },
        `${answer === 'yes' ? 'Yes' : 'No'} (relocation to ${place})`,
        { answerId: record.id },
      );
  }
}

/** A month count in the question's time unit. Years are months / 12 rounded to one decimal. */
function monthsAnswer(
  question: FormQuestion,
  unit: QuestionUnit,
  months: number,
  answerId: string,
): ResolvedAnswer {
  const display = describeMonths(months);
  const years = monthsToYears(months);
  const yearsText = `${years} ${years === 1 ? 'year' : 'years'}`;
  switch (unit.timeUnit) {
    case 'years':
      return resolved(
        question,
        { kind: 'number', value: years, text: yearsText, timeUnit: 'years' },
        display,
        { answerId },
        {
          conversion:
            (months * 10) % 12 === 0 ? null : `${months} months is ${yearsText} when rounded to one decimal.`,
        },
      );
    case 'months':
      return resolved(
        question,
        { kind: 'number', value: months, text: `${months} months`, timeUnit: 'months' },
        display,
        { answerId },
      );
    case 'days':
    case 'weeks':
      return review(
        question,
        'unit_mismatch',
        `The question asks for ${unit.timeUnit}; experience is saved in months and is not converted to ${unit.timeUnit}.`,
        display,
      );
    case undefined:
      if (question.type === 'text' || question.type === 'textarea') {
        return resolved(question, { kind: 'text', value: display }, display, { answerId });
      }
      return review(
        question,
        'unit_mismatch',
        'The question does not say whether it wants years or months.',
        display,
      );
  }
}

function resolveNoticePeriod(
  question: FormQuestion,
  unit: QuestionUnit,
  ctx: ResolveContext,
): ResolvedAnswer {
  const record = findAnswer(ctx.answers, 'notice_period', {});
  const blocked = gate(question, record, ctx.now, 'your notice period');
  if (blocked !== null) return blocked;
  if (record === null || record.value === null) {
    return absent(question, 'missing_answer', 'No notice period.');
  }
  const { days } = record.value;
  const display = `${days} ${days === 1 ? 'day' : 'days'}`;
  const source = { answerId: record.id };
  const whole = (divisor: number, name: TimeUnit): ResolvedAnswer => {
    if (days % divisor !== 0) {
      return review(question, 'unit_mismatch', `${days} days is not a whole number of ${name}.`, display);
    }
    const count = days / divisor;
    return resolved(
      question,
      { kind: 'number', value: count, text: `${count} ${name}`, timeUnit: name },
      display,
      source,
      {
        conversion: divisor === 1 ? null : `${days} days counted as ${count} ${name} (${divisor} days each).`,
      },
    );
  };

  switch (unit.timeUnit) {
    case 'days':
      return whole(1, 'days');
    case 'weeks':
      return whole(7, 'weeks');
    case 'months':
      return whole(30, 'months');
    case 'years':
      return review(question, 'unit_mismatch', 'A notice period is not expressed in years.', display);
    case undefined:
      if (question.type === 'text' || question.type === 'textarea') {
        return resolved(question, { kind: 'text', value: display }, display, source);
      }
      return review(
        question,
        'unit_mismatch',
        'The question does not say which time unit it wants.',
        display,
      );
  }
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function resolveEarliestStart(question: FormQuestion, ctx: ResolveContext): ResolvedAnswer {
  const record = findAnswer(ctx.answers, 'earliest_start', {});
  const blocked = gate(question, record, ctx.now, 'your earliest start date');
  if (blocked !== null) return blocked;
  if (record === null || record.value === null) {
    return absent(question, 'missing_answer', 'No earliest start.');
  }
  const today = isoDate(ctx.now);

  if ('date' in record.value) {
    const { date } = record.value;
    if (date < today) {
      return review(
        question,
        'answer_expired',
        'Your saved earliest start date has passed. Update it.',
        date,
      );
    }
    return resolved(question, { kind: 'date', value: date }, date, { answerId: record.id });
  }

  const notice = findAnswer(ctx.answers, 'notice_period', {});
  if (
    notice === null ||
    notice.state !== 'answered' ||
    notice.value === null ||
    isAnswerExpired(notice, ctx.now)
  ) {
    return absent(
      question,
      'missing_answer',
      'Your earliest start is "after the notice period", but no current notice period is saved.',
    );
  }
  const { days } = notice.value;
  const start = isoDate(new Date(Date.parse(`${today}T00:00:00.000Z`) + days * 86_400_000));
  return resolved(
    question,
    { kind: 'date', value: start },
    `${start} (after the ${days}-day notice period)`,
    { answerId: record.id },
    { conversion: `${today} plus the ${days}-day notice period.` },
  );
}

/** The time word a pay band of that period carries ("per month"), so a band per year is not matched. */
const PERIOD_TIME_UNIT: Readonly<Record<Money['period'], TimeUnit | undefined>> = {
  hour: undefined,
  day: 'days',
  week: 'weeks',
  month: 'months',
  year: 'years',
};

function payWords(basis: Money['basis'], component: Money['component']): string {
  return `${basis} ${component === 'base' ? 'base pay' : 'total compensation'}`;
}

function resolveCompensation(
  question: FormQuestion,
  key: CompensationKey,
  semantic: AnswerSemantic,
  unit: QuestionUnit,
  ctx: ResolveContext,
): ResolvedAnswer {
  const kind = key === 'compensation.expected' ? 'expected' : 'current';
  const what = `your ${kind} compensation`;
  if (unit.kind !== undefined && unit.kind !== kind) {
    return review(
      question,
      'kind_mismatch',
      `The question is declared as ${kind} compensation but its unit says ${unit.kind}. Answer it yourself.`,
    );
  }
  const market = semantic.scope?.country ?? ctx.job.country;
  const found = findCompensationAnswer(ctx.answers, key, {
    country: market,
    currency: unit.currency ?? null,
  });
  const record = found?.record ?? null;
  const blocked = gate(question, record, ctx.now, what);
  if (blocked !== null) return blocked;
  if (found === null || record === null || record.value === null) {
    return absent(question, 'missing_answer', `You have not saved ${what}.`);
  }
  const { money, allowPeriodConversion } = record.value;
  const saved = formatMoney(money);

  if (unit.currency === undefined) {
    return review(
      question,
      'currency_mismatch',
      'The question does not state a currency. Currencies are never assumed or converted.',
      saved,
    );
  }
  if (unit.currency !== money.currency) {
    // No suggestion: a figure in another currency must not be copied by mistake.
    return review(
      question,
      'currency_mismatch',
      `The question asks for ${unit.currency}; your saved answer is in ${money.currency}. Currencies are never converted.`,
    );
  }
  if (!found.marketMatches) {
    const savedFor =
      record.scope.country === undefined ? 'another market' : countryText(record.scope.country);
    return review(
      question,
      'missing_answer',
      `Your saved ${kind} compensation is for ${savedFor}, not for this job's market. Save one for this market or answer here.`,
      saved,
    );
  }
  if (unit.basis === undefined || unit.component === undefined) {
    const gap =
      unit.basis === undefined
        ? 'whether the figure is gross or net'
        : 'whether it means base pay or total compensation';
    return review(question, 'basis_unspecified', `The question does not say ${gap}.`, saved);
  }
  if (unit.basis !== money.basis || unit.component !== money.component) {
    return review(
      question,
      'basis_mismatch',
      `The question asks for ${payWords(unit.basis, unit.component)}; your saved answer is ${payWords(money.basis, money.component)}.`,
      saved,
    );
  }
  if (unit.period === undefined) {
    return review(question, 'unit_mismatch', 'The question does not state a pay period.', saved);
  }

  let sent: Money = money;
  let conversion: string | null = null;
  if (unit.period !== money.period) {
    const converted = allowPeriodConversion ? convertPeriod(money, unit.period) : null;
    if (converted === null) {
      return review(
        question,
        'unit_mismatch',
        allowPeriodConversion
          ? `The question asks per ${unit.period}; your answer is per ${money.period}. Only month and year convert into each other.`
          : `The question asks per ${unit.period}; your answer is per ${money.period} and you have not allowed converting it.`,
        saved,
      );
    }
    sent = converted;
    const how = money.period === 'month' ? 'multiplied by 12' : 'divided by 12';
    conversion = `Derived from ${saved}: ${how} to get a figure per ${unit.period}.`;
  }

  const shown = formatMoney(sent);
  const scale = unit.scale ?? 'unit';
  const print = (amount: number): number => toScaledNumber(amount, scale);
  const source = { answerId: record.id };

  if (sent.type === 'range') {
    // A one-line text field is a single figure too: "15,000 - 18,000" fails the employer's
    // validation or is read as 15. Only a free-text area can carry a range as written.
    if (question.type === 'textarea') {
      const text = `${formatAmount(print(sent.min))} - ${formatAmount(print(sent.max))}`;
      return resolved(question, { kind: 'text', value: text }, shown, source, { conversion });
    }
    return review(
      question,
      'ambiguous_range',
      'Your saved answer is a range and the question wants a single figure. Choose the figure for this job.',
      shown,
    );
  }

  // The scale only changes the printed number: 1,800,000 asked in lakh is 18.
  const printed = print(sent.amount);
  const display = scale === 'unit' ? shown : `${shown} = ${formatAmount(printed)} ${scale}`;
  return resolved(
    question,
    { kind: 'number', value: printed, text: String(printed), timeUnit: PERIOD_TIME_UNIT[unit.period] },
    display,
    source,
    { conversion },
  );
}

function resolveCustom(question: FormQuestion, ctx: ResolveContext): ResolvedAnswer | null {
  const record = findAnswer(ctx.answers, 'custom', { fingerprint: questionFingerprint(question.label) });
  if (record === null) return null;
  const blocked = gate(question, record, ctx.now, 'an answer to this question');
  if (blocked !== null) return blocked;
  if (record.value === null) return null;
  // A custom answer is the saved answer to one specific FREE-TEXT question. A yes/no or a choice
  // on a question we do not understand is decided by the candidate each time.
  if (question.type !== 'text' && question.type !== 'textarea') {
    return review(
      question,
      'reuse_not_permitted',
      'A saved answer is reused only for free-text questions. Choose the answer for this application yourself.',
      record.value.text,
    );
  }
  return resolved(question, { kind: 'text', value: record.value.text }, record.value.text, {
    answerId: record.id,
  });
}

function resolveAnswerSemantic(
  question: FormQuestion,
  semantic: AnswerSemantic,
  unit: QuestionUnit,
  ctx: ResolveContext,
): ResolvedAnswer {
  switch (semantic.key) {
    case 'relocation':
      return resolveRelocation(question, semantic, ctx);
    case 'compensation.expected':
    case 'compensation.current':
      return resolveCompensation(question, semantic.key, semantic, unit, ctx);
    case 'notice_period':
      return resolveNoticePeriod(question, unit, ctx);
    case 'earliest_start':
      return resolveEarliestStart(question, ctx);
    case 'experience.total': {
      const record = findAnswer(ctx.answers, 'experience.total', {});
      const blocked = gate(question, record, ctx.now, 'your confirmed total experience');
      if (blocked !== null) return blocked;
      if (record === null || record.value === null) {
        return absent(question, 'missing_answer', 'No total experience.');
      }
      return monthsAnswer(question, unit, record.value.months, record.id);
    }
    case 'experience.skill': {
      const skillId = semantic.scope?.skillId;
      if (skillId === undefined) {
        return absent(question, 'unknown_semantics', 'The question does not say which skill it is about.');
      }
      // Only the record for this exact skill answers. Total experience never does.
      const record = findAnswer(ctx.answers, 'experience.skill', { skillId });
      const blocked = gate(question, record, ctx.now, `your experience with ${skillLabel(skillId)}`);
      if (blocked !== null) return blocked;
      if (record === null || record.value === null) {
        return absent(question, 'missing_answer', 'No skill experience.');
      }
      return monthsAnswer(question, unit, record.value.months, record.id);
    }
    case 'work_authorization':
      return sensitive(question, 'work_authorization_attestation', semantic, ctx);
    case 'sponsorship_required':
      return sensitive(question, 'sponsorship_attestation', semantic, ctx);
    case 'custom':
      return (
        resolveCustom(question, ctx) ??
        absent(question, 'missing_answer', 'You have not saved an answer to this question.')
      );
  }
}

// --- Rule 5: long answers -----------------------------------------------------------------------

function longAnswer(question: FormQuestion, ctx: ResolveContext): ResolvedAnswer {
  const draft = draftLongAnswer(question, ctx.profile);
  if (draft === null && !question.required) return { questionId: question.id, status: 'omitted' };
  return review(
    question,
    'long_answer_review',
    draft === null
      ? 'This free-text question needs your own answer.'
      : 'A draft built only from your confirmed profile. Review and edit it before it is used.',
    draft?.text ?? null,
  );
}

/** The sensitivity that applies to a question: declared, implied by its semantic, or read from its label. */
export function effectiveSensitivity(question: FormQuestion): Sensitivity {
  if (question.sensitivity !== 'none') return question.sensitivity;
  if (question.semantic?.type === 'answer') {
    if (question.semantic.key === 'work_authorization') return 'work_authorization_attestation';
    if (question.semantic.key === 'sponsorship_required') return 'sponsorship_attestation';
  }
  // The wording is read even when a semantic is declared: a declaration of `none` (or of a `custom`
  // or `notice_period` meaning) does not make "Do you require visa sponsorship?" or "I declare ..."
  // safe to answer from saved data. The stricter of the declared and the detected class applies.
  return labelSensitivity(question.label);
}

/** Sensitive questions always need a job-specific confirmation and are never saved for reuse. */
export function isSensitiveQuestion(question: FormQuestion): boolean {
  return effectiveSensitivity(question) !== 'none';
}

/**
 * Decides what, if anything, may be sent for one question (10-domain section 5, rules in order).
 * It never invents a value: every resolved answer points at the saved answer, profile field or CV
 * it came from, and anything doubtful becomes `needs_review` with the reason.
 */
export function resolveQuestion(question: FormQuestion, ctx: ResolveContext): ResolvedAnswer {
  // Rule 1: declared, implied by the semantic, or read from the wording.
  const sensitivity = effectiveSensitivity(question);
  if (sensitivity !== 'none') return sensitive(question, sensitivity, question.semantic, ctx);

  // Rule 2.
  let semantic = question.semantic;
  let unit: QuestionUnit = question.unit ?? {};
  if (semantic === undefined) {
    const guess = classifyQuestionLabel(question.label, question.type);
    if (guess.semantic !== null && guess.confidence >= CLASSIFY_CONFIDENT) {
      semantic = guess.semantic;
      unit = question.unit ?? guess.unit;
    } else {
      const custom = resolveCustom(question, ctx);
      if (custom !== null) return custom;
      if (question.type === 'textarea') return longAnswer(question, ctx);
      return absent(
        question,
        'unknown_semantics',
        'It is not clear what this question asks for. Answer it yourself.',
      );
    }
  }

  switch (semantic.type) {
    case 'profile':
      return resolveProfileField(question, semantic.field, ctx);
    case 'cv_file':
      return resolveCvFile(question, ctx);
    case 'answer':
      return resolveAnswerSemantic(question, semantic, unit, ctx);
  }
}

export interface FormResolution {
  /** One entry per question, in the form's order. */
  answers: ResolvedAnswer[];
  /** No REQUIRED question is unresolved. */
  ready: boolean;
  /** Questions that need review, required or not. */
  reviewCount: number;
  /** Required questions without a resolved answer (what blocks `ready`). */
  requiredReviewCount: number;
}

/** `ready` and the review counts for a set of questions and their current resolutions. */
export function summarizeResolution(
  questions: readonly FormQuestion[],
  answers: readonly ResolvedAnswer[],
): Omit<FormResolution, 'answers'> {
  const byId = new Map(answers.map((answer) => [answer.questionId, answer]));
  let reviewCount = 0;
  let requiredReviewCount = 0;
  for (const question of questions) {
    const answer = byId.get(question.id);
    if (answer?.status === 'needs_review') reviewCount += 1;
    // A required question with no resolution at all is not ready either.
    if (question.required && answer?.status !== 'resolved') requiredReviewCount += 1;
  }
  return { ready: requiredReviewCount === 0, reviewCount, requiredReviewCount };
}

export function resolveForm(
  form: { questions: readonly FormQuestion[] },
  ctx: ResolveContext,
): FormResolution {
  const answers = form.questions.map((question) => resolveQuestion(question, ctx));
  return { answers, ...summarizeResolution(form.questions, answers) };
}
