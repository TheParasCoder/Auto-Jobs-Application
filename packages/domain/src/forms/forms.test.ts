import type { AnswerRecord, FormQuestion, Money, ResolvedAnswer, ReviewReason } from '@jaa/contracts';
import { FormQuestionSchema, REVIEW_REASONS, ResolvedAnswerSchema } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import {
  AED_MONTHLY,
  answer,
  ashaAnswers,
  ashaPreferences,
  ashaProfile,
  CV_ASSET_ID,
  NOW,
} from '../profile/test-data';

import type { ResolveContext } from './index';
import {
  applyCandidateConfirmation,
  classifyQuestionLabel,
  CLASSIFY_CONFIDENT,
  draftLongAnswer,
  effectiveSensitivity,
  formRevision,
  GENERIC_EXPECTED_FIELDS,
  isSensitiveQuestion,
  parseUnitHints,
  questionFingerprint,
  resolveForm,
  resolveQuestion,
  sha256Hex,
  summarizeResolution,
  validateCandidateValue,
} from './index';

// --- The sample employer's questions (60-fixtures section 4), restated here ---------------------

const YES_NO = [
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
];

const CONTACT: FormQuestion[] = [
  {
    id: 'full_name',
    label: 'Full name',
    required: true,
    type: 'text',
    maxLength: 200,
    semantic: { type: 'profile', field: 'fullName' },
    sensitivity: 'none',
  },
  {
    id: 'email',
    label: 'Email address',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'email' },
    sensitivity: 'none',
  },
  {
    id: 'phone',
    label: 'Phone number (with country code)',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'phone' },
    sensitivity: 'none',
  },
  {
    id: 'resume',
    label: 'CV (PDF or DOCX)',
    required: true,
    type: 'file',
    semantic: { type: 'cv_file' },
    sensitivity: 'none',
  },
];

function relocation(city: string): FormQuestion {
  return {
    id: 'relocation',
    label: `Are you willing to relocate to ${city}, UAE?`,
    required: true,
    type: 'single_select',
    options: YES_NO,
    semantic: { type: 'answer', key: 'relocation', scope: { country: 'AE', city } },
    sensitivity: 'none',
  };
}

const EXPECTED_SALARY_AED: FormQuestion = {
  id: 'expected_salary',
  label: 'Expected monthly salary (AED, gross, base salary)',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'compensation.expected', scope: { country: 'AE' } },
  sensitivity: 'none',
  unit: {
    kind: 'expected',
    currency: 'AED',
    period: 'month',
    basis: 'gross',
    component: 'base',
    scale: 'unit',
  },
};
const EXPECTED_SALARY_NO_BASIS: FormQuestion = {
  ...EXPECTED_SALARY_AED,
  label: 'Expected monthly salary (AED)',
  unit: { kind: 'expected', currency: 'AED', period: 'month' },
};
const NOTICE: FormQuestion = {
  id: 'notice_period_days',
  label: 'Notice period (days)',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'notice_period' },
  sensitivity: 'none',
  unit: { timeUnit: 'days' },
};
function skillYears(skillId: string, label: string): FormQuestion {
  return {
    id: `${skillId}_years`,
    label: `Years of hands-on ${label} experience`,
    required: true,
    type: 'number',
    semantic: { type: 'answer', key: 'experience.skill', scope: { skillId } },
    sensitivity: 'none',
    unit: { timeUnit: 'years' },
  };
}
const FORTINET_YEARS = skillYears('fortinet', 'Fortinet');
const CRESTRON_YEARS = skillYears('crestron', 'Crestron');
const COVER_NOTE: FormQuestion = {
  id: 'cover_note',
  label: 'Cover note (optional)',
  required: false,
  type: 'textarea',
  maxLength: 2000,
  sensitivity: 'none',
};
const SPONSORSHIP: FormQuestion = {
  id: 'sponsorship_required',
  label: 'Will you require the company to sponsor your UAE work visa?',
  required: true,
  type: 'single_select',
  options: YES_NO,
  semantic: { type: 'answer', key: 'sponsorship_required', scope: { country: 'AE' } },
  sensitivity: 'sponsorship_attestation',
};
const DECLARATION: FormQuestion = {
  id: 'accuracy_declaration',
  label: 'I declare that the information in this application is true and complete.',
  required: true,
  type: 'boolean',
  sensitivity: 'legal_declaration',
};
const EXPECTED_CTC_LPA: FormQuestion = {
  id: 'expected_ctc_lpa',
  label: 'Expected CTC (LPA: INR lakh per year, gross, total package)',
  required: true,
  type: 'number',
  semantic: { type: 'answer', key: 'compensation.expected' },
  sensitivity: 'none',
  unit: {
    kind: 'expected',
    currency: 'INR',
    period: 'year',
    basis: 'gross',
    component: 'total',
    scale: 'lakh',
  },
};
const CURRENT_CTC_LPA: FormQuestion = {
  id: 'current_ctc_lpa',
  label: 'Current CTC (LPA: INR lakh per year, gross, total package)',
  required: false,
  type: 'number',
  semantic: { type: 'answer', key: 'compensation.current' },
  sensitivity: 'none',
  unit: {
    kind: 'current',
    currency: 'INR',
    period: 'year',
    basis: 'gross',
    component: 'total',
    scale: 'lakh',
  },
};

const SE_1001 = [
  ...CONTACT,
  relocation('Dubai'),
  EXPECTED_SALARY_AED,
  FORTINET_YEARS,
  NOTICE,
  SPONSORSHIP,
  DECLARATION,
];
const SE_1002 = [...CONTACT, relocation('Dubai'), EXPECTED_SALARY_AED, NOTICE];
const SE_1003 = [...CONTACT, CRESTRON_YEARS, COVER_NOTE];
const SE_1004 = [...CONTACT, EXPECTED_CTC_LPA, CURRENT_CTC_LPA];
const SE_1006 = [...CONTACT, relocation('Dubai'), EXPECTED_SALARY_NO_BASIS, NOTICE];

