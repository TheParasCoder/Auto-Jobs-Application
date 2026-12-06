export type { LabelClassification } from './classify';
export { CLASSIFY_CONFIDENT, classifyQuestionLabel, labelSensitivity, parseUnitHints } from './classify';
export type { CandidateValueCheck } from './confirm';
export { applyCandidateConfirmation, displayQuestionValue, validateCandidateValue } from './confirm';
export type { LongAnswerDraft } from './draft-long-answer';
export { draftLongAnswer } from './draft-long-answer';
export { questionFingerprint, questionFingerprintInput, sha256Hex } from './fingerprint';
export { GENERIC_EXPECTED_FIELDS } from './generic-fields';
export type { FormResolution, ResolveContext, SelectedCvRef } from './resolve';
export {
  effectiveSensitivity,
  isSensitiveQuestion,
  resolveForm,
  resolveQuestion,
  summarizeResolution,
} from './resolve';
export { formRevision } from './revision';
