// Regression tests for the independent review of this package (findings 1, 2, 3, 8 and 11).
// Each case here resolved to a wrong or unconfirmed value before the fix.
import type { AnswerRecord, FormQuestion, QuestionType, ResolvedAnswer, ReviewReason } from '@jaa/contracts';
import { ResolvedAnswerSchema } from '@jaa/contracts';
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
  classifyQuestionLabel,
  CLASSIFY_CONFIDENT,
  effectiveSensitivity,
  isSensitiveQuestion,
  questionFingerprint,
  resolveQuestion,
} from './index';

function ctx(overrides: Partial<ResolveContext> = {}): ResolveContext {
  return {
    profile: ashaProfile(),
    answers: ashaAnswers(),
    preferences: ashaPreferences(),
    job: { country: 'AE', city: 'Dubai', currency: 'AED' },
    now: NOW,
    cv: { cvAssetId: CV_ASSET_ID, filename: 'asha-verma-cv.pdf' },
    ...overrides,
  };
}

function question(overrides: Partial<FormQuestion> & Pick<FormQuestion, 'label' | 'type'>): FormQuestion {
  return { id: 'q', required: true, sensitivity: 'none', ...overrides };
}

function withAnswers(key: AnswerRecord['key'], ...records: AnswerRecord[]): AnswerRecord[] {
  return [...ashaAnswers().filter((r) => r.key !== key), ...records];
}