const DUBAI_JOB = { country: 'AE', city: 'Dubai', currency: 'AED' };
const BENGALURU_JOB = { country: 'IN', city: 'Bengaluru', currency: 'INR' };

function ctx(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return {
    profile: ashaProfile(),
    answers: ashaAnswers(),
    preferences: ashaPreferences(),
    job: DUBAI_JOB,
    now: NOW,
    cv: { cvAssetId: CV_ASSET_ID, filename: 'asha-verma-cv.pdf' },
    ...overrides,
  };
}

/** Asha's answers with every record of `key` replaced by `records`. */
function withAnswers(key: AnswerRecord['key'], ...records: AnswerRecord[]): AnswerRecord[] {
  return [...ashaAnswers().filter((r) => r.key !== key), ...records];
}

function reasonOf(result: ResolvedAnswer): ReviewReason | null {
  return result.status === 'needs_review' ? result.reason : null;
}

function expectResolved(result: ResolvedAnswer): Extract<ResolvedAnswer, { status: 'resolved' }> {
  if (result.status !== 'resolved') {
    throw new Error(`expected a resolved answer, got ${JSON.stringify(result)}`);
  }
  return result;
}

function expectReview(
  result: ResolvedAnswer,
  reason: ReviewReason,
): Extract<ResolvedAnswer, { status: 'needs_review' }> {
  if (result.status !== 'needs_review' || result.reason !== reason) {
    throw new Error(`expected needs_review/${reason}, got ${JSON.stringify(result)}`);
  }
  return result;
}

const money = (overrides: Partial<Extract<Money, { type: 'amount' }>>): Money => ({
  ...AED_MONTHLY,
  type: 'amount',
  amount: 15_000,
  ...overrides,
});

// --- Blueprint example 1: relocation -----------------------------------------------------------

describe('relocation: reused only when the destination is explicitly approved', () => {
  it('answers Dubai from the Dubai record', () => {
    const result = expectResolved(resolveQuestion(relocation('Dubai'), ctx()));
    expect(result.value).toBe('yes');
    expect(result.display).toContain('Dubai');
    expect(result.source.answerId).toBeDefined();
  });

  it('does not answer Abu Dhabi from the Dubai record', () => {
    expectReview(resolveQuestion(relocation('Abu Dhabi'), ctx()), 'missing_answer');
  });

  it('does not let a country-level "yes" approve an unlisted city', () => {
    const answers = withAnswers(
      'relocation',
      answer('relocation', { country: 'AE' }, { answer: 'yes', conditions: null }),
    );
    const result = expectReview(resolveQuestion(relocation('Dubai'), ctx({ answers })), 'missing_answer');
    expect(result.detail).toContain('not explicitly approved');
    expect(result.suggestion).toBeNull();
  });

  it('lets a country-level "no" answer for every city in that country', () => {
    const answers = withAnswers(
      'relocation',
      answer('relocation', { country: 'AE' }, { answer: 'no', conditions: null }),
    );
    expect(expectResolved(resolveQuestion(relocation('Dubai'), ctx({ answers }))).value).toBe('no');
  });

  it('a city record does not answer a country-level question', () => {
    const question: FormQuestion = {
      ...relocation('Dubai'),
      semantic: { type: 'answer', key: 'relocation', scope: { country: 'AE' } },
    };
    expectReview(resolveQuestion(question, ctx()), 'missing_answer');
  });

  it('uses the job location when the question states no destination', () => {
    const question: FormQuestion = {
      ...relocation('Dubai'),
      semantic: { type: 'answer', key: 'relocation' },
    };
    expect(expectResolved(resolveQuestion(question, ctx())).value).toBe('yes');
    expectReview(
      resolveQuestion(question, ctx({ job: { country: 'AE', city: 'Sharjah', currency: 'AED' } })),
      'missing_answer',
    );
  });

  it('sends a conditional answer to the candidate with the conditions shown', () => {
    const answers = withAnswers(
      'relocation',
      answer(
        'relocation',
        { country: 'AE', city: 'Dubai' },
        { answer: 'conditional', conditions: 'Only with family visa support' },
      ),
    );
    const result = expectReview(resolveQuestion(relocation('Dubai'), ctx({ answers })), 'condition_unmet');
    expect(result.detail).toContain('Only with family visa support');
  });

  it('answers a boolean question with true/false and a text question with Yes/No', () => {
    expect(
      expectResolved(resolveQuestion({ ...relocation('Dubai'), type: 'boolean', options: undefined }, ctx()))
        .value,
    ).toBe(true);
    expect(
      expectResolved(resolveQuestion({ ...relocation('Dubai'), type: 'text', options: undefined }, ctx()))
        .value,
    ).toBe('Yes');
  });
});

// --- Blueprint example 2: expected salary ------------------------------------------------------

