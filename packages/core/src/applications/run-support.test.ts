// The contact an automatic application carries: draft answers first, then the approved profile.
import type { ProfileData } from '@jaa/contracts';
import { describe, expect, it } from 'vitest';

import type { ApplicationDraftRow } from './records';
import { buildSubmitRequest, submitContactOf } from './run-support';

function field(value: string | null) {
  return { value, confidence: 1, evidence: [], origin: 'user', confirmed: true };
}

function profileWith(contact: { fullName: string | null; email: string | null; phone: string | null }) {
  return {
    contact: {
      fullName: field(contact.fullName),
      email: field(contact.email),
      phone: field(contact.phone),
    },
  } as unknown as ProfileData;
}

const PHONE_QUESTION = {
  id: 'phone',
  label: 'Phone number',
  required: true,
  type: 'text',
  semantic: { type: 'profile', field: 'phone' },
  sensitivity: 'none',
};
const NOTICE_QUESTION = {
  id: 'notice',
  label: 'Notice period',
  required: true,
  type: 'text',
  sensitivity: 'none',
};

function draftOf(
  questions: readonly object[],
  resolved: readonly { questionId: string; value: unknown }[],
): ApplicationDraftRow {
  return {
    formRevision: 'rev-1',
    status: 'ready',
    expectedFields: questions,
    answers: {
      resolved: resolved.map((answer) => ({ ...answer, status: 'resolved', source: 'profile' })),
    },
  } as unknown as ApplicationDraftRow;
}

const CV = { filename: 'cv.pdf', sha256: 'AB'.repeat(32), bytes: new Uint8Array([1, 2, 3]) };
const TARGET = {
  job: { provider: 'sample_employer' as const, tenant: 'acme-demo', sourceJobId: 'se-1002' },
  idempotencyKey: `jaa-${'a'.repeat(40)}`,
  timeoutMs: 1_000,
};

describe('submitContactOf', () => {
  it('prefers the phone approved in the draft over the profile', () => {
    const draft = draftOf([PHONE_QUESTION], [{ questionId: 'phone', value: '+971 50 000 0000' }]);
    const profile = profileWith({ fullName: 'Asha Verma', email: 'asha@example.com', phone: '+91 1' });
    expect(submitContactOf(draft, profile)).toEqual({
      fullName: 'Asha Verma',
      email: 'asha@example.com',
      phone: '+971 50 000 0000',
    });
  });

  it('falls back to the approved profile, and reports a phone that is nowhere as null', () => {
    const draft = draftOf([NOTICE_QUESTION], [{ questionId: 'notice', value: '30 days' }]);
    expect(
      submitContactOf(draft, profileWith({ fullName: 'Asha', email: 'a@example.com', phone: ' +91 2 ' }))
        .phone,
    ).toBe('+91 2');
    expect(
      submitContactOf(draft, profileWith({ fullName: 'Asha', email: 'a@example.com', phone: '   ' })).phone,
    ).toBeNull();
  });

  it('ignores a blank draft value instead of sending it', () => {
    const draft = draftOf([PHONE_QUESTION], [{ questionId: 'phone', value: '  ' }]);
    const profile = profileWith({ fullName: 'Asha', email: 'a@example.com', phone: '+91 3' });
    expect(submitContactOf(draft, profile).phone).toBe('+91 3');
  });
});

describe('buildSubmitRequest', () => {
  it('carries the same contact as submitContactOf, phone null when there is none', () => {
    const draft = draftOf([NOTICE_QUESTION], [{ questionId: 'notice', value: '30 days' }]);
    const profile = profileWith({ fullName: 'Asha', email: 'a@example.com', phone: null });
    const request = buildSubmitRequest(draft, profile, CV, TARGET);
    expect(request.candidate).toEqual({ fullName: 'Asha', email: 'a@example.com', phone: null });
    expect(request.formRevision).toBe('rev-1');
    expect(request.answers).toEqual([{ questionId: 'notice', value: '30 days' }]);
    expect(request.resume.sha256).toBe('ab'.repeat(32));
  });

  it('refuses without a name or e-mail address', () => {
    const draft = draftOf([NOTICE_QUESTION], [{ questionId: 'notice', value: '30 days' }]);
    const profile = profileWith({ fullName: null, email: 'a@example.com', phone: '+91 4' });
    expect(() => buildSubmitRequest(draft, profile, CV, TARGET)).toThrow(
      expect.objectContaining({ code: 'conflict', details: { reason: 'contact_missing' } }),
    );
  });
});