function expectResolved(result: ResolvedAnswer): Extract<ResolvedAnswer, { status: 'resolved' }> {
  if (result.status !== 'resolved') throw new Error(`expected resolved, got ${JSON.stringify(result)}`);
  expect(ResolvedAnswerSchema.safeParse(result).success).toBe(true);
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

/** A question without declared semantics must end in review, never in a sent value. */
function expectNotAnswered(label: string, type: QuestionType, context = ctx()): void {
  const guess = classifyQuestionLabel(label, type);
  if (guess.sensitivity === 'none') expect(guess.confidence).toBeLessThan(CLASSIFY_CONFIDENT);
  const options =
    type === 'single_select'
      ? [
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]
      : undefined;
  const result = resolveQuestion(question({ label, type, ...(options ? { options } : {}) }), context);
  expect(result.status, `${label} -> ${JSON.stringify(result)}`).toBe('needs_review');
}

// --- Finding 1: a select option is chosen by its label, never by a coded value -------------------

describe('select options are matched on what their label says', () => {
  const relocation = (options: FormQuestion['options']): FormQuestion =>
    question({
      label: 'Are you willing to relocate to Dubai, UAE?',
      type: 'single_select',
      options,
      semantic: { type: 'answer', key: 'relocation', scope: { country: 'AE', city: 'Dubai' } },
    });

  it('picks the "Yes" label even when the option values are 0 and 1 the other way round', () => {
    const result = expectResolved(
      resolveQuestion(
        relocation([
          { value: '0', label: 'Yes, I am willing to relocate' },
          { value: '1', label: 'No, I am not' },
        ]),
        ctx(),
      ),
    );
    expect(result.value).toBe('0');
    // The candidate sees which option will be selected.
    expect(result.display).toContain('Yes, I am willing to relocate');
  });

  it('picks the "No" label for a saved no', () => {
    const answers = withAnswers(
      'relocation',
      answer('relocation', { country: 'AE', city: 'Dubai' }, { answer: 'no', conditions: null }),
    );
    const result = expectResolved(
      resolveQuestion(
        relocation([
          { value: '0', label: 'Yes, I am willing to relocate' },
          { value: '1', label: 'No, I am not' },
        ]),
        ctx({ answers }),
      ),
    );
    expect(result.value).toBe('1');
  });

  it.each<[string, NonNullable<FormQuestion['options']>]>([
    [
      'values 1/0 with labels that say nothing about yes or no',
      [
        { value: '1', label: 'Option A' },
        { value: '0', label: 'Option B' },
      ],
    ],
    [
      'values y/n with unrelated labels',
      [
        { value: 'y', label: 'Immediately' },
        { value: 'n', label: 'Later' },
      ],
    ],
    [
      'a "yes" value behind a label that says no',
      [
        { value: 'yes', label: 'No' },
        { value: 'no', label: 'Maybe' },
      ],
    ],
    [
      'only a conditional yes on offer',
      [
        { value: 'a', label: 'Yes, if relocation costs are covered' },
        { value: 'b', label: 'No' },
      ],
    ],
    [
      'two options that both say yes',
      [
        { value: 'a', label: 'Yes, immediately' },
        { value: 'b', label: 'Yes, gladly' },
        { value: 'c', label: 'No' },
      ],
    ],
    [
      'a true value behind a negative label',
      [
        { value: 'true', label: 'I am not willing' },
        { value: 'false', label: 'I am willing' },
      ],
    ],
  ])('asks instead of guessing: %s', (_name, options) => {
    expectReview(resolveQuestion(relocation(options), ctx()), 'value_not_in_options');
  });

  it('still reads word values when the labels are not yes/no words', () => {
    const result = expectResolved(
      resolveQuestion(
        relocation([
          { value: 'yes', label: 'Ja' },
          { value: 'no', label: 'Nein' },
        ]),
        ctx(),
      ),
    );
    expect(result.value).toBe('yes');
    expect(result.display).toContain('Ja');
  });

  it('prefers the plain "Yes" over a longer yes option', () => {
    const result = expectResolved(
      resolveQuestion(
        relocation([
          { value: 'a', label: 'Yes' },
          { value: 'b', label: 'Yes, but only with assistance' },
          { value: 'c', label: 'No' },
        ]),
        ctx(),
      ),
    );
    expect(result.value).toBe('a');
  });

  const years = (months: number, options: FormQuestion['options']): ResolvedAnswer =>
    resolveQuestion(
      question({
        label: 'Years of Fortinet experience',
        type: 'single_select',
        options,
        semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'fortinet' } },
        unit: { timeUnit: 'years' },
      }),
      ctx({
        answers: withAnswers(
          'experience.skill',
          answer('experience.skill', { skillId: 'fortinet' }, { months }),
        ),
      }),
    );

  it('maps years onto the band whose LABEL covers them, not onto an option valued with that number', () => {
    const result = expectResolved(
      years(48, [
        { value: '1', label: '0-1 years' },
        { value: '2', label: '1-2 years' },
        { value: '3', label: '2-3 years' },
        { value: '4', label: '8+ years' },
        { value: '5', label: '3-7 years' },
      ]),
    );
    expect(result.value).toBe('5');
    expect(result.display).toContain('3-7 years');
  });

  it('does not match a band stated in another unit', () => {
    // 4 years is not "0-6 months"; only the years band may match.
    const result = expectResolved(
      years(48, [
        { value: 'a', label: '0-6 months' },
        { value: 'b', label: '1-5 years' },
      ]),
    );
    expect(result.value).toBe('b');
    expectReview(
      years(48, [
        { value: 'a', label: '0-6 months' },
        { value: 'b', label: '6-12 months' },
      ]),
      'value_not_in_options',
    );
    // Written without a space, the unit is still read.
    expect(expectResolved(years(48, [{ value: 'a', label: '3-5yrs' }])).value).toBe('a');
  });

  it('never reads a number out of an option value', () => {
    const notice = question({
      label: 'Notice period',
      type: 'single_select',
      options: [
        { value: '30', label: 'Immediate' },
        { value: '60', label: '1 month' },
        { value: '90', label: '2 months' },
      ],
      semantic: { type: 'answer', key: 'notice_period' },
      unit: { timeUnit: 'days' },
    });
    const result = expectReview(resolveQuestion(notice, ctx()), 'value_not_in_options');
    expect(result.suggestion).toBe('30 days');
    const labelled: FormQuestion = {
      ...notice,
      options: [
        { value: 'a', label: 'Immediate' },
        { value: 'b', label: '30 days' },
        { value: 'c', label: '60 days' },
      ],
    };
    expect(expectResolved(resolveQuestion(labelled, ctx())).value).toBe('b');
  });

  it('does not interpret pay bands written with a magnitude suffix', () => {
    const pay = question({
      label: 'Expected monthly salary (AED, gross, base salary)',
      type: 'single_select',
      options: [
        { value: 'a', label: 'Under 10k' },
        { value: 'b', label: '10k-20k' },
        { value: 'c', label: '15+ lakh' },
      ],
      semantic: { type: 'answer', key: 'compensation.expected', scope: { country: 'AE' } },
      unit: { kind: 'expected', currency: 'AED', period: 'month', basis: 'gross', component: 'base' },
    });
    expectReview(resolveQuestion(pay, ctx()), 'value_not_in_options');
    const plain: FormQuestion = {
      ...pay,
      options: [
        { value: 'a', label: 'AED 5,000 - 9,999 per month' },
        { value: 'b', label: 'AED 10,000 - 19,999 per month' },
        { value: 'c', label: 'AED 10,000 - 19,999 per year' },
      ],
    };
    expect(expectResolved(resolveQuestion(plain, ctx())).value).toBe('b');
  });

  it('matches a text fact on the option label, and on a value only when the value is a word', () => {
    const location = (options: FormQuestion['options']): FormQuestion =>
      question({
        label: 'Current location',
        type: 'single_select',
        options,
        semantic: { type: 'profile', field: 'location' },
      });
    const byLabel = resolveQuestion(
      location([
        { value: '1', label: 'Bengaluru, India' },
        { value: '2', label: 'Pune, India' },
      ]),
      ctx(),
    );
    expect(expectResolved(byLabel).value).toBe('1');
    // The label wins over another option whose value happens to equal the text.
    const conflicting = resolveQuestion(
      location([
        { value: 'Bengaluru, India', label: 'Pune, India' },
        { value: 'blr', label: 'Bengaluru, India' },
      ]),
      ctx(),
    );
    expect(expectResolved(conflicting).value).toBe('blr');
    const byWordValue = resolveQuestion(location([{ value: 'bengaluru india', label: 'BLR' }]), ctx());
    expect(expectResolved(byWordValue).value).toBe('bengaluru india');
  });
});