describe('expected salary: reused only with matching currency, period and basis', () => {
  it('answers AED per month, gross, base with the saved figure and no conversion', () => {
    const result = expectResolved(resolveQuestion(EXPECTED_SALARY_AED, ctx()));
    expect(result.value).toBe(15_000);
    expect(result.display).toBe('AED 15,000 per month (gross, base pay)');
    expect(result.conversion).toBeNull();
  });

  const yearly: FormQuestion = {
    ...EXPECTED_SALARY_AED,
    unit: { ...EXPECTED_SALARY_AED.unit, period: 'year' },
  };

  it('does not convert month to year unless the candidate allowed it', () => {
    const result = expectReview(resolveQuestion(yearly, ctx()), 'unit_mismatch');
    expect(result.suggestion).toBe('AED 15,000 per month (gross, base pay)');
  });

  it('converts month to year (x12) when allowed and records the conversion', () => {
    const answers = withAnswers(
      'compensation.expected',
      answer('compensation.expected', { country: 'AE' }, { money: AED_MONTHLY, allowPeriodConversion: true }),
    );
    const result = expectResolved(resolveQuestion(yearly, ctx({ answers })));
    expect(result.value).toBe(180_000);
    expect(result.display).toBe('AED 180,000 per year (gross, base pay)');
    expect(result.conversion?.description).toContain('multiplied by 12');
  });

  it('converts year to month (÷12) when allowed', () => {
    const answers = withAnswers(
      'compensation.expected',
      answer(
        'compensation.expected',
        { country: 'AE' },
        { money: money({ amount: 180_000, period: 'year' }), allowPeriodConversion: true },
      ),
    );
    const result = expectResolved(resolveQuestion(EXPECTED_SALARY_AED, ctx({ answers })));
    expect(result.value).toBe(15_000);
    expect(result.conversion?.description).toContain('divided by 12');
  });

  it('never converts to an hourly, daily or weekly figure, even when conversion is allowed', () => {
    const answers = withAnswers(
      'compensation.expected',
      answer('compensation.expected', { country: 'AE' }, { money: AED_MONTHLY, allowPeriodConversion: true }),
    );
    for (const period of ['hour', 'day', 'week'] as const) {
      const question: FormQuestion = {
        ...EXPECTED_SALARY_AED,
        unit: { ...EXPECTED_SALARY_AED.unit, period },
      };
      expectReview(resolveQuestion(question, ctx({ answers })), 'unit_mismatch');
    }
  });

  it('asks when the saved answer is a range and the question wants one number', () => {
    const range: Money = {
      type: 'range',
      min: 14_000,
      max: 17_000,
      currency: 'AED',
      period: 'month',
      basis: 'gross',
      component: 'base',
    };
    const answers = withAnswers(
      'compensation.expected',
      answer('compensation.expected', { country: 'AE' }, { money: range, allowPeriodConversion: false }),
    );
    const result = expectReview(resolveQuestion(EXPECTED_SALARY_AED, ctx({ answers })), 'ambiguous_range');
    expect(result.suggestion).toBe('AED 14,000 - 17,000 per month (gross, base pay)');
  });

  it('asks when the question does not state gross/net or base/total (se-1006)', () => {
    expectReview(resolveQuestion(EXPECTED_SALARY_NO_BASIS, ctx()), 'basis_unspecified');
    const noComponent: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      unit: { kind: 'expected', currency: 'AED', period: 'month', basis: 'gross' },
    };
    expectReview(resolveQuestion(noComponent, ctx()), 'basis_unspecified');
  });

  it('does not reuse a gross figure for a net question or a base figure for a total question', () => {
    const net: FormQuestion = { ...EXPECTED_SALARY_AED, unit: { ...EXPECTED_SALARY_AED.unit, basis: 'net' } };
    expectReview(resolveQuestion(net, ctx()), 'basis_mismatch');
    const total: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      unit: { ...EXPECTED_SALARY_AED.unit, component: 'total' },
    };
    expectReview(resolveQuestion(total, ctx()), 'basis_mismatch');
  });

  it('flags a question whose declared kind contradicts its semantic', () => {
    const question: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      unit: { ...EXPECTED_SALARY_AED.unit, kind: 'current' },
    };
    expectReview(resolveQuestion(question, ctx()), 'kind_mismatch');
  });

  it('asks when the question states no currency or no period', () => {
    const noCurrency: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      unit: { kind: 'expected', period: 'month', basis: 'gross', component: 'base' },
    };
    expectReview(resolveQuestion(noCurrency, ctx()), 'currency_mismatch');
    const noPeriod: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      unit: { kind: 'expected', currency: 'AED', basis: 'gross', component: 'base' },
    };
    expectReview(resolveQuestion(noPeriod, ctx()), 'unit_mismatch');
  });
});

describe('AED monthly expectation against an INR annual LPA question (se-1004)', () => {
  it('never reuses the AED answer: currencies are not converted and no figure is suggested', () => {
    const result = expectReview(
      resolveQuestion(EXPECTED_CTC_LPA, ctx({ job: BENGALURU_JOB })),
      'currency_mismatch',
    );
    expect(result.suggestion).toBeNull();
    expect(result.detail).toContain('INR');
    expect(result.detail).toContain('AED');
  });

  it('answers in lakh once an INR annual gross total answer is saved for India', () => {
    const inr: Money = {
      type: 'amount',
      amount: 1_800_000,
      currency: 'INR',
      period: 'year',
      basis: 'gross',
      component: 'total',
    };
    const answers = [
      ...ashaAnswers(),
      answer('compensation.expected', { country: 'IN' }, { money: inr, allowPeriodConversion: false }),
    ];
    const result = expectResolved(resolveQuestion(EXPECTED_CTC_LPA, ctx({ job: BENGALURU_JOB, answers })));
    expect(result.value).toBe(18);
    expect(result.display).toBe('INR 1,800,000 per year (gross, total compensation) = 18 lakh');
    // The AED question still gets the AED answer.
    expect(expectResolved(resolveQuestion(EXPECTED_SALARY_AED, ctx({ answers }))).value).toBe(15_000);
  });

  it('does not reuse an answer saved for another market even in the same currency', () => {
    const usd: Money = {
      type: 'amount',
      amount: 5_000,
      currency: 'USD',
      period: 'month',
      basis: 'gross',
      component: 'base',
    };
    const answers = withAnswers(
      'compensation.expected',
      answer('compensation.expected', { country: 'AE' }, { money: usd, allowPeriodConversion: false }),
    );
    const question: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      semantic: { type: 'answer', key: 'compensation.expected' },
      unit: { kind: 'expected', currency: 'USD', period: 'month', basis: 'gross', component: 'base' },
    };
    expectReview(resolveQuestion(question, ctx({ job: BENGALURU_JOB, answers })), 'missing_answer');
    expect(expectResolved(resolveQuestion(question, ctx({ answers }))).value).toBe(5_000);
  });

  it('uses a general (no country) answer for any market when the units match', () => {
    const answers = withAnswers(
      'compensation.expected',
      answer('compensation.expected', {}, { money: AED_MONTHLY, allowPeriodConversion: false }),
    );
    expect(expectResolved(resolveQuestion(EXPECTED_SALARY_AED, ctx({ answers }))).value).toBe(15_000);
  });
});

