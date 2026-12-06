import type { FormQuestion, QuestionValue, ResolvedAnswer } from '@jaa/contracts';

/** A candidate-typed value as display text (option labels instead of option values when known). */
export function displayQuestionValue(value: QuestionValue, question?: FormQuestion): string {
  const labelOf = (optionValue: string): string =>
    question?.options?.find((o) => o.value === optionValue)?.label ?? optionValue;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(labelOf).join(', ');
  return question?.type === 'single_select' ? labelOf(value) : value;
}

export type CandidateValueCheck = { ok: true } | { ok: false; message: string };

/** Whether a value the candidate typed fits the question's input type, options and length. */
export function validateCandidateValue(question: FormQuestion, value: QuestionValue): CandidateValueCheck {
  const bad = (message: string): CandidateValueCheck => ({ ok: false, message });
  const options = question.options ?? [];
  const isOption = (v: string): boolean => options.length === 0 || options.some((o) => o.value === v);
  switch (question.type) {
    case 'boolean':
      return typeof value === 'boolean' ? { ok: true } : bad('Choose yes or no.');
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? { ok: true } : bad('Enter a number.');
    case 'single_select':
      return typeof value === 'string' && isOption(value) ? { ok: true } : bad('Choose one of the options.');
    case 'multi_select':
      return Array.isArray(value) &&
        value.length > 0 &&
        value.every(isOption) &&
        new Set(value).size === value.length
        ? { ok: true }
        : bad('Choose from the options.');
    case 'date':
      return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(value)
        ? { ok: true }
        : bad('Enter a date as YYYY-MM-DD.');
    case 'text':
    case 'textarea':
      if (typeof value !== 'string' || value.trim() === '') return bad('Enter an answer.');
      return question.maxLength !== undefined && value.length > question.maxLength
        ? bad(`Use at most ${question.maxLength} characters.`)
        : { ok: true };
    case 'file':
      return bad('A file is chosen by selecting a CV, not by typing an answer.');
  }
}

/**
 * Records the candidate's own answer to one question "for this application only": the entry
 * becomes `resolved` with an empty source (nothing saved was used). Returns a new list; an unknown
 * question id is appended. Pass the question to show option labels in `display`.
 */
export function applyCandidateConfirmation(
  resolved: readonly ResolvedAnswer[],
  questionId: string,
  value: QuestionValue,
  question?: FormQuestion,
): ResolvedAnswer[] {
  const confirmed: ResolvedAnswer = {
    questionId,
    status: 'resolved',
    value,
    display: displayQuestionValue(value, question),
    source: {},
    evidence: [],
    conversion: null,
  };
  let replaced = false;
  const next = resolved.map((answer) => {
    if (answer.questionId !== questionId) return answer;
    replaced = true;
    return confirmed;
  });
  if (!replaced) next.push(confirmed);
  return next;
}
