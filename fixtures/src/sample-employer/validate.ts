import { createHash } from 'node:crypto';

import type { FormQuestion } from '@jaa/contracts';

/** Largest CV the service accepts, decoded. Equal to `DEFAULT_MAX_CV_BYTES` of `@jaa/contracts` (asserted by a test). */
export const SAMPLE_EMPLOYER_MAX_RESUME_BYTES = 10 * 1024 * 1024;

/** The JSON body cap: the largest CV as base64 plus room for the answers. */
export const SAMPLE_EMPLOYER_MAX_BODY_BYTES =
  Math.ceil(SAMPLE_EMPLOYER_MAX_RESUME_BYTES / 3) * 4 + 256 * 1024;

const MAX_ANSWERS = 200;
const MAX_TEXT = 20_000;
const MAX_NUMBER = 1e12;

/** One entry of the `fields` list of a 422 answer. Messages never repeat what the caller sent. */
export interface FieldError {
  /** A path into the request, e.g. `answers.expected_salary`, `candidate.email`, `resume.sha256`. */
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export type AnswerValue = string | number | boolean | readonly string[];

export interface CandidateInput {
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
}

export interface ResumeFacts {
  readonly sha256: string;
  readonly bytes: number;
}

export interface ValidApplication {
  /** Ids of the questions an answer was received for (values are not kept). */
  readonly questionIds: readonly string[];
  readonly resume: ResumeFacts;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlCharacters(value: string, allowLineBreaks: boolean): boolean {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being rejected
  return (allowLineBreaks ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(
    value,
  );
}

function error(field: string, code: string, message: string): FieldError {
  return { field, code, message };
}

// --- Candidate ------------------------------------------------------------------------------

const EMAIL = /^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$/;
const PHONE = /^\+?[0-9][0-9 ().-]{5,38}$/;

function checkFullName(value: unknown, field: string, errors: FieldError[]): value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(error(field, 'required', 'A name is required.'));
    return false;
  }
  if (value.length > 200 || hasControlCharacters(value, false)) {
    errors.push(error(field, 'invalid', 'The name is too long or contains control characters.'));
    return false;
  }
  return true;
}

function checkEmail(value: unknown, field: string, errors: FieldError[]): value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(error(field, 'required', 'An email address is required.'));
    return false;
  }
  if (value.length > 254 || !EMAIL.test(value)) {
    errors.push(error(field, 'invalid', 'This is not a valid email address.'));
    return false;
  }
  return true;
}

function checkPhone(value: unknown, field: string, errors: FieldError[]): value is string {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(error(field, 'required', 'A phone number is required.'));
    return false;
  }
  if (!PHONE.test(value)) {
    errors.push(error(field, 'invalid', 'This is not a valid phone number.'));
    return false;
  }
  return true;
}

export function validateCandidate(value: unknown, errors: FieldError[]): CandidateInput | null {
  if (!isRecord(value)) {
    errors.push(
      error('candidate', 'required', 'candidate must be an object with fullName, email and phone.'),
    );
    return null;
  }
  const { fullName, email, phone } = value;
  const nameOk = checkFullName(fullName, 'candidate.fullName', errors);
  const emailOk = checkEmail(email, 'candidate.email', errors);
  const phoneOk = checkPhone(phone, 'candidate.phone', errors);
  return nameOk && emailOk && phoneOk ? { fullName, email, phone } : null;
}

// --- Resume ---------------------------------------------------------------------------------

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

export function validateFilename(value: unknown, field: string, errors: FieldError[]): boolean {
  if (typeof value !== 'string' || value.trim() === '') {
    errors.push(error(field, 'required', 'A file name is required.'));
    return false;
  }
  if (value.length > 255 || /[\\/]/.test(value) || hasControlCharacters(value, false)) {
    errors.push(
      error(field, 'invalid', 'The file name is too long or contains a path or control characters.'),
    );
    return false;
  }
  return true;
}

export function validateResumeBytes(bytes: Buffer, field: string, errors: FieldError[]): boolean {
  if (bytes.length === 0) {
    errors.push(error(field, 'required', 'The file is empty.'));
    return false;
  }
  if (bytes.length > SAMPLE_EMPLOYER_MAX_RESUME_BYTES) {
    errors.push(
      error(field, 'too_large', `The file is larger than ${SAMPLE_EMPLOYER_MAX_RESUME_BYTES} bytes.`),
    );
    return false;
  }
  return true;
}