describe('current pay is never invented', () => {
  it('omits an optional current-pay question when the candidate withheld it', () => {
    expect(resolveQuestion(CURRENT_CTC_LPA, ctx({ job: BENGALURU_JOB }))).toEqual({
      questionId: 'current_ctc_lpa',
      status: 'omitted',
    });
  });

  it('asks the candidate when a required current-pay question meets a withheld answer, with no suggestion', () => {
    const result = expectReview(
      resolveQuestion({ ...CURRENT_CTC_LPA, required: true }, ctx({ job: BENGALURU_JOB })),
      'withheld',
    );
    expect(result.suggestion).toBeNull();
  });

  it('does not derive current pay from expected pay when no current answer exists', () => {
    const answers = withAnswers('compensation.current');
    const currentAed: FormQuestion = {
      ...EXPECTED_SALARY_AED,
      id: 'current_salary',
      semantic: { type: 'answer', key: 'compensation.current' },
      unit: { ...EXPECTED_SALARY_AED.unit, kind: 'current' },
    };
    expectReview(resolveQuestion(currentAed, ctx({ answers })), 'missing_answer');
    expect(resolveQuestion({ ...currentAed, required: false }, ctx({ answers })).status).toBe('omitted');
  });
});

// --- Blueprint example 3: per-skill experience ---------------------------------------------------

describe('years of a skill: answered only by that skill record, never by total experience', () => {
  it('answers Fortinet from the Fortinet record, in years with both units shown', () => {
    const result = expectResolved(resolveQuestion(FORTINET_YEARS, ctx()));
    expect(result.value).toBe(2.5);
    expect(result.display).toBe('2.5 years (30 months)');
    expect(result.conversion).toBeNull();
  });

  it('does not answer Crestron although total experience and another skill are saved', () => {
    const result = expectReview(resolveQuestion(CRESTRON_YEARS, ctx()), 'missing_answer');
    expect(result.suggestion).toBeNull();
  });

  it('does not answer Fortinet from total experience when the Fortinet record is missing', () => {
    const answers = withAnswers('experience.skill');
    expect(answers.some((r) => r.key === 'experience.total')).toBe(true);
    expectReview(resolveQuestion(FORTINET_YEARS, ctx({ answers })), 'missing_answer');
  });

  it('rounds years to one decimal and says so', () => {
    const answers = withAnswers(
      'experience.skill',
      answer('experience.skill', { skillId: 'fortinet' }, { months: 31 }),
    );
    const result = expectResolved(resolveQuestion(FORTINET_YEARS, ctx({ answers })));
    expect(result.value).toBe(2.6);
    expect(result.display).toBe('2.6 years (31 months)');
    expect(result.conversion?.description).toContain('rounded');
  });

  it('answers in months when asked in months and refuses days', () => {
    const months: FormQuestion = { ...FORTINET_YEARS, unit: { timeUnit: 'months' } };
    expect(expectResolved(resolveQuestion(months, ctx())).value).toBe(30);
    expectReview(resolveQuestion({ ...FORTINET_YEARS, unit: { timeUnit: 'days' } }, ctx()), 'unit_mismatch');
    expectReview(resolveQuestion({ ...FORTINET_YEARS, unit: undefined }, ctx()), 'unit_mismatch');
  });

  it('answers total experience from the confirmed total', () => {
    const total: FormQuestion = {
      id: 'total',
      label: 'Total years of experience',
      required: true,
      type: 'number',
      semantic: { type: 'answer', key: 'experience.total' },
      sensitivity: 'none',
      unit: { timeUnit: 'years' },
    };
    expect(expectResolved(resolveQuestion(total, ctx())).value).toBe(6.5);
  });

  it('maps years onto exactly one option band', () => {
    const bands: FormQuestion = {
      ...FORTINET_YEARS,
      type: 'single_select',
      options: [
        { value: 'lt1', label: 'Less than 1 year' },
        { value: '1to3', label: '1-3 years' },
        { value: '4plus', label: '4+ years' },
      ],
    };
    expect(expectResolved(resolveQuestion(bands, ctx())).value).toBe('1to3');
    const overlapping: FormQuestion = {
      ...bands,
      options: [
        { value: 'a', label: '1-2.5 years' },
        { value: 'b', label: '2.5-5 years' },
      ],
    };
    expectReview(resolveQuestion(overlapping, ctx()), 'value_not_in_options');
  });
});

// --- Blueprint example 4: sensitive questions ----------------------------------------------------