// --- Finding 2: a label that only mentions a keyword is not answered ------------------------------

describe('the label classifier answers only when the whole label is that question', () => {
  it.each<[string, QuestionType]>([
    ['Do you require relocation assistance?', 'boolean'],
    ['If relocating, do you need relocation support from the company?', 'boolean'],
    ['Have you relocated before?', 'boolean'],
    ['Are you open to relocation outside the UAE?', 'boolean'],
    ['Would you relocate to Jebel Ali Free Zone?', 'boolean'],
    ['Are you willing to relocate to Abu Dhabi or Dubai?', 'boolean'],
    ['Are you currently located in Dubai or willing to relocate at your own cost?', 'boolean'],
    ['Is a relocation package required?', 'single_select'],
    ['How many years of total experience do you have in sales?', 'number'],
    ['Total years of experience managing people', 'number'],
    ['Overall experience in the banking domain (years)', 'number'],
    ['Years of experience managing teams (total)', 'number'],
    ['Total relevant experience in IT support (years)', 'number'],
    ['How many years of experience fitting windows and doors?', 'number'],
    ['Years of experience with call routing', 'number'],
    ['Years of experience with Fortinet and Sophos', 'number'],
    ['Email of your referee', 'text'],
    ['Phone number of your emergency contact', 'text'],
    ['Contact number of previous manager', 'text'],
    ['LinkedIn profile of your current manager', 'text'],
    ['Name of your current employer', 'text'],
    ['Reference email address', 'text'],
    ['Upload your passport copy (not CV)', 'file'],
    ['Upload cover letter or CV', 'file'],
    ['Certificates (not your resume)', 'file'],
    ['Do you accept the offered salary of AED 9,000 per month gross base? Expected answer yes', 'number'],
    ['Target bonus as % of expected base salary (AED per month gross)', 'number'],
    ['Is your expected salary (AED per month, gross, base) negotiable?', 'boolean'],
    ['Can you serve a notice period shorter than 30 days?', 'boolean'],
    ['Are you able to buy out your notice period?', 'single_select'],
  ])('does not answer "%s"', (label, type) => {
    expectNotAnswered(label, type);
  });

  it('never sends the total for a field of experience, even with a matching saved total', () => {
    const result = resolveQuestion(
      question({ label: 'How many years of total experience do you have in sales?', type: 'number' }),
      ctx(),
    );
    expectReview(result, 'unknown_semantics');
  });

  it.each<[string, QuestionType, string | number | boolean]>([
    ['Total years of experience', 'number', 6.5],
    ['Total experience (in years)', 'number', 6.5],
    ['How many years of experience do you have?', 'number', 6.5],
    ['How many years of Fortinet experience do you have?', 'number', 2.5],
    ['Years of hands-on Fortinet experience', 'number', 2.5],
    ['Are you willing to relocate to Dubai, UAE?', 'boolean', true],
    ['Are you willing to relocate?', 'boolean', true],
    ['Would you be willing to relocate to the job location?', 'boolean', true],
    ['Email', 'text', 'asha.verma@example.com'],
    ['Email address', 'text', 'asha.verma@example.com'],
    ['Your e-mail', 'text', 'asha.verma@example.com'],
    ['Phone number (with country code)', 'text', '+91 98765 43210'],
    ['Mobile', 'text', '+91 98765 43210'],
    ['LinkedIn profile', 'text', 'https://linkedin.example.com/in/asha-verma'],
    ['Full name', 'text', 'Asha Verma'],
    ['Expected monthly salary (AED, gross, base salary)', 'number', 15_000],
    ['Notice period (days)', 'number', 30],
    ['What is your notice period (months)?', 'number', 1],
    ['Upload your CV', 'file', 'asha-verma-cv.pdf'],
    ['CV (PDF or DOCX)', 'file', 'asha-verma-cv.pdf'],
    ['Resume/CV', 'file', 'asha-verma-cv.pdf'],
  ])('still answers the plain question "%s"', (label, type, value) => {
    expect(expectResolved(resolveQuestion(question({ label, type }), ctx())).value).toBe(value);
  });

  it('reads a named destination and never swaps in the job location for one it cannot read', () => {
    expect(classifyQuestionLabel('Are you willing to relocate to Riyadh?', 'boolean').semantic).toEqual({
      type: 'answer',
      key: 'relocation',
      scope: { country: 'SA', city: 'Riyadh' },
    });
    // Asha approved Dubai; a question about Riyadh is not answered from that.
    expectReview(
      resolveQuestion(question({ label: 'Are you willing to relocate to Riyadh?', type: 'boolean' }), ctx()),
      'missing_answer',
    );
  });
});

