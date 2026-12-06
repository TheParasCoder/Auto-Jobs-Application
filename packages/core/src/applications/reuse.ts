// "Also save this answer for future applications": turns a value the candidate typed into one
// question of one form into a verified answer record. Only where the question says exactly what it
// asks for; anything vaguer is refused instead of being stored under a guessed meaning.
import type {
  AnswerInput,
  FormQuestion,
  QuestionSemantic,
  QuestionUnit,
  QuestionValue,
  ReusePermission,
} from '@jaa/contracts';
import {
  CLASSIFY_CONFIDENT,
  classifyQuestionLabel,
  fromScaledNumber,
  isSensitiveQuestion,
  questionFingerprint,
} from '@jaa/domain';
import { AppError } from '@jaa/platform';

/** The market of the job the question belongs to; a question without its own scope is read against it. */
export interface ReuseJob {
  country: string | null;
  city: string | null;
}

export function notReusable(reason: string, message: string): AppError {
  return new AppError('validation_failed', message, {
    details: { part: 'body', reason, issues: [{ path: 'saveForReuse', code: reason, message }] },
  });
}

const VAGUE =
  'This question does not say precisely enough what it asks for, so the answer cannot be saved for reuse. It is used for this application only when you leave that option off.';

function vague(): AppError {
  return notReusable('not_reusable', VAGUE);
}

/** The meaning the resolver would give the question: declared, or read from the label with confidence. */
function meaningOf(question: FormQuestion): { semantic: QuestionSemantic | null; unit: QuestionUnit } {
  if (question.semantic !== undefined) return { semantic: question.semantic, unit: question.unit ?? {} };
  const guess = classifyQuestionLabel(question.label, question.type);
  if (guess.semantic !== null && guess.confidence >= CLASSIFY_CONFIDENT) {
    return { semantic: guess.semantic, unit: question.unit ?? guess.unit };
  }
  return { semantic: null, unit: question.unit ?? {} };
}

function readYesNo(question: FormQuestion, value: QuestionValue): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return null;
  const option = question.options?.find((candidate) => candidate.value === value);
  const words = [value, option?.label ?? ''].map((word) => word.trim().toLowerCase());
  if (words.includes('yes')) return true;
  if (words.includes('no')) return false;
  return null;
}

function wholeNumber(value: number): number | null {
  const rounded = Math.round(value);
  return Number.isFinite(value) && value >= 0 && Math.abs(value - rounded) < 1e-9 ? rounded : null;
}

/** A count in the question's time unit as months (years x 12, rounded to a whole month). */
function toMonths(value: QuestionValue, unit: QuestionUnit): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (unit.timeUnit === 'years') return Math.round(value * 12);
  if (unit.timeUnit === 'months') return wholeNumber(value);
  return null;
}

function toDays(value: QuestionValue, unit: QuestionUnit): number | null {
  if (typeof value !== 'number') return null;
  const count = wholeNumber(value);
  if (count === null) return null;
  if (unit.timeUnit === 'days') return count;
  if (unit.timeUnit === 'weeks') return count * 7;
  if (unit.timeUnit === 'months') return count * 30;
  return null;
}

function customAnswer(question: FormQuestion, value: QuestionValue): { text: string } {
  if ((question.type !== 'text' && question.type !== 'textarea') || typeof value !== 'string') throw vague();
  return { text: value };
}

/**
 * The answer record to save for a candidate's own value, or a `validation_failed` refusal.
 * Sensitive questions are refused outright: a declaration, attestation or self-identification is
 * confirmed for one job and is never stored for reuse.
 */
export function reusableAnswerInput(
  question: FormQuestion,
  value: QuestionValue,
  job: ReuseJob,
  reusePermission: ReusePermission,
): AnswerInput {
  if (isSensitiveQuestion(question)) {
    throw notReusable(
      'sensitive_not_reusable',
      'Declarations, attestations and self-identification are confirmed for each application and are never saved for reuse.',
    );
  }
  const base = { state: 'answered' as const, reusePermission, expiresAt: null };
  const { semantic, unit } = meaningOf(question);
  if (semantic === null) {
    return {
      ...base,
      key: 'custom',
      scope: { fingerprint: questionFingerprint(question.label) },
      value: customAnswer(question, value),
    };
  }
  if (semantic.type === 'profile') {
    throw notReusable(
      'profile_field',
      'This is part of your profile. Change it there to use it in other applications.',
    );
  }
  if (semantic.type === 'cv_file') {
    throw notReusable('cv_file', 'A CV is chosen by selecting it, not by saving an answer.');
  }

  switch (semantic.key) {
    case 'relocation': {
      const answer = readYesNo(question, value);
      const country = semantic.scope?.country ?? job.country;
      if (answer === null || country === null) throw vague();
      const city = semantic.scope?.country === undefined ? job.city : (semantic.scope.city ?? null);
      return {
        ...base,
        key: 'relocation',
        scope: city === null ? { country } : { country, city },
        value: { answer: answer ? 'yes' : 'no', conditions: null },
      };
    }
    case 'compensation.expected':
    case 'compensation.current': {
      const kind = semantic.key === 'compensation.expected' ? 'expected' : 'current';
      const { currency, period, basis, component } = unit;
      // Every unit must be stated by the question: a figure is never stored with an assumed
      // currency, period, gross/net or base/total.
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 0 ||
        (unit.kind !== undefined && unit.kind !== kind) ||
        currency === undefined ||
        period === undefined ||
        basis === undefined ||
        component === undefined
      ) {
        throw vague();
      }
      const country = semantic.scope?.country ?? job.country;
      return {
        ...base,
        key: semantic.key,
        scope: country === null ? {} : { country },
        value: {
          money: {
            type: 'amount',
            amount: fromScaledNumber(value, unit.scale ?? 'unit'),
            currency,
            period,
            basis,
            component,
          },
          allowPeriodConversion: false,
        },
      };
    }
    case 'notice_period': {
      const days = toDays(value, unit);
      if (days === null) throw vague();
      return { ...base, key: 'notice_period', scope: {}, value: { days } };
    }
    case 'earliest_start': {
      if (question.type !== 'date' || typeof value !== 'string') throw vague();
      return { ...base, key: 'earliest_start', scope: {}, value: { date: value } };
    }
    case 'experience.total': {
      const months = toMonths(value, unit);
      if (months === null) throw vague();
      return { ...base, key: 'experience.total', scope: {}, value: { months } };
    }
    case 'experience.skill': {
      const months = toMonths(value, unit);
      const skillId = semantic.scope?.skillId;
      if (months === null || skillId === undefined) throw vague();
      return { ...base, key: 'experience.skill', scope: { skillId }, value: { months } };
    }
    case 'custom':
      return {
        ...base,
        key: 'custom',
        scope: { fingerprint: questionFingerprint(question.label) },
        value: customAnswer(question, value),
      };
    case 'work_authorization':
    case 'sponsorship_required':
      // Always sensitive (refused above); kept so the switch stays exhaustive.
      throw notReusable('sensitive_not_reusable', 'This answer is confirmed for each application.');
  }
}