describe('sensitive questions always need a job-specific confirmation', () => {
  it('never answers a sponsorship attestation from the saved preference, only shows it', () => {
    const result = expectReview(resolveQuestion(SPONSORSHIP, ctx()), 'sensitive_confirmation_required');
    expect(result.suggestion).toContain('Yes');
  });

  it('never answers a legal declaration', () => {
    const result = expectReview(resolveQuestion(DECLARATION, ctx()), 'sensitive_confirmation_required');
    expect(result.suggestion).toBeNull();
  });

  it.each([
    'legal_declaration',
    'background_check',
    'self_identification',
    'work_authorization_attestation',
    'sponsorship_attestation',
    'terms',
  ] as const)(
    'needs confirmation for sensitivity %s even on an optional question with a profile semantic',
    (sensitivity) => {
      const question: FormQuestion = { ...CONTACT[0]!, required: false, sensitivity };
      expectReview(resolveQuestion(question, ctx()), 'sensitive_confirmation_required');
    },
  );

  it('treats work-authorization and sponsorship semantics as sensitive even when declared "none"', () => {
    const workAuth: FormQuestion = {
      id: 'work_auth',
      label: 'Work status',
      required: true,
      type: 'single_select',
      options: YES_NO,
      semantic: { type: 'answer', key: 'work_authorization', scope: { country: 'AE' } },
      sensitivity: 'none',
    };
    const result = expectReview(resolveQuestion(workAuth, ctx()), 'sensitive_confirmation_required');
    expect(result.suggestion).toContain('No');
    expect(isSensitiveQuestion(workAuth)).toBe(true);
    expect(effectiveSensitivity({ ...SPONSORSHIP, sensitivity: 'none' })).toBe('sponsorship_attestation');
  });

  it.each([
    ['Are you legally authorized to work in the UAE?', 'work_authorization_attestation'],
    ['Will you now or in the future require visa sponsorship?', 'sponsorship_attestation'],
    ['Gender', 'self_identification'],
    ['Have you ever been convicted of a criminal offence?', 'background_check'],
    ['I agree to the terms and conditions', 'terms'],
    ['I certify that my answers are accurate', 'legal_declaration'],
  ] as const)('recognises an undeclared sensitive question from its label: %s', (label, sensitivity) => {
    const question: FormQuestion = {
      id: 'q',
      label,
      required: true,
      type: 'single_select',
      options: YES_NO,
      sensitivity: 'none',
    };
    expect(classifyQuestionLabel(label, 'single_select').sensitivity).toBe(sensitivity);
    expectReview(resolveQuestion(question, ctx()), 'sensitive_confirmation_required');
    expect(isSensitiveQuestion(question)).toBe(true);
  });
});

// --- Every review reason ---------------------------------------------------------------------------

describe('review reasons', () => {
  const expired = withAnswers(
    'notice_period',
    answer('notice_period', {}, { days: 30 }, { expiresAt: '2026-12-06T09:00:00.000Z' }),
  );
  const askEachTime = withAnswers(
    'notice_period',
    answer('notice_period', {}, { days: 30 }, { reusePermission: 'ask_each_time' }),
  );
  const never = withAnswers(
    'notice_period',
    answer('notice_period', {}, { days: 30 }, { reusePermission: 'never' }),
  );
  const range: Money = {
    type: 'range',
    min: 14_000,
    max: 17_000,
    currency: 'AED',
    period: 'month',
    basis: 'gross',
    component: 'base',
  };
  const noPhone = ashaProfile();
  noPhone.contact.phone = { value: null, confidence: null, evidence: [], origin: 'manual', confirmed: false };

  const cases: readonly (readonly [ReviewReason, FormQuestion, Partial<ResolveContext>])[] = [
    ['missing_answer', CRESTRON_YEARS, {}],
    [
      'unknown_semantics',
      { id: 'q', label: 'Preferred shift pattern', required: true, type: 'text', sensitivity: 'none' },
      {},
    ],
    ['unit_mismatch', { ...EXPECTED_SALARY_AED, unit: { ...EXPECTED_SALARY_AED.unit, period: 'year' } }, {}],
    ['currency_mismatch', EXPECTED_CTC_LPA, { job: BENGALURU_JOB }],
    ['basis_unspecified', EXPECTED_SALARY_NO_BASIS, {}],
    ['basis_mismatch', { ...EXPECTED_SALARY_AED, unit: { ...EXPECTED_SALARY_AED.unit, basis: 'net' } }, {}],
    ['kind_mismatch', { ...EXPECTED_SALARY_AED, unit: { ...EXPECTED_SALARY_AED.unit, kind: 'current' } }, {}],
    [
      'ambiguous_range',
      EXPECTED_SALARY_AED,
      {
        answers: withAnswers(
          'compensation.expected',
          answer('compensation.expected', { country: 'AE' }, { money: range, allowPeriodConversion: false }),
        ),
      },
    ],
    ['sensitive_confirmation_required', DECLARATION, {}],
    ['withheld', { ...CURRENT_CTC_LPA, required: true }, { job: BENGALURU_JOB }],
    ['answer_expired', NOTICE, { answers: expired }],
    ['reuse_not_permitted', NOTICE, { answers: askEachTime }],
    ['reuse_not_permitted', NOTICE, { answers: never }],
    [
      'condition_unmet',
      relocation('Dubai'),
      {
        answers: withAnswers(
          'relocation',
          answer('relocation', { country: 'AE', city: 'Dubai' }, { answer: 'conditional', conditions: null }),
        ),
      },
    ],
    ['long_answer_review', { ...COVER_NOTE, required: true }, {}],
    [
      'value_not_in_options',
      {
        ...relocation('Dubai'),
        options: [
          { value: 'now', label: 'Immediately' },
          { value: 'later', label: 'Within 3 months' },
        ],
      },
      {},
    ],
    ['profile_field_missing', CONTACT[2]!, { profile: noPhone }],
    ['cv_not_selected', CONTACT[3]!, { cv: null }],
  ];

  it.each(cases)('%s', (reason, question, overrides) => {
    const result = resolveQuestion(question, ctx(overrides));
    expectReview(result, reason);
    expect(ResolvedAnswerSchema.safeParse(result).success).toBe(true);
  });

  it('covers every review reason of the contract', () => {
    expect([...new Set(cases.map(([reason]) => reason))].sort()).toEqual([...REVIEW_REASONS].sort());
  });

  it('offers the saved value as a suggestion when reuse is not permitted or the answer expired', () => {
    expect(
      expectReview(resolveQuestion(NOTICE, ctx({ answers: askEachTime })), 'reuse_not_permitted').suggestion,
    ).toBe('30 days');
    expect(
      expectReview(resolveQuestion(NOTICE, ctx({ answers: expired })), 'answer_expired').suggestion,
    ).toBe('30 days');
  });

  it('treats an "unknown" record as a missing answer', () => {
    const answers = withAnswers('notice_period', answer('notice_period', {}, null, { state: 'unknown' }));
    expectReview(resolveQuestion(NOTICE, ctx({ answers })), 'missing_answer');
  });

  it('omits optional questions that have nothing to send instead of asking', () => {
    const optional = (q: FormQuestion): FormQuestion => ({ ...q, required: false });
    expect(resolveQuestion(optional(CRESTRON_YEARS), ctx()).status).toBe('omitted');
    expect(resolveQuestion(optional(CONTACT[2]!), ctx({ profile: noPhone })).status).toBe('omitted');
    expect(resolveQuestion(optional(CONTACT[3]!), ctx({ cv: null })).status).toBe('omitted');
    expect(
      resolveQuestion(
        { id: 'q', label: 'Preferred shift pattern', required: false, type: 'text', sensitivity: 'none' },
        ctx(),
      ).status,
    ).toBe('omitted');
  });
});