// --- Finding 3: sensitive wording wins over declared semantics; custom answers are free text only --

describe('sensitive wording is recognised whatever the form declares', () => {
  it.each([
    ['Do you have the legal right to live and work here?', 'work_authorization_attestation'],
    ['Do you hold a valid UAE residence permit?', 'work_authorization_attestation'],
    ['What is your current immigration status?', 'work_authorization_attestation'],
    ['Are you a UAE national?', 'work_authorization_attestation'],
    ['Passport number', 'work_authorization_attestation'],
    ['Do you have an Emirates ID?', 'work_authorization_attestation'],
    ['Do you have any health condition we should know about?', 'self_identification'],
    ['Do you have any medical condition?', 'self_identification'],
    ['Are you related to any Acme employee?', 'legal_declaration'],
    ['Do you have any relatives working at Acme?', 'legal_declaration'],
    ['Have you ever been dismissed from employment?', 'background_check'],
    ['Have you been subject to disciplinary action?', 'background_check'],
  ] as const)('"%s" is %s and is never answered from a saved custom answer', (label, sensitivity) => {
    expect(classifyQuestionLabel(label, 'text').sensitivity).toBe(sensitivity);
    const asked = question({ label, type: 'text' });
    expect(isSensitiveQuestion(asked)).toBe(true);
    const answers = [
      ...ashaAnswers(),
      answer('custom', { fingerprint: questionFingerprint(label) }, { text: 'Yes' }),
    ];
    expectReview(resolveQuestion(asked, ctx({ answers })), 'sensitive_confirmation_required');
  });

  it('reads the label even when a semantic is declared with sensitivity "none"', () => {
    const label = 'Do you require visa sponsorship?';
    const custom = question({ label, type: 'text', semantic: { type: 'answer', key: 'custom' } });
    const answers = [
      ...ashaAnswers(),
      answer('custom', { fingerprint: questionFingerprint(label) }, { text: 'No' }),
    ];
    expect(effectiveSensitivity(custom)).toBe('sponsorship_attestation');
    expect(isSensitiveQuestion(custom)).toBe(true);
    expectReview(resolveQuestion(custom, ctx({ answers })), 'sensitive_confirmation_required');

    const declaration = question({
      label: 'I declare my notice period is accurate (days)',
      type: 'number',
      semantic: { type: 'answer', key: 'notice_period' },
      unit: { timeUnit: 'days' },
    });
    expect(effectiveSensitivity(declaration)).toBe('legal_declaration');
    expectReview(resolveQuestion(declaration, ctx()), 'sensitive_confirmation_required');
  });

  it('keeps a declared sensitivity and does not flag ordinary declared questions', () => {
    expect(effectiveSensitivity(question({ label: 'Gender', type: 'text', sensitivity: 'terms' }))).toBe(
      'terms',
    );
    for (const label of [
      'Full name',
      'Email address',
      'Phone number (with country code)',
      'CV (PDF or DOCX)',
      'Are you willing to relocate to Dubai, UAE?',
      'Expected monthly salary (AED, gross, base salary)',
      'Notice period (days)',
      'Years of hands-on Fortinet experience',
      'Cover note (optional)',
      'Expected CTC (LPA: INR lakh per year, gross, total package)',
      'International experience (years)',
    ]) {
      expect(effectiveSensitivity(question({ label, type: 'text' })), label).toBe('none');
    }
  });

  it('reuses a saved custom answer only for free-text questions', () => {
    const label = 'Do you own a vehicle?';
    const answers = [
      ...ashaAnswers(),
      answer('custom', { fingerprint: questionFingerprint(label) }, { text: 'Yes' }),
    ];
    for (const type of ['text', 'textarea'] as const) {
      expect(expectResolved(resolveQuestion(question({ label, type }), ctx({ answers }))).value).toBe('Yes');
    }
    const options = [
      { value: 'yes', label: 'Yes' },
      { value: 'no', label: 'No' },
    ];
    for (const asked of [
      question({ label, type: 'boolean' }),
      question({ label, type: 'single_select', options }),
      question({ label, type: 'single_select', options, required: false }),
      question({ label, type: 'single_select', options, semantic: { type: 'answer', key: 'custom' } }),
    ]) {
      // Shown as a suggestion, decided by the candidate.
      expect(expectReview(resolveQuestion(asked, ctx({ answers })), 'reuse_not_permitted').suggestion).toBe(
        'Yes',
      );
    }
  });
});