export function validateResume(value: unknown, errors: FieldError[]): ResumeFacts | null {
  if (!isRecord(value)) {
    errors.push(
      error('resume', 'required', 'resume must be an object with filename, sha256 and contentBase64.'),
    );
    return null;
  }
  const { filename, sha256, contentBase64 } = value;
  const before = errors.length;
  validateFilename(filename, 'resume.filename', errors);
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) {
    errors.push(error('resume.sha256', 'invalid', 'sha256 must be 64 hexadecimal characters.'));
  }
  let bytes: Buffer | null = null;
  if (typeof contentBase64 !== 'string' || contentBase64 === '') {
    errors.push(error('resume.contentBase64', 'required', 'The file content is required.'));
  } else if (contentBase64.length % 4 !== 0 || !BASE64.test(contentBase64)) {
    errors.push(error('resume.contentBase64', 'invalid', 'The file content must be standard padded base64.'));
  } else {
    bytes = Buffer.from(contentBase64, 'base64');
    if (!validateResumeBytes(bytes, 'resume.contentBase64', errors)) bytes = null;
  }
  if (errors.length > before || bytes === null || typeof sha256 !== 'string') return null;

  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sha256.toLowerCase()) {
    errors.push(error('resume.sha256', 'mismatch', 'sha256 does not match the file content.'));
    return null;
  }
  return { sha256: actual, bytes: bytes.length };
}

// --- Answers --------------------------------------------------------------------------------

/** A required legal declaration or terms checkbox is only acceptable when it is `true`. */
export function mustBeAccepted(question: FormQuestion): boolean {
  return (
    question.type === 'boolean' &&
    question.required &&
    (question.sensitivity === 'legal_declaration' || question.sensitivity === 'terms')
  );
}