// --- Other keys --------------------------------------------------------------------------------------

describe('notice period, start date, profile fields and the CV', () => {
  it('answers the notice period in days, and in whole weeks only', () => {
    expect(expectResolved(resolveQuestion(NOTICE, ctx())).value).toBe(30);
    const weeks: FormQuestion = { ...NOTICE, unit: { timeUnit: 'weeks' } };
    expectReview(resolveQuestion(weeks, ctx()), 'unit_mismatch');
    const answers = withAnswers('notice_period', answer('notice_period', {}, { days: 28 }));
    expect(expectResolved(resolveQuestion(weeks, ctx({ answers }))).value).toBe(4);
  });

  const start: FormQuestion = {
    id: 'start',
    label: 'Earliest start date',
    required: true,
    type: 'date',
    semantic: { type: 'answer', key: 'earliest_start' },
    sensitivity: 'none',
  };

  it('derives "after the notice period" from today and the saved notice period', () => {
    const result = expectResolved(resolveQuestion(start, ctx()));
    expect(result.value).toBe('2027-01-05');
    expect(result.conversion?.description).toContain('30-day');
  });

  it('uses a saved date, and asks again once that date has passed', () => {
    const future = withAnswers('earliest_start', answer('earliest_start', {}, { date: '2027-02-01' }));
    expect(expectResolved(resolveQuestion(start, ctx({ answers: future }))).value).toBe('2027-02-01');
    const past = withAnswers('earliest_start', answer('earliest_start', {}, { date: '2026-10-01' }));
    expectReview(resolveQuestion(start, ctx({ answers: past })), 'answer_expired');
  });

  it('resolves profile fields with their CV evidence and the CV by its asset id', () => {
    const name = expectResolved(resolveQuestion(CONTACT[0]!, ctx()));
    expect(name.value).toBe('Asha Verma');
    expect(name.source).toEqual({ profileField: 'contact.fullName' });
    expect(name.evidence).toHaveLength(1);
    const cv = expectResolved(resolveQuestion(CONTACT[3]!, ctx()));
    expect(cv.source).toEqual({ cvAssetId: CV_ASSET_ID });
    const linkedin: FormQuestion = {
      id: 'li',
      label: 'LinkedIn',
      required: false,
      type: 'text',
      semantic: { type: 'profile', field: 'linkedin' },
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(linkedin, ctx())).value).toBe(
      'https://linkedin.example.com/in/asha-verma',
    );
    const location: FormQuestion = {
      id: 'loc',
      label: 'Location',
      required: false,
      type: 'text',
      semantic: { type: 'profile', field: 'location' },
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(location, ctx())).value).toBe('Bengaluru, India');
  });
});

// --- Undeclared semantics, long answers, custom answers --------------------------------------------

describe('questions without declared semantics', () => {
  it('classifies clear labels and resolves them like declared ones', () => {
    const question: FormQuestion = {
      id: 'q',
      label: 'Expected monthly salary (AED, gross, base salary)',
      required: true,
      type: 'number',
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(question, ctx())).value).toBe(15_000);
    const fortinet: FormQuestion = {
      id: 'q',
      label: 'How many years of Fortinet experience do you have?',
      required: true,
      type: 'number',
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(fortinet, ctx())).value).toBe(2.5);
    const relocate: FormQuestion = {
      id: 'q',
      label: 'Are you willing to relocate to Dubai, UAE?',
      required: true,
      type: 'boolean',
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(relocate, ctx())).value).toBe(true);
    const email: FormQuestion = {
      id: 'q',
      label: 'Email',
      required: true,
      type: 'text',
      sensitivity: 'none',
    };
    expect(expectResolved(resolveQuestion(email, ctx())).value).toBe('asha.verma@example.com');
  });

  it('a label that only says "salary" states no unit, so nothing is assumed', () => {
    const question: FormQuestion = {
      id: 'q',
      label: 'Expected salary',
      required: true,
      type: 'number',
      sensitivity: 'none',
    };
    expectReview(resolveQuestion(question, ctx()), 'currency_mismatch');
  });

  it('never classifies experience with an unknown skill as total experience', () => {
    for (const label of [
      'Years of experience with Zyxplorer',
      'How many years of experience do you have in warehouse logistics?',
    ]) {
      const guess = classifyQuestionLabel(label, 'number');
      expect(guess.confidence).toBeLessThan(CLASSIFY_CONFIDENT);
      expectReview(
        resolveQuestion({ id: 'q', label, required: true, type: 'number', sensitivity: 'none' }, ctx()),
        'unknown_semantics',
      );
    }
    expect(classifyQuestionLabel('Total years of experience', 'number').semantic).toEqual({
      type: 'answer',
      key: 'experience.total',
    });
  });

  it('reads units from a label without assuming any', () => {
    expect(parseUnitHints('Expected CTC (LPA: INR lakh per year, gross, total package)')).toEqual({
      currency: 'INR',
      period: 'year',
      basis: 'gross',
      component: 'total',
      scale: 'lakh',
      timeUnit: 'years',
    });
    expect(parseUnitHints('Expected salary')).toEqual({});
    expect(classifyQuestionLabel('Salary', 'number').confidence).toBeLessThan(CLASSIFY_CONFIDENT);
    expect(classifyQuestionLabel('Upload your CV', 'file').semantic).toEqual({ type: 'cv_file' });
    expect(classifyQuestionLabel('Cover letter', 'file').semantic).toBeNull();
  });
});