// --- Finding 8: only confirmed profile values are sent -------------------------------------------

describe('profile fields send confirmed values only', () => {
  const phone = question({
    label: 'Phone number',
    type: 'text',
    semantic: { type: 'profile', field: 'phone' },
  });

  it('does not send an extracted value the candidate never confirmed', () => {
    const profile = ashaProfile();
    profile.contact.phone = { ...profile.contact.phone, confirmed: false, confidence: 0.3 };
    const result = expectReview(resolveQuestion(phone, ctx({ profile })), 'profile_field_missing');
    // Offered for confirmation, not sent.
    expect(result.suggestion).toBe('+91 98765 43210');
    expect(resolveQuestion({ ...phone, required: false }, ctx({ profile })).status).toBe('omitted');
  });

  it('sends a value the candidate typed, confirmed flag or not', () => {
    const profile = ashaProfile();
    profile.contact.phone = {
      value: '+971 50 000 0000',
      confidence: null,
      evidence: [],
      origin: 'user',
      confirmed: false,
    };
    expect(expectResolved(resolveQuestion(phone, ctx({ profile }))).value).toBe('+971 50 000 0000');
  });

  it('applies the same rule to the LinkedIn link and prefers a confirmed one', () => {
    const linkedin = question({
      label: 'LinkedIn profile',
      type: 'text',
      semantic: { type: 'profile', field: 'linkedin' },
    });
    const profile = ashaProfile();
    const [link] = profile.contact.links;
    if (link === undefined) throw new Error('fixture without a link');
    profile.contact.links = [{ ...link, confirmed: false }];
    expectReview(resolveQuestion(linkedin, ctx({ profile })), 'profile_field_missing');
    profile.contact.links = [
      { ...link, id: 'link-0', confirmed: false, url: 'https://linkedin.example.com/in/someone-else' },
      link,
    ];
    expect(expectResolved(resolveQuestion(linkedin, ctx({ profile }))).value).toBe(link.url);
  });
});

// --- Finding 11: a range is not typed into a one-line field ---------------------------------------

describe('a saved range and a single-figure question', () => {
  const range = withAnswers(
    'compensation.expected',
    answer(
      'compensation.expected',
      { country: 'AE' },
      {
        money: {
          type: 'range',
          min: 15_000,
          max: 18_000,
          currency: AED_MONTHLY.currency,
          period: 'month',
          basis: 'gross',
          component: 'base',
        },
        allowPeriodConversion: false,
      },
    ),
  );
  const salary = (type: QuestionType): FormQuestion =>
    question({
      label: 'Expected salary',
      type,
      semantic: { type: 'answer', key: 'compensation.expected', scope: { country: 'AE' } },
      unit: { kind: 'expected', currency: 'AED', period: 'month', basis: 'gross', component: 'base' },
    });

  it('asks for a text field as it does for a number field', () => {
    for (const type of ['text', 'number'] as const) {
      const result = expectReview(resolveQuestion(salary(type), ctx({ answers: range })), 'ambiguous_range');
      expect(result.suggestion).toContain('15,000');
    }
  });

  it('keeps the range as written for a free-text area', () => {
    expect(expectResolved(resolveQuestion(salary('textarea'), ctx({ answers: range }))).value).toBe(
      '15,000 - 18,000',
    );
  });
});