function isBlank(value: AnswerValue | undefined): boolean {
  return value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

function checkValue(question: FormQuestion, value: AnswerValue, field: string): FieldError | null {
  const options = new Set((question.options ?? []).map((option) => option.value));
  switch (question.type) {
    case 'text':
    case 'textarea': {
      if (typeof value !== 'string') return error(field, 'invalid_type', 'Expected a string.');
      if (value.length > (question.maxLength ?? MAX_TEXT))
        return error(field, 'too_long', 'The text is too long.');
      if (hasControlCharacters(value, question.type === 'textarea')) {
        return error(field, 'invalid', 'The text contains control characters.');
      }
      if (question.semantic?.type === 'profile') {
        if (question.semantic.field === 'email' && !EMAIL.test(value)) {
          return error(field, 'invalid', 'This is not a valid email address.');
        }
        if (question.semantic.field === 'phone' && !PHONE.test(value)) {
          return error(field, 'invalid', 'This is not a valid phone number.');
        }
      }
      return null;
    }
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value))
        return error(field, 'invalid_type', 'Expected a number.');
      if (value < 0 || value > MAX_NUMBER) return error(field, 'out_of_range', 'The number is out of range.');
      return null;
    case 'boolean':
      if (typeof value !== 'boolean') return error(field, 'invalid_type', 'Expected true or false.');
      if (!value && mustBeAccepted(question))
        return error(field, 'must_be_accepted', 'This declaration must be accepted.');
      return null;
    case 'single_select':
      if (typeof value !== 'string') return error(field, 'invalid_type', 'Expected one option value.');
      if (!options.has(value)) return error(field, 'not_an_option', 'The value is not one of the options.');
      return null;
    case 'multi_select':
      if (typeof value !== 'object') return error(field, 'invalid_type', 'Expected a list of option values.');
      if (value.some((item) => !options.has(item)) || new Set(value).size !== value.length) {
        return error(
          field,
          'not_an_option',
          'The list contains a value that is not an option, or a repeated value.',
        );
      }
      return null;
    case 'date': {
      if (typeof value !== 'string') return error(field, 'invalid_type', 'Expected a date as YYYY-MM-DD.');
      const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00.000Z`) : Number.NaN;
      if (Number.isNaN(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
        return error(field, 'invalid', 'Expected a date as YYYY-MM-DD.');
      }
      return null;
    }
    case 'file':
      // The file itself travels in `resume`; an answer for the file question is accepted and ignored.
      return typeof value === 'string' ? null : error(field, 'invalid_type', 'Expected a string.');
  }
}

/**
 * Checks answers against a form. Contact questions (`profile` semantics for name, email and phone) fall
 * back to `candidate`, and the CV question is satisfied by `hasResume`.
 */
export function validateAnswers(
  questions: readonly FormQuestion[],
  answers: ReadonlyMap<string, AnswerValue>,
  candidate: CandidateInput | null,
  hasResume: boolean,
  errors: FieldError[],
): string[] {
  const known = new Set(questions.map((question) => question.id));
  for (const questionId of answers.keys()) {
    if (!known.has(questionId)) {
      // The id is not echoed: it is caller-controlled text.
      errors.push(
        error('answers', 'unknown_question', 'An answer refers to a question that is not on this form.'),
      );
      break;
    }
  }

  const answered: string[] = [];
  for (const question of questions) {
    const field = `answers.${question.id}`;
    let value = answers.get(question.id);
    if (isBlank(value) && question.semantic?.type === 'profile' && candidate !== null) {
      const profileField = question.semantic.field;
      if (profileField === 'fullName' || profileField === 'email' || profileField === 'phone') {
        value = candidate[profileField];
      }
    }
    if (question.type === 'file') {
      if (question.required && !hasResume) errors.push(error(field, 'required', 'A CV file is required.'));
      else if (hasResume) answered.push(question.id);
      continue;
    }
    if (value === undefined || isBlank(value)) {
      if (question.required) errors.push(error(field, 'required', 'This question is required.'));
      continue;
    }
    const problem = checkValue(question, value, field);
    if (problem) errors.push(problem);
    else answered.push(question.id);
  }
  return answered;
}

function isAnswerValue(value: unknown): value is AnswerValue {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    (Array.isArray(value) && value.every((item) => typeof item === 'string'))
  );
}

/** Reads the `answers` array of the JSON body into a map; shape problems are added to `errors`. */
export function readAnswers(value: unknown, errors: FieldError[]): Map<string, AnswerValue> {
  const answers = new Map<string, AnswerValue>();
  if (!Array.isArray(value)) {
    errors.push(error('answers', 'required', 'answers must be a list of { questionId, value }.'));
    return answers;
  }
  if (value.length > MAX_ANSWERS) {
    errors.push(error('answers', 'too_many', `At most ${MAX_ANSWERS} answers are accepted.`));
    return answers;
  }
  for (const [index, item] of value.entries()) {
    const field = `answers[${index}]`;
    if (!isRecord(item) || typeof item['questionId'] !== 'string' || item['questionId'] === '') {
      errors.push(error(field, 'invalid', 'Each answer needs a questionId.'));
    } else if (!isAnswerValue(item['value'])) {
      errors.push(
        error(field, 'invalid_type', 'value must be a string, a number, a boolean or a list of strings.'),
      );
    } else if (answers.has(item['questionId'])) {
      errors.push(error(field, 'duplicate', 'A question is answered more than once.'));
    } else {
      answers.set(item['questionId'], item['value']);
    }
  }
  return answers;
}

/** Validates the JSON body of an application (everything except `formRevision`) against the job's form. */
export function validateApplication(
  body: Record<string, unknown>,
  questions: readonly FormQuestion[],
):
  | { readonly ok: true; readonly value: ValidApplication }
  | { readonly ok: false; readonly fields: FieldError[] } {
  const errors: FieldError[] = [];
  const candidate = validateCandidate(body['candidate'], errors);
  const resume = validateResume(body['resume'], errors);
  const answers = readAnswers(body['answers'], errors);
  // An invalid resume already has its own errors: only a missing one fails the CV question.
  const hasResume = resume !== null || isRecord(body['resume']);
  const questionIds = validateAnswers(questions, answers, candidate, hasResume, errors);
  if (errors.length > 0 || resume === null) return { ok: false, fields: errors };
  return { ok: true, value: { questionIds, resume } };
}

export { isRecord };