describe('long answers and saved custom answers', () => {
  it('drafts only from confirmed profile facts and always asks for review', () => {
    const result = expectReview(resolveQuestion(COVER_NOTE, ctx()), 'long_answer_review');
    expect(result.suggestion).toContain('IT Support Engineer at Acme Networks');
    expect(result.suggestion).toContain('Fortinet');
    expect(result.suggestion).toContain('CCNA');
  });

  it('leaves unconfirmed extractions out of the draft and returns null with nothing confirmed', () => {
    const profile = ashaProfile();
    for (const item of [...profile.roles, ...profile.skills, ...profile.certifications])
      item.confirmed = false;
    expect(draftLongAnswer(COVER_NOTE, profile)).toBeNull();
    expect(resolveQuestion(COVER_NOTE, ctx({ profile })).status).toBe('omitted');
    const required = expectReview(
      resolveQuestion({ ...COVER_NOTE, required: true }, ctx({ profile })),
      'long_answer_review',
    );
    expect(required.suggestion).toBeNull();
  });

  it('keeps the draft within the field length', () => {
    expect(draftLongAnswer({ ...COVER_NOTE, maxLength: 40 }, ashaProfile())?.text.length).toBeLessThanOrEqual(
      40,
    );
  });

  it('reuses a saved custom answer only for the same question wording', () => {
    const saved = answer(
      'custom',
      { fingerprint: questionFingerprint('Cover note (optional)') },
      { text: 'I enjoy solving network problems.' },
    );
    const answers = [...ashaAnswers(), saved];
    expect(expectResolved(resolveQuestion(COVER_NOTE, ctx({ answers }))).value).toBe(
      'I enjoy solving network problems.',
    );
    expect(
      expectResolved(resolveQuestion({ ...COVER_NOTE, label: '  cover NOTE (optional) ' }, ctx({ answers })))
        .value,
    ).toBe('I enjoy solving network problems.');
    expectReview(
      resolveQuestion({ ...COVER_NOTE, label: 'Why do you want this job?' }, ctx({ answers })),
      'long_answer_review',
    );
  });
});

// --- Whole forms: the expected-behaviour column of 60-fixtures section 4 ---------------------------

describe('sample employer forms', () => {
  it('se-1002: fully resolvable', () => {
    const result = resolveForm({ questions: SE_1002 }, ctx());
    expect(result.answers.map((a) => a.status)).toEqual(Array<string>(SE_1002.length).fill('resolved'));
    expect(result).toMatchObject({ ready: true, reviewCount: 0, requiredReviewCount: 0 });
  });

  it('se-1001: only the sponsorship attestation and the declaration need the candidate', () => {
    const result = resolveForm({ questions: SE_1001 }, ctx());
    expect(result.ready).toBe(false);
    const open = result.answers.filter((a) => a.status === 'needs_review');
    expect(open.map((a) => a.questionId)).toEqual(['sponsorship_required', 'accuracy_declaration']);
    expect(open.map(reasonOf)).toEqual([
      'sensitive_confirmation_required',
      'sensitive_confirmation_required',
    ]);

    let answers = applyCandidateConfirmation(result.answers, 'sponsorship_required', 'yes', SPONSORSHIP);
    expect(summarizeResolution(SE_1001, answers).ready).toBe(false);
    answers = applyCandidateConfirmation(answers, 'accuracy_declaration', true, DECLARATION);
    expect(summarizeResolution(SE_1001, answers)).toEqual({
      ready: true,
      reviewCount: 0,
      requiredReviewCount: 0,
    });
    const confirmed = answers.find((a) => a.questionId === 'sponsorship_required');
    expect(confirmed).toMatchObject({ status: 'resolved', value: 'yes', display: 'Yes', source: {} });
  });

  it('se-1003: review until per-skill experience is saved', () => {
    const before = resolveForm({ questions: SE_1003 }, ctx());
    expect(before.ready).toBe(false);
    expect(reasonOf(before.answers.find((a) => a.questionId === 'crestron_years')!)).toBe('missing_answer');

    const answers = [...ashaAnswers(), answer('experience.skill', { skillId: 'crestron' }, { months: 18 })];
    const after = resolveForm({ questions: SE_1003 }, ctx({ answers }));
    expect(after.ready).toBe(true);
    expect(expectResolved(after.answers.find((a) => a.questionId === 'crestron_years')!).value).toBe(1.5);
    // The optional cover note is a suggestion awaiting review: it does not block and is not sent.
    expect(reasonOf(after.answers.find((a) => a.questionId === 'cover_note')!)).toBe('long_answer_review');
    expect(after.reviewCount).toBe(1);
  });

  it('se-1004: the AED answer is not reused and current pay stays withheld', () => {
    const result = resolveForm({ questions: SE_1004 }, ctx({ job: BENGALURU_JOB }));
    expect(result.ready).toBe(false);
    expect(reasonOf(result.answers.find((a) => a.questionId === 'expected_ctc_lpa')!)).toBe(
      'currency_mismatch',
    );
    expect(result.answers.find((a) => a.questionId === 'current_ctc_lpa')).toEqual({
      questionId: 'current_ctc_lpa',
      status: 'omitted',
    });
  });

  it('se-1006: no basis stated', () => {
    const result = resolveForm({ questions: SE_1006 }, ctx());
    expect(result.ready).toBe(false);
    expect(result.answers.filter((a) => a.status === 'needs_review').map(reasonOf)).toEqual([
      'basis_unspecified',
    ]);
  });

  it('produces contract-valid answers, one per question and in order, and is deterministic', () => {
    for (const questions of [SE_1001, SE_1002, SE_1003, SE_1004, SE_1006, [...GENERIC_EXPECTED_FIELDS]]) {
      const first = resolveForm({ questions }, ctx());
      expect(first.answers.map((a) => a.questionId)).toEqual(questions.map((q) => q.id));
      for (const a of first.answers) expect(ResolvedAnswerSchema.safeParse(a).success).toBe(true);
      expect(
        resolveForm({ questions }, ctx({ answers: [...ashaAnswers()].reverse() })).answers.map(
          (a) => a.status,
        ),
      ).toEqual(first.answers.map((a) => a.status));
    }
  });
});

// --- Generic fields, confirmation, revision, fingerprint -------------------------------------------

describe('generic expected fields', () => {
  it('are valid questions with unique ids and never block on anything but contact data and the CV', () => {
    for (const q of GENERIC_EXPECTED_FIELDS) expect(FormQuestionSchema.safeParse(q).success).toBe(true);
    expect(new Set(GENERIC_EXPECTED_FIELDS.map((q) => q.id)).size).toBe(GENERIC_EXPECTED_FIELDS.length);
    expect(GENERIC_EXPECTED_FIELDS.filter((q) => q.required).map((q) => q.id)).toEqual([
      'generic_full_name',
      'generic_email',
      'generic_phone',
      'generic_cv',
    ]);
    const result = resolveForm({ questions: GENERIC_EXPECTED_FIELDS }, ctx());
    expect(result.ready).toBe(true);
    const byId = new Map(result.answers.map((a) => [a.questionId, a]));
    expect(expectResolved(byId.get('generic_experience_total')!).value).toBe('6.5 years (78 months)');
    expect(expectResolved(byId.get('generic_notice_period')!).value).toBe('30 days');
    expect(expectResolved(byId.get('generic_relocation')!).value).toBe('Yes');
    // The destination's own salary question is unknown: the saved figure is offered, never auto-filled.
    expect(expectReview(byId.get('generic_expected_compensation')!, 'currency_mismatch').suggestion).toBe(
      'AED 15,000 per month (gross, base pay)',
    );
  });
});

describe('candidate confirmation', () => {
  it('validates a typed value against the question', () => {
    expect(validateCandidateValue(SPONSORSHIP, 'yes')).toEqual({ ok: true });
    expect(validateCandidateValue(SPONSORSHIP, 'maybe').ok).toBe(false);
    expect(validateCandidateValue(DECLARATION, true)).toEqual({ ok: true });
    expect(validateCandidateValue(DECLARATION, 'true').ok).toBe(false);
    expect(validateCandidateValue(NOTICE, 30)).toEqual({ ok: true });
    expect(validateCandidateValue(NOTICE, Number.NaN).ok).toBe(false);
    expect(validateCandidateValue({ ...COVER_NOTE, maxLength: 5 }, 'too long').ok).toBe(false);
    expect(validateCandidateValue(CONTACT[3]!, 'cv.pdf').ok).toBe(false);
    expect(validateCandidateValue({ ...NOTICE, type: 'date' }, '2027-02-30').ok).toBe(true);
    expect(validateCandidateValue({ ...NOTICE, type: 'date' }, '02/01/2027').ok).toBe(false);
    expect(validateCandidateValue({ ...SPONSORSHIP, type: 'multi_select' }, ['yes', 'yes']).ok).toBe(false);
  });

  it('replaces only the confirmed question and does not mutate the input', () => {
    const before = resolveForm({ questions: SE_1001 }, ctx()).answers;
    const copy = structuredClone(before);
    const after = applyCandidateConfirmation(before, 'accuracy_declaration', true);
    expect(before).toEqual(copy);
    expect(after.filter((a, i) => a !== before[i]).map((a) => a.questionId)).toEqual([
      'accuracy_declaration',
    ]);
    expect(applyCandidateConfirmation([], 'new', 'x')).toHaveLength(1);
  });
});

describe('formRevision and fingerprints', () => {
  it('is independent of key order and of absent optional fields, and sensitive to content and order', () => {
    const a: FormQuestion = { id: 'q1', label: 'A', required: true, type: 'text', sensitivity: 'none' };
    const reordered = {
      sensitivity: 'none',
      type: 'text',
      required: true,
      label: 'A',
      id: 'q1',
      options: undefined,
    } as FormQuestion;
    const b: FormQuestion = {
      id: 'q2',
      label: 'B',
      required: false,
      type: 'number',
      sensitivity: 'none',
      unit: { timeUnit: 'days' },
    };
    expect(formRevision([a, b])).toBe(formRevision([reordered, b]));
    expect(formRevision([a, b])).not.toBe(formRevision([b, a]));
    expect(formRevision([a, b])).not.toBe(formRevision([{ ...a, required: false }, b]));
    expect(formRevision([a, b])).not.toBe(formRevision([a, { ...b, unit: { timeUnit: 'weeks' } }]));
    expect(JSON.parse(formRevision([a]))).toEqual([
      { id: 'q1', label: 'A', required: true, sensitivity: 'none', type: 'text' },
    ]);
  });

  it('computes SHA-256 correctly', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    );
    // Multi-block, multi-byte input (digest computed with node:crypto).
    expect(sha256Hex('é'.repeat(100))).toBe(
      'f42ec48e1e4b487e590e0b3d4e58437c8327efa855d769709f4942a4f73a7eb6',
    );
  });

  it('fingerprints a question by its folded wording', () => {
    expect(questionFingerprint('Why  do you want this job?')).toBe(
      questionFingerprint('why do you want this JOB'),
    );
    expect(questionFingerprint('Why do you want this job?')).not.toBe(
      questionFingerprint('Why do you want that job?'),
    );
    expect(questionFingerprint('x')).toMatch(/^[0-9a-f]{64}$/);
  });
});
