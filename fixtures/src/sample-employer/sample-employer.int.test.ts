import { createHash } from 'node:crypto';

import { DEFAULT_MAX_CV_BYTES, FormQuestionSchema } from '@jaa/contracts';
import type { FormQuestion } from '@jaa/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  ACME_DEMO_TENANT,
  SAMPLE_EMPLOYER_DEV_API_KEY,
  SAMPLE_EMPLOYER_FAILURE_MODES,
  SAMPLE_EMPLOYER_MAX_BODY_BYTES,
  SAMPLE_EMPLOYER_MAX_RESUME_BYTES,
  SAMPLE_EMPLOYER_QUESTION_IDS as Q,
  startSampleEmployer,
} from './index';
import type { SampleEmployer, SampleEmployerTenant } from './index';

const KEY = SAMPLE_EMPLOYER_DEV_API_KEY;
const TENANT = 'acme-demo';
const RESUME = Buffer.from('%PDF-1.7\nSynthetic CV of an invented person.\n%%EOF\n');
const RESUME_SHA256 = createHash('sha256').update(RESUME).digest('hex');
const NOW = new Date('2026-12-01T09:30:00.000Z');

const CANDIDATE = { fullName: 'Asha Verma', email: 'asha.verma@example.com', phone: '+91 98765 43210' };

interface JsonReply {
  status: number;
  headers: Headers;
  body: Record<string, unknown>;
}

let server: SampleEmployer;

beforeAll(async () => {
  server = await startSampleEmployer({ now: () => NOW });
});
afterAll(async () => {
  await server.close();
});
afterEach(() => {
  server.control.reset();
});

async function reply(response: Response): Promise<JsonReply> {
  return {
    status: response.status,
    headers: response.headers,
    body: (await response.json()) as Record<string, unknown>,
  };
}

function api(path: string, target: SampleEmployer = server): string {
  return `${target.url}/api/v1/tenants/${TENANT}${path}`;
}

async function getJson(url: string, key: string | null = KEY): Promise<JsonReply> {
  return reply(await fetch(url, { headers: key === null ? {} : { authorization: `Bearer ${key}` } }));
}

async function formOf(jobId: string): Promise<{ formRevision: string; questions: FormQuestion[] }> {
  const { status, body } = await getJson(api(`/jobs/${jobId}/form`));
  expect(status).toBe(200);
  return body as unknown as { formRevision: string; questions: FormQuestion[] };
}

function resumePart(): Record<string, unknown> {
  return { filename: 'asha-verma-cv.pdf', sha256: RESUME_SHA256, contentBase64: RESUME.toString('base64') };
}

/** A complete, valid application for the simple form (`se-1002`, `se-1007` to `se-1010`). */
function simpleApplication(
  formRevision: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    formRevision,
    answers: [
      { questionId: Q.fullName, value: CANDIDATE.fullName },
      { questionId: Q.email, value: CANDIDATE.email },
      { questionId: Q.phone, value: CANDIDATE.phone },
      { questionId: Q.relocation, value: 'yes' },
      { questionId: Q.expectedSalary, value: 12_000 },
      { questionId: Q.noticePeriodDays, value: 30 },
    ],
    candidate: CANDIDATE,
    resume: resumePart(),
    ...overrides,
  };
}

interface PostOptions {
  key?: string | null;
  idempotencyKey?: string | null;
  signal?: AbortSignal;
  target?: SampleEmployer;
}

async function post(jobId: string, body: unknown, options: PostOptions = {}): Promise<JsonReply> {
  const {
    key = KEY,
    idempotencyKey = 'jaa-0123456789abcdef0123456789abcdef01234567',
    target = server,
  } = options;
  const response = await fetch(api(`/jobs/${jobId}/applications`, target), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(key === null ? {} : { authorization: `Bearer ${key}` }),
      ...(idempotencyKey === null ? {} : { 'idempotency-key': idempotencyKey }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return reply(response);
}

async function submitSimple(jobId = 'se-1002', options: PostOptions = {}): Promise<JsonReply> {
  const { formRevision } = await formOf(jobId);
  return post(jobId, simpleApplication(formRevision), options);
}

function fieldsOf(body: Record<string, unknown>): { field: string; code: string; message: string }[] {
  return body['fields'] as { field: string; code: string; message: string }[];
}

describe('seeded tenant', () => {
  const jobs = new Map(ACME_DEMO_TENANT.jobs.map((job) => [job.id, job]));
  const question = (jobId: string, id: string): FormQuestion => {
    const found = jobs.get(jobId)?.questions.find((item) => item.id === id);
    if (!found) throw new Error(`no question ${id} on ${jobId}`);
    return found;
  };

  it('has the ten jobs of the specification', () => {
    expect(ACME_DEMO_TENANT.id).toBe(TENANT);
    expect(ACME_DEMO_TENANT.company).toBe('Acme Networks');
    expect([...jobs.keys()]).toEqual(Array.from({ length: 10 }, (_, index) => `se-${1001 + index}`));
    expect([...jobs.values()].filter((job) => job.status === 'closed').map((job) => job.id)).toEqual([
      'se-1005',
    ]);
    expect(jobs.get('se-1001')).toMatchObject({
      title: 'Network Engineer',
      city: 'Dubai',
      requisitionId: 'REQ-1042',
    });
    expect(jobs.get('se-1003')).toMatchObject({ title: 'AV Support Engineer', city: 'Abu Dhabi' });
    expect(jobs.get('se-1004')).toMatchObject({
      title: 'Network Security Engineer',
      city: 'Bengaluru',
      countryCode: 'IN',
    });
    expect(new Set([...jobs.values()].map((job) => job.requisitionId)).size).toBe(10);
  });

  it('declares forms that are valid contract questions with unique ids', () => {
    for (const job of jobs.values()) {
      const ids = job.questions.map((item) => item.id);
      expect(new Set(ids).size, job.id).toBe(ids.length);
      for (const item of job.questions) {
        expect(FormQuestionSchema.parse(item), `${job.id}/${item.id}`).toEqual(item);
      }
    }
  });

  it('accepts a CV exactly as large as the product allows', () => {
    expect(SAMPLE_EMPLOYER_MAX_RESUME_BYTES).toBe(DEFAULT_MAX_CV_BYTES);
    expect(SAMPLE_EMPLOYER_MAX_BODY_BYTES).toBeGreaterThan((DEFAULT_MAX_CV_BYTES * 4) / 3);
  });

  it('se-1001 asks two sensitive, required questions', () => {
    const ids = jobs.get('se-1001')?.questions.map((item) => item.id);
    expect(ids).toEqual([
      Q.fullName,
      Q.email,
      Q.phone,
      Q.resume,
      Q.relocation,
      Q.expectedSalary,
      Q.fortinetYears,
      Q.noticePeriodDays,
      Q.sponsorshipRequired,
      Q.accuracyDeclaration,
    ]);
    expect(question('se-1001', Q.sponsorshipRequired)).toMatchObject({
      required: true,
      sensitivity: 'sponsorship_attestation',
    });
    expect(question('se-1001', Q.accuracyDeclaration)).toMatchObject({
      required: true,
      sensitivity: 'legal_declaration',
    });
    expect(question('se-1001', Q.fortinetYears)).toMatchObject({
      semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'fortinet' } },
      unit: { timeUnit: 'years' },
    });
  });

  it('the simple form is fully declared and has nothing sensitive', () => {
    for (const jobId of ['se-1002', 'se-1007', 'se-1008', 'se-1009', 'se-1010']) {
      const job = jobs.get(jobId);
      expect(
        job?.questions.map((item) => item.id),
        jobId,
      ).toEqual([Q.fullName, Q.email, Q.phone, Q.resume, Q.relocation, Q.expectedSalary, Q.noticePeriodDays]);
      expect(job?.questions.every((item) => item.sensitivity === 'none' && item.semantic !== undefined)).toBe(
        true,
      );
      expect(question(jobId, Q.relocation).semantic).toEqual({
        type: 'answer',
        key: 'relocation',
        scope: { country: 'AE', city: job?.city },
      });
      expect(question(jobId, Q.expectedSalary).unit).toEqual({
        kind: 'expected',
        currency: 'AED',
        period: 'month',
        basis: 'gross',
        component: 'base',
        scale: 'unit',
      });
      expect(question(jobId, Q.noticePeriodDays)).toMatchObject({
        semantic: { type: 'answer', key: 'notice_period' },
        unit: { timeUnit: 'days' },
      });
    }
  });

  it('se-1003 asks for Crestron experience and an optional free-text note', () => {
    expect(question('se-1003', Q.crestronYears)).toMatchObject({
      required: true,
      semantic: { type: 'answer', key: 'experience.skill', scope: { skillId: 'crestron' } },
      unit: { timeUnit: 'years' },
    });
    const note = question('se-1003', Q.coverNote);
    expect(note).toMatchObject({ required: false, type: 'textarea' });
    expect(note.semantic).toBeUndefined();
  });

  it('se-1004 asks for CTC in lakh per annum and makes the current CTC optional', () => {
    expect(question('se-1004', Q.expectedCtcLpa)).toMatchObject({
      required: true,
      semantic: { type: 'answer', key: 'compensation.expected' },
      unit: {
        kind: 'expected',
        currency: 'INR',
        period: 'year',
        basis: 'gross',
        component: 'total',
        scale: 'lakh',
      },
    });
    expect(question('se-1004', Q.currentCtcLpa)).toMatchObject({
      required: false,
      semantic: { type: 'answer', key: 'compensation.current' },
      unit: { kind: 'current', currency: 'INR', period: 'year', scale: 'lakh' },
    });
  });

  it('se-1006 asks for a salary without stating the basis', () => {
    const unit = question('se-1006', Q.expectedSalary).unit;
    expect(unit).toEqual({ kind: 'expected', currency: 'AED', period: 'month' });
  });
});

describe('job listing', () => {
  it('lists every job without a key', async () => {
    const { status, body } = await getJson(api('/jobs'), null);
    expect(status).toBe(200);
    expect(body['generatedAt']).toBe(NOW.toISOString());
    const jobs = body['jobs'] as Record<string, unknown>[];
    expect(jobs).toHaveLength(10);
    expect(jobs[0]).toEqual({
      id: 'se-1001',
      requisitionId: 'REQ-1042',
      title: 'Network Engineer',
      company: 'Acme Networks',
      location: 'Dubai, UAE',
      city: 'Dubai',
      countryCode: 'AE',
      workMode: 'onsite',
      employmentType: 'full_time',
      description: expect.stringContaining('Fortinet FortiGate') as string,
      postedAt: '2026-11-18T06:00:00.000Z',
      updatedAt: '2026-11-25T06:00:00.000Z',
      jobUrl: `${server.url}/careers/acme-demo/jobs/se-1001`,
      applyUrl: `${server.url}/careers/acme-demo/jobs/se-1001/apply`,
      status: 'open',
      compensation: { min: 14_000, max: 18_000, currency: 'AED', period: 'month' },
    });
    expect(jobs.find((job) => job['id'] === 'se-1005')?.['status']).toBe('closed');
    expect(jobs.find((job) => job['id'] === 'se-1003')).not.toHaveProperty('compensation');
    expect(server.control.stats().listings).toBe(1);
  });

  it('answers 404 for an unknown tenant and 405 for a wrong method', async () => {
    expect((await getJson(`${server.url}/api/v1/tenants/nobody/jobs`)).status).toBe(404);
    expect((await getJson(`${server.url}/api/v1/tenants/__proto__/jobs`)).status).toBe(404);
    expect((await getJson(`${server.url}/api/v1/tenants/%E0%A4%A/jobs`)).status).toBe(404);
    const response = await fetch(api('/jobs'), { method: 'DELETE' });
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
    await response.body?.cancel();
  });
});

describe('form', () => {
  it('returns the revision and the questions for the tenant key', async () => {
    const { status, body } = await getJson(api('/jobs/se-1002/form'));
    expect(status).toBe(200);
    expect(body['jobId']).toBe('se-1002');
    expect(body['formRevision']).toMatch(/^r-[0-9a-f]{12}$/);
    expect(body['questions']).toEqual(ACME_DEMO_TENANT.jobs.find((job) => job.id === 'se-1002')?.questions);
    expect(server.control.stats().formReads).toBe(1);
  });

  it('needs the key', async () => {
    expect(await getJson(api('/jobs/se-1002/form'), null)).toMatchObject({
      status: 401,
      body: { error: 'invalid_key' },
    });
    expect(await getJson(api('/jobs/se-1002/form'), `${KEY}x`)).toMatchObject({
      status: 401,
      body: { error: 'invalid_key' },
    });
    const basic = await fetch(api('/jobs/se-1002/form'), { headers: { authorization: `Basic ${KEY}` } });
    expect(basic.status).toBe(401);
    await basic.body?.cancel();
  });

  it('answers 410 for a closed job and 404 for an unknown one', async () => {
    expect(await getJson(api('/jobs/se-1005/form'))).toMatchObject({
      status: 410,
      body: { error: 'job_closed' },
    });
    expect(await getJson(api('/jobs/se-9999/form'))).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    });
  });
});

describe('applications', () => {
  it('accepts a complete application with 201, the acceptance signal and a receipt', async () => {
    const { status, body } = await submitSimple();
    expect(status).toBe(201);
    expect(body).toEqual({
      status: 'accepted',
      receipt: { id: expect.stringMatching(/^rcpt_[0-9a-f]{24}$/) as string, acceptedAt: NOW.toISOString() },
      applicationId: expect.stringMatching(/^app_[0-9a-f]{24}$/) as string,
    });
    const stats = server.control.stats();
    expect(stats).toMatchObject({ totalPosts: 1, acceptedTotal: 1, replays: 0 });
    expect(stats.acceptedByKey).toEqual({ 'jaa-0123456789abcdef0123456789abcdef01234567': 1 });
  });

  it('keeps ids and hashes of an application, never answers, contact data or the file', async () => {
    const { body } = await submitSimple();
    const [record, ...rest] = server.control.applications();
    expect(rest).toEqual([]);
    expect(record).toEqual({
      applicationId: body['applicationId'],
      tenant: TENANT,
      jobId: 'se-1002',
      idempotencyKey: 'jaa-0123456789abcdef0123456789abcdef01234567',
      receipt: body['receipt'],
      formRevision: (await formOf('se-1002')).formRevision,
      questionIds: [
        Q.fullName,
        Q.email,
        Q.phone,
        Q.resume,
        Q.relocation,
        Q.expectedSalary,
        Q.noticePeriodDays,
      ],
      resumeSha256: RESUME_SHA256,
      resumeBytes: RESUME.length,
    });
    const kept = JSON.stringify([server.control.applications(), server.control.stats()]);
    for (const personal of [CANDIDATE.fullName, CANDIDATE.email, '98765', 'asha-verma-cv.pdf', '12000']) {
      expect(kept).not.toContain(personal);
    }
  });

  it('answers the same Idempotency-Key with 200, the original receipt and exactly one acceptance', async () => {
    const first = await submitSimple();
    const second = await submitSimple();
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ ...first.body, idempotentReplay: true });
    // A replay does not look at the new body at all: the first application stands.
    const third = await post('se-1002', { formRevision: 'whatever' });
    expect(third.status).toBe(200);
    expect(third.body['receipt']).toEqual(first.body['receipt']);

    const stats = server.control.stats();
    expect(stats).toMatchObject({ totalPosts: 3, acceptedTotal: 1, replays: 2 });
    expect(Object.values(stats.acceptedByKey)).toEqual([1]);
  });

  it('still replays after the job was closed or its form changed', async () => {
    const first = await submitSimple();
    server.control.setFormRevision('se-1002', 'rev-next');
    server.control.closeJob('se-1002');
    const second = await post('se-1002', simpleApplication('stale'));
    expect(second).toMatchObject({ status: 200, body: { status: 'accepted', idempotentReplay: true } });
    expect(second.body['receipt']).toEqual(first.body['receipt']);
  });

  it('creates one application per key', async () => {
    const a = await submitSimple('se-1002', { idempotencyKey: 'jaa-aaaaaaaaaaaaaaaaaaaa' });
    const b = await submitSimple('se-1007', { idempotencyKey: 'jaa-bbbbbbbbbbbbbbbbbbbb' });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body['receipt']).not.toEqual(b.body['receipt']);
    expect(server.control.stats().acceptedByKey).toEqual({
      'jaa-aaaaaaaaaaaaaaaaaaaa': 1,
      'jaa-bbbbbbbbbbbbbbbbbbbb': 1,
    });
  });

  it('refuses a key that was used for another job', async () => {
    await submitSimple('se-1002');
    const other = await submitSimple('se-1007');
    expect(other.status).toBe(422);
    expect(fieldsOf(other.body)).toEqual([
      expect.objectContaining({ field: 'headers.idempotency-key', code: 'key_reused' }),
    ]);
    expect(server.control.stats().acceptedTotal).toBe(1);
  });

  it('takes name, email and phone from the candidate when they are not answered', async () => {
    const { formRevision } = await formOf('se-1002');
    const body = simpleApplication(formRevision, {
      answers: [
        { questionId: Q.relocation, value: 'yes' },
        { questionId: Q.expectedSalary, value: 12_000 },
        { questionId: Q.noticePeriodDays, value: 30 },
        { questionId: Q.resume, value: 'asha-verma-cv.pdf' },
      ],
    });
    expect((await post('se-1002', body)).status).toBe(201);
  });

  it('accepts the sensitive form only with the declaration accepted', async () => {
    const { formRevision } = await formOf('se-1001');
    const answers = (declaration: boolean): unknown[] => [
      { questionId: Q.relocation, value: 'yes' },
      { questionId: Q.expectedSalary, value: 15_000 },
      { questionId: Q.fortinetYears, value: 4.5 },
      { questionId: Q.noticePeriodDays, value: 60 },
      { questionId: Q.sponsorshipRequired, value: 'yes' },
      { questionId: Q.accuracyDeclaration, value: declaration },
    ];
    const refused = await post('se-1001', simpleApplication(formRevision, { answers: answers(false) }));
    expect(refused.status).toBe(422);
    expect(fieldsOf(refused.body)).toEqual([
      expect.objectContaining({ field: `answers.${Q.accuracyDeclaration}`, code: 'must_be_accepted' }),
    ]);
    expect((await post('se-1001', simpleApplication(formRevision, { answers: answers(true) }))).status).toBe(
      201,
    );
  });

  it('accepts optional questions left out (se-1004 without the current CTC, se-1003 without a note)', async () => {
    const ctc = await post(
      'se-1004',
      simpleApplication((await formOf('se-1004')).formRevision, {
        answers: [{ questionId: Q.expectedCtcLpa, value: 18 }],
      }),
      { idempotencyKey: 'jaa-cccccccccccccccccccc' },
    );
    expect(ctc.status).toBe(201);
    const av = await post(
      'se-1003',
      simpleApplication((await formOf('se-1003')).formRevision, {
        answers: [{ questionId: Q.crestronYears, value: 2.5 }],
      }),
      { idempotencyKey: 'jaa-dddddddddddddddddddd' },
    );
    expect(av.status).toBe(201);
    expect(server.control.applications().map((record) => record.questionIds)).toEqual([
      [Q.fullName, Q.email, Q.phone, Q.resume, Q.expectedCtcLpa],
      [Q.fullName, Q.email, Q.phone, Q.resume, Q.crestronYears],
    ]);
  });

  describe('errors', () => {
    it('401 for a wrong or missing key, and nothing is stored', async () => {
      const { formRevision } = await formOf('se-1002');
      for (const key of [`${KEY}x`, 'short', null]) {
        expect(await post('se-1002', simpleApplication(formRevision), { key })).toMatchObject({
          status: 401,
          body: { error: 'invalid_key' },
        });
      }
      expect(server.control.stats()).toMatchObject({ totalPosts: 3, acceptedTotal: 0 });
    });

    it('403 once the key is revoked', async () => {
      const { formRevision } = await formOf('se-1002');
      server.control.revokeKey();
      const expected = { status: 403, body: { error: 'grant_revoked' } };
      expect(await post('se-1002', simpleApplication(formRevision))).toMatchObject(expected);
      expect(await getJson(api('/jobs/se-1002/form'))).toMatchObject(expected);
      expect(await getJson(api('/applications/by-idempotency-key/jaa-0123456789abcdef'))).toMatchObject(
        expected,
      );
      // A wrong key stays a 401, and the public listing still works.
      expect((await getJson(api('/jobs/se-1002/form'), 'not-the-key-not-the-key')).status).toBe(401);
      expect((await getJson(api('/jobs'), null)).status).toBe(200);
    });

    it('410 for a closed job', async () => {
      const { formRevision } = await formOf('se-1002');
      expect(await post('se-1005', simpleApplication('any'))).toMatchObject({
        status: 410,
        body: { error: 'job_closed' },
      });
      expect(server.control.closeJob('se-1002')).toBe(true);
      expect(await post('se-1002', simpleApplication(formRevision))).toMatchObject({
        status: 410,
        body: { error: 'job_closed' },
      });
      expect(await getJson(api('/jobs/se-1002/form'))).toMatchObject({ status: 410 });
      const listing = await getJson(api('/jobs'), null);
      expect(
        (listing.body['jobs'] as Record<string, unknown>[]).find((job) => job['id'] === 'se-1002')?.[
          'status'
        ],
      ).toBe('closed');
      expect(server.control.closeJob('se-9999')).toBe(false);
    });

    it('409 with the current revision when the form changed', async () => {
      const { formRevision } = await formOf('se-1002');
      expect(server.control.setFormRevision('se-1002', 'rev-2')).toBe(true);
      expect(server.control.setFormRevision('se-9999', 'rev-2')).toBe(false);
      expect(await post('se-1002', simpleApplication(formRevision))).toEqual(
        expect.objectContaining({
          status: 409,
          body: { error: 'form_revision_mismatch', currentRevision: 'rev-2' },
        }),
      );
      expect((await formOf('se-1002')).formRevision).toBe('rev-2');
      expect((await post('se-1002', simpleApplication('rev-2'))).status).toBe(201);
    });

    it('404 for an unknown job or tenant', async () => {
      expect((await post('se-9999', simpleApplication('any'))).status).toBe(404);
      const response = await fetch(`${server.url}/api/v1/tenants/nobody/jobs/se-1002/applications`, {
        method: 'POST',
        headers: { authorization: `Bearer ${KEY}`, 'idempotency-key': 'jaa-0123456789abcdef' },
        body: '{}',
      });
      expect(response.status).toBe(404);
      await response.body?.cancel();
    });

    it('422 lists every invalid field without repeating what was sent', async () => {
      const { formRevision } = await formOf('se-1002');
      const secretEmail = 'not-an-email-PRIVATE';
      const { status, body } = await post('se-1002', {
        formRevision,
        answers: [
          { questionId: Q.relocation, value: 'maybe' },
          { questionId: Q.expectedSalary, value: '12000' },
          { questionId: Q.email, value: secretEmail },
        ],
        candidate: { fullName: 'Asha Verma', email: secretEmail, phone: '+91 98765 43210' },
        resume: { filename: '../cv.pdf', sha256: 'abc', contentBase64: 'not base64!' },
      });
      expect(status).toBe(422);
      expect(body['error']).toBe('validation_failed');
      const fields = fieldsOf(body);
      expect(fields.map((item) => `${item.field}:${item.code}`).sort()).toEqual(
        [
          'candidate.email:invalid',
          'resume.filename:invalid',
          'resume.sha256:invalid',
          'resume.contentBase64:invalid',
          `answers.${Q.fullName}:required`,
          `answers.${Q.email}:invalid`,
          `answers.${Q.phone}:required`,
          `answers.${Q.relocation}:not_an_option`,
          `answers.${Q.expectedSalary}:invalid_type`,
          `answers.${Q.noticePeriodDays}:required`,
        ].sort(),
      );
      expect(JSON.stringify(body)).not.toContain('PRIVATE');
      expect(server.control.stats().acceptedTotal).toBe(0);
    });

    it('422 for a missing CV, a hash that does not match, an unknown question and a repeated answer', async () => {
      const { formRevision } = await formOf('se-1002');
      const noResume = await post('se-1002', simpleApplication(formRevision, { resume: undefined }));
      expect(fieldsOf(noResume.body).map((item) => item.field)).toEqual(['resume', `answers.${Q.resume}`]);

      const wrongHash = await post(
        'se-1002',
        simpleApplication(formRevision, { resume: { ...resumePart(), sha256: 'a'.repeat(64) } }),
      );
      expect(wrongHash.status).toBe(422);
      expect(fieldsOf(wrongHash.body)).toEqual([
        expect.objectContaining({ field: 'resume.sha256', code: 'mismatch' }),
      ]);

      const extra = simpleApplication(formRevision);
      (extra['answers'] as unknown[]).push(
        { questionId: 'favourite_colour', value: 'blue' },
        { questionId: Q.relocation, value: 'no' },
      );
      const unknown = await post('se-1002', extra);
      expect(unknown.status).toBe(422);
      expect(
        fieldsOf(unknown.body)
          .map((item) => item.code)
          .sort(),
      ).toEqual(['duplicate', 'unknown_question']);
      expect(JSON.stringify(unknown.body)).not.toContain('favourite_colour');
    });

    it('422 for a missing or malformed Idempotency-Key or formRevision', async () => {
      const { formRevision } = await formOf('se-1002');
      const missing = await post('se-1002', simpleApplication(formRevision), { idempotencyKey: null });
      expect(missing.status).toBe(422);
      expect(fieldsOf(missing.body)).toEqual([
        expect.objectContaining({ field: 'headers.idempotency-key', code: 'required' }),
      ]);
      const malformed = await post('se-1002', simpleApplication(formRevision), {
        idempotencyKey: 'too short',
      });
      expect(fieldsOf(malformed.body)).toEqual([
        expect.objectContaining({ field: 'headers.idempotency-key', code: 'invalid' }),
      ]);
      const noRevision = await post('se-1002', simpleApplication(formRevision, { formRevision: undefined }));
      expect(fieldsOf(noRevision.body)).toEqual([
        expect.objectContaining({ field: 'formRevision', code: 'required' }),
      ]);
      expect((await post('se-1002', [1, 2, 3])).status).toBe(422);
    });

    it('400 for a body that is not JSON', async () => {
      expect(await post('se-1002', '{"formRevision":')).toMatchObject({
        status: 400,
        body: { error: 'invalid_json' },
      });
    });

    it('413 for a body over the limit and 422 for a CV over the limit', async () => {
      const { formRevision } = await formOf('se-1002');
      const tooLargeBody = JSON.stringify(
        simpleApplication(formRevision, {
          resume: { ...resumePart(), contentBase64: 'A'.repeat(SAMPLE_EMPLOYER_MAX_BODY_BYTES) },
        }),
      );
      expect(await post('se-1002', tooLargeBody)).toMatchObject({
        status: 413,
        body: { error: 'payload_too_large', maxBytes: SAMPLE_EMPLOYER_MAX_BODY_BYTES },
      });

      // One byte over the CV limit still fits into the body limit: it is refused as a field.
      const big = Buffer.alloc(SAMPLE_EMPLOYER_MAX_RESUME_BYTES + 1, 0x20);
      const overCv = await post(
        'se-1002',
        simpleApplication(formRevision, {
          resume: {
            filename: 'big.pdf',
            sha256: createHash('sha256').update(big).digest('hex'),
            contentBase64: big.toString('base64'),
          },
        }),
      );
      expect(overCv.status).toBe(422);
      expect(fieldsOf(overCv.body)).toEqual([
        expect.objectContaining({ field: 'resume.contentBase64', code: 'too_large' }),
      ]);

      const exact = Buffer.alloc(SAMPLE_EMPLOYER_MAX_RESUME_BYTES, 0x20);
      const atLimit = await post(
        'se-1002',
        simpleApplication(formRevision, {
          resume: {
            filename: 'max.pdf',
            sha256: createHash('sha256').update(exact).digest('hex'),
            contentBase64: exact.toString('base64'),
          },
        }),
      );
      expect(atLimit.status).toBe(201);
      expect(server.control.applications()[0]?.resumeBytes).toBe(SAMPLE_EMPLOYER_MAX_RESUME_BYTES);
    });
  });
});

describe('lookup by idempotency key', () => {
  const lookupUrl = (key: string): string => api(`/applications/by-idempotency-key/${key}`);

  it('returns the receipt of an accepted application and 404 otherwise', async () => {
    const accepted = await submitSimple();
    const found = await getJson(lookupUrl('jaa-0123456789abcdef0123456789abcdef01234567'));
    expect(found.status).toBe(200);
    expect(found.body).toEqual(accepted.body);
    expect(await getJson(lookupUrl('jaa-ffffffffffffffffffff'))).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(server.control.stats().lookups).toBe(2);
  });

  it('needs the key', async () => {
    expect((await getJson(lookupUrl('jaa-0123456789abcdef'), null)).status).toBe(401);
  });

  it('answers 503 when reconciliation is disabled', async () => {
    await submitSimple();
    server.control.disableReconcile();
    const response = await getJson(lookupUrl('jaa-0123456789abcdef0123456789abcdef01234567'));
    expect(response).toMatchObject({ status: 503, body: { error: 'unavailable' } });
    expect(response.headers.get('retry-after')).toBe('30');
  });
});

describe('control: failure modes', () => {
  const key = 'jaa-0123456789abcdef0123456789abcdef01234567';
  const lookup = (): Promise<JsonReply> => getJson(api(`/applications/by-idempotency-key/${key}`));

  it('knows the five modes of the specification', () => {
    expect([...SAMPLE_EMPLOYER_FAILURE_MODES]).toEqual([
      'timeout_after_accept',
      'accept_without_signal',
      'http_500',
      'drop_connection_before_processing',
      'rate_limited',
    ]);
    // @ts-expect-error -- an unknown mode is a programming error
    expect(() => server.control.failNext('explode')).toThrow(TypeError);
    expect(() => server.control.failNext('http_500', { times: 0 })).toThrow(RangeError);
  });

  it('http_500: answers 500 once, stores nothing, and the retry is accepted', async () => {
    server.control.failNext('http_500');
    expect(server.control.stats().pendingFailures).toEqual(['http_500']);
    expect(await submitSimple()).toMatchObject({ status: 500, body: { error: 'internal_error' } });
    expect((await lookup()).status).toBe(404);
    expect((await submitSimple()).status).toBe(201);
    expect(server.control.stats()).toMatchObject({ totalPosts: 2, acceptedTotal: 1, pendingFailures: [] });
  });

  it('rate_limited: answers 429 with the wait, stores nothing', async () => {
    server.control.failNext('rate_limited', { retryAfterSeconds: 7 });
    const limited = await submitSimple();
    expect(limited).toMatchObject({ status: 429, body: { error: 'rate_limited', retryAfterSeconds: 7 } });
    expect(limited.headers.get('retry-after')).toBe('7');
    expect((await lookup()).status).toBe(404);
    expect((await submitSimple()).status).toBe(201);
  });

  it('drop_connection_before_processing: the connection dies and nothing was received', async () => {
    server.control.failNext('drop_connection_before_processing');
    await expect(submitSimple()).rejects.toThrow();
    expect(server.control.stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 0 });
    expect((await lookup()).status).toBe(404);
    expect((await submitSimple()).status).toBe(201);
    expect(server.control.stats().acceptedByKey).toEqual({ [key]: 1 });
  });

  it('accept_without_signal: HTTP 200 without the acceptance signal, but the application exists', async () => {
    server.control.failNext('accept_without_signal');
    const response = await submitSimple();
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty('status');
    expect(response.body).not.toHaveProperty('receipt');
    const found = await lookup();
    expect(found).toMatchObject({ status: 200, body: { status: 'accepted' } });
    // The retry with the same key is a replay: still exactly one acceptance.
    const retry = await submitSimple();
    expect(retry).toMatchObject({ status: 200, body: { idempotentReplay: true } });
    expect(retry.body['receipt']).toEqual(found.body['receipt']);
    expect(server.control.stats()).toMatchObject({ acceptedTotal: 1, acceptedByKey: { [key]: 1 } });
  });

  it('timeout_after_accept: stores the application and never answers', async () => {
    server.control.failNext('timeout_after_accept');
    await expect(submitSimple('se-1002', { signal: AbortSignal.timeout(400) })).rejects.toThrow();
    expect(server.control.stats()).toMatchObject({ totalPosts: 1, acceptedTotal: 1 });
    const found = await lookup();
    expect(found).toMatchObject({ status: 200, body: { status: 'accepted' } });
    const retry = await submitSimple();
    expect(retry).toMatchObject({ status: 200, body: { idempotentReplay: true } });
    expect(server.control.stats()).toMatchObject({
      totalPosts: 2,
      acceptedTotal: 1,
      acceptedByKey: { [key]: 1 },
    });
  });

  it('timeout_after_accept does not hold back an answer that is not an acceptance', async () => {
    server.control.failNext('timeout_after_accept');
    expect(
      (await post('se-1002', simpleApplication('stale'), { signal: AbortSignal.timeout(2000) })).status,
    ).toBe(409);
  });

  it('queues modes in order and for several requests', async () => {
    server.control.failNext('http_500', { times: 2 });
    server.control.failNext('rate_limited');
    expect(server.control.stats().pendingFailures).toEqual(['http_500', 'http_500', 'rate_limited']);
    const statuses = [];
    for (let attempt = 0; attempt < 4; attempt += 1) statuses.push((await submitSimple()).status);
    expect(statuses).toEqual([500, 500, 429, 201]);
  });

  it('reset: back to the seeded state', async () => {
    await submitSimple();
    server.control.failNext('http_500');
    server.control.setFormRevision('se-1002', 'rev-2');
    server.control.closeJob('se-1007');
    server.control.revokeKey();
    server.control.disableReconcile();
    server.control.reset();

    expect(server.control.stats()).toEqual({
      totalPosts: 0,
      acceptedTotal: 0,
      acceptedByKey: {},
      replays: 0,
      listings: 0,
      formReads: 0,
      lookups: 0,
      manualSubmissions: 0,
      pendingFailures: [],
      keyRevoked: false,
      reconcileDisabled: false,
    });
    expect(server.control.applications()).toEqual([]);
    expect((await formOf('se-1002')).formRevision).toMatch(/^r-/);
    expect((await lookup()).status).toBe(404);
    expect((await submitSimple('se-1007')).status).toBe(201);
  });
});

describe('control over HTTP', () => {
  async function command(
    target: SampleEmployer,
    body: unknown,
    key: string | null = KEY,
  ): Promise<JsonReply> {
    return reply(
      await fetch(`${target.url}/__control`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key === null ? {} : { authorization: `Bearer ${key}` }),
        },
        body: JSON.stringify(body),
      }),
    );
  }

  it('does not exist unless it is enabled', async () => {
    expect(await command(server, { action: 'stats' })).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    });
  });

  it('drives every control when enabled', async () => {
    const controlled = await startSampleEmployer({ enableControl: true });
    try {
      expect((await command(controlled, { action: 'stats' }, null)).status).toBe(401);
      expect((await command(controlled, { action: 'dance' })).status).toBe(400);
      expect((await command(controlled, { action: 'failNext', mode: 'explode' })).status).toBe(400);
      expect((await command(controlled, { action: 'failNext', mode: 'http_500', times: -1 })).status).toBe(
        400,
      );

      const queued = await command(controlled, { action: 'failNext', mode: 'http_500' });
      expect(queued).toMatchObject({
        status: 200,
        body: { ok: true, stats: { pendingFailures: ['http_500'] } },
      });
      expect((await submitSimple('se-1002', { target: controlled })).status).toBe(500);

      expect(
        (await command(controlled, { action: 'setFormRevision', jobId: 'se-1002', revision: 'rev-9' })).body[
          'ok'
        ],
      ).toBe(true);
      expect(
        (await command(controlled, { action: 'setFormRevision', jobId: 'nope', revision: 'rev-9' })).body[
          'ok'
        ],
      ).toBe(false);
      expect((await post('se-1002', simpleApplication('rev-9'), { target: controlled })).status).toBe(201);

      expect((await command(controlled, { action: 'closeJob', jobId: 'se-1007' })).body['ok']).toBe(true);
      expect(
        (
          await post('se-1007', simpleApplication('x'), {
            target: controlled,
            idempotencyKey: 'jaa-eeeeeeeeeeeeeeeeeeee',
          })
        ).status,
      ).toBe(410);

      await command(controlled, { action: 'disableReconcile' });
      expect(
        (await getJson(api('/applications/by-idempotency-key/jaa-eeeeeeeeeeeeeeeeeeee', controlled))).status,
      ).toBe(503);

      await command(controlled, { action: 'revokeKey' });
      expect((await getJson(api('/jobs/se-1002/form', controlled))).status).toBe(403);

      const stats = await command(controlled, { action: 'stats' });
      expect(stats.body['stats']).toMatchObject({
        acceptedTotal: 1,
        totalPosts: 3,
        keyRevoked: true,
        reconcileDisabled: true,
      });
      // Never the stored applications: the endpoint reports numbers only.
      expect(JSON.stringify(stats.body)).not.toContain('rcpt_');

      const reset = await command(controlled, { action: 'reset' });
      expect(reset.body['stats']).toMatchObject({ acceptedTotal: 0, totalPosts: 0, keyRevoked: false });
      expect((await getJson(api('/jobs/se-1002/form', controlled))).status).toBe(200);
    } finally {
      await controlled.close();
    }
  });
});

describe('careers pages', () => {
  async function page(
    path: string,
    init?: RequestInit,
  ): Promise<{ status: number; html: string; headers: Headers }> {
    const response = await fetch(`${server.url}${path}`, init);
    return { status: response.status, html: await response.text(), headers: response.headers };
  }

  function applicationForm(overrides: Record<string, string | null> = {}): FormData {
    const form = new FormData();
    const values: Record<string, string | null> = {
      [`q.${Q.fullName}`]: CANDIDATE.fullName,
      [`q.${Q.email}`]: CANDIDATE.email,
      [`q.${Q.phone}`]: CANDIDATE.phone,
      [`q.${Q.relocation}`]: 'yes',
      [`q.${Q.expectedSalary}`]: '12000',
      [`q.${Q.noticePeriodDays}`]: '30',
      ...overrides,
    };
    for (const [name, value] of Object.entries(values)) if (value !== null) form.set(name, value);
    form.set(`q.${Q.resume}`, new Blob([RESUME], { type: 'application/pdf' }), 'asha-verma-cv.pdf');
    return form;
  }

  it('lists the jobs as plain HTML without scripts', async () => {
    const { status, html, headers } = await page('/careers/acme-demo');
    expect(status).toBe(200);
    expect(headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<h1>Open positions at Acme Networks</h1>');
    expect(html).toContain(`<a href="${server.url}/careers/acme-demo/jobs/se-1002">IT Support Engineer</a>`);
    expect(html.match(/<li>/g)).toHaveLength(10);
    expect(html).toContain('Helpdesk Technician</a> <strong>(closed)</strong>');
    expect(html.toLowerCase()).not.toContain('<script');
    expect(html).not.toMatch(/\son[a-z]+=/);
  });

  it('shows a job with a link to its form, and a closed job without one', async () => {
    const open = await page('/careers/acme-demo/jobs/se-1001');
    expect(open.status).toBe(200);
    expect(open.html).toContain('<h1>Network Engineer</h1>');
    expect(open.html).toContain('Requisition REQ-1042');
    expect(open.html).toContain('Salary: AED 14000 to 18000 per month');
    expect(open.html).toContain(`href="${server.url}/careers/acme-demo/jobs/se-1001/apply"`);
    const closed = await page('/careers/acme-demo/jobs/se-1005');
    expect(closed.status).toBe(200);
    expect(closed.html).toContain('This position is closed');
    expect(closed.html).not.toContain('/apply');
    expect((await page('/careers/acme-demo/jobs/se-9999')).status).toBe(404);
    expect((await page('/careers/nobody')).status).toBe(404);
  });

  it('renders a labelled control for every question', async () => {
    const { status, html } = await page('/careers/acme-demo/jobs/se-1001/apply');
    expect(status).toBe(200);
    expect(html).toContain(
      `<form method="post" action="${server.url}/careers/acme-demo/jobs/se-1001/apply" enctype="multipart/form-data">`,
    );
    const questions = ACME_DEMO_TENANT.jobs.find((job) => job.id === 'se-1001')?.questions ?? [];
    for (const item of questions) {
      expect(html, item.id).toContain(`name="q.${item.id}"`);
      expect(html, item.id).toContain(`<label for="q-${item.id}">`);
    }
    expect(html).toContain(
      '<input type="email" id="q-email" name="q.email" value="" autocomplete="email" maxlength="254" required>',
    );
    expect(html).toContain('<input type="file" id="q-resume" name="q.resume" accept=".pdf,.docx" required>');
    expect(html).toContain(
      '<input type="checkbox" id="q-accuracy_declaration" name="q.accuracy_declaration" value="true" required>',
    );
    expect(html).toContain('<button class="button" type="submit">Send application</button>');
    expect(html.toLowerCase()).not.toContain('<script');
    expect((await page('/careers/acme-demo/jobs/se-1005/apply')).status).toBe(410);
  });

  it('accepts a posted form and shows a confirmation', async () => {
    const { status, html } = await page('/careers/acme-demo/jobs/se-1002/apply', {
      method: 'POST',
      body: applicationForm(),
    });
    expect(status).toBe(200);
    expect(html).toContain('<h1>Application received</h1>');
    expect(html).toMatch(/<strong id="reference">SE-M-[0-9A-F]{8}<\/strong>/);
    expect(html).not.toContain(CANDIDATE.email);
    // A manual application is confirmed but is not one of the API's accepted applications.
    expect(server.control.stats()).toMatchObject({ manualSubmissions: 1, acceptedTotal: 0, totalPosts: 0 });
  });

  it('shows what is wrong with a posted form and keeps the typed values', async () => {
    const form = applicationForm({
      [`q.${Q.email}`]: 'not-an-email',
      [`q.${Q.expectedSalary}`]: 'a lot',
      [`q.${Q.relocation}`]: null,
    });
    form.delete(`q.${Q.resume}`);
    const { status, html } = await page('/careers/acme-demo/jobs/se-1002/apply', {
      method: 'POST',
      body: form,
    });
    expect(status).toBe(422);
    expect(html).toContain('<div class="errors" role="alert">');
    expect(html).toContain('<li>Email address: This is not a valid email address.</li>');
    expect(html).toContain('<li>Expected monthly salary (AED, gross, base salary): Expected a number.</li>');
    expect(html).toContain('<li>CV (PDF or DOCX): A CV file is required.</li>');
    expect(html).toContain('UAE?: This question is required.</li>');
    expect(html).toContain('value="Asha Verma"');
    expect(server.control.stats().manualSubmissions).toBe(0);
  });

  it('requires the declaration of the sensitive form to be ticked', async () => {
    const base = {
      [`q.${Q.fortinetYears}`]: '4.5',
      [`q.${Q.sponsorshipRequired}`]: 'yes',
      [`q.${Q.expectedSalary}`]: '15000',
    };
    const refused = await page('/careers/acme-demo/jobs/se-1001/apply', {
      method: 'POST',
      body: applicationForm(base),
    });
    expect(refused.status).toBe(422);
    expect(refused.html).toContain('This declaration must be accepted.');
    const accepted = await page('/careers/acme-demo/jobs/se-1001/apply', {
      method: 'POST',
      body: applicationForm({ ...base, [`q.${Q.accuracyDeclaration}`]: 'true' }),
    });
    expect(accepted.status).toBe(200);
  });

  it('refuses a form for a closed job and a body it cannot read', async () => {
    server.control.closeJob('se-1002');
    expect(
      (await page('/careers/acme-demo/jobs/se-1002/apply', { method: 'POST', body: applicationForm() }))
        .status,
    ).toBe(410);
    const unreadable = await page('/careers/acme-demo/jobs/se-1007/apply', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello',
    });
    expect(unreadable.status).toBe(400);
    const urlEncoded = await page('/careers/acme-demo/jobs/se-1007/apply', {
      method: 'POST',
      body: new URLSearchParams({ [`q.${Q.fullName}`]: 'Asha Verma' }),
    });
    expect(urlEncoded.status).toBe(422);
  });
});

describe('options', () => {
  const tenant: SampleEmployerTenant = {
    id: 'globex-demo',
    company: 'Globex <Systems> & "Co"',
    jobs: [
      {
        id: 'gx-1',
        requisitionId: 'GX-REQ-1',
        title: '<script>alert(1)</script> Engineer',
        location: 'Pune, India',
        city: 'Pune',
        countryCode: 'IN',
        workMode: 'remote',
        employmentType: 'contract',
        description: 'Line one <b>bold</b>.\n\nLine two.',
        postedAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
        status: 'open',
        questions: [
          { id: 'start', label: 'Earliest start date', required: true, type: 'date', sensitivity: 'none' },
          {
            id: 'shifts',
            label: 'Shifts you can work',
            required: false,
            type: 'multi_select',
            options: [
              { value: 'day', label: 'Day' },
              { value: 'night', label: 'Night' },
            ],
            sensitivity: 'none',
          },
          {
            id: 'on_call',
            label: 'Can you be on call?',
            required: true,
            type: 'boolean',
            sensitivity: 'none',
          },
        ],
      },
    ],
  };

  it('serves custom tenants, a custom key and a public base URL', async () => {
    const custom = await startSampleEmployer({
      tenants: [tenant],
      apiKey: 'a-generated-key-of-enough-length',
      publicBaseUrl: 'https://staging.example/fixtures/sample-employer/',
    });
    try {
      const listing = await getJson(`${custom.url}/api/v1/tenants/globex-demo/jobs`, null);
      expect((listing.body['jobs'] as Record<string, unknown>[])[0]).toMatchObject({
        id: 'gx-1',
        company: tenant.company,
        jobUrl: 'https://staging.example/fixtures/sample-employer/careers/globex-demo/jobs/gx-1',
        applyUrl: 'https://staging.example/fixtures/sample-employer/careers/globex-demo/jobs/gx-1/apply',
      });
      expect((await getJson(`${custom.url}/api/v1/tenants/acme-demo/jobs`, null)).status).toBe(404);

      const formUrl = `${custom.url}/api/v1/tenants/globex-demo/jobs/gx-1/form`;
      expect((await getJson(formUrl, KEY)).status).toBe(401);
      const form = await getJson(formUrl, 'a-generated-key-of-enough-length');
      expect(form.status).toBe(200);

      const send = async (answers: unknown[], idempotencyKey: string): Promise<JsonReply> =>
        reply(
          await fetch(`${custom.url}/api/v1/tenants/globex-demo/jobs/gx-1/applications`, {
            method: 'POST',
            headers: {
              authorization: 'Bearer a-generated-key-of-enough-length',
              'idempotency-key': idempotencyKey,
            },
            body: JSON.stringify({
              formRevision: form.body['formRevision'],
              answers,
              candidate: CANDIDATE,
              resume: resumePart(),
            }),
          }),
        );
      const bad = await send(
        [
          { questionId: 'start', value: '2027-02-30' },
          { questionId: 'shifts', value: ['day', 'weekend'] },
          { questionId: 'on_call', value: 'yes' },
        ],
        'jaa-1111111111111111',
      );
      expect(fieldsOf(bad.body).map((item) => `${item.field}:${item.code}`)).toEqual([
        'answers.start:invalid',
        'answers.shifts:not_an_option',
        'answers.on_call:invalid_type',
      ]);
      const good = await send(
        [
          { questionId: 'start', value: '2027-02-01' },
          { questionId: 'shifts', value: ['day', 'night'] },
          { questionId: 'on_call', value: false },
        ],
        'jaa-1111111111111111',
      );
      expect(good.status).toBe(201);
    } finally {
      await custom.close();
    }
  });

  it('escapes everything it prints into a page', async () => {
    const custom = await startSampleEmployer({ tenants: [tenant] });
    try {
      for (const path of [
        '/careers/globex-demo',
        '/careers/globex-demo/jobs/gx-1',
        '/careers/globex-demo/jobs/gx-1/apply',
      ]) {
        const html = await (await fetch(`${custom.url}${path}`)).text();
        expect(html, path).not.toContain('<script>');
        expect(html, path).not.toContain('<Systems>');
        expect(html, path).toContain('Globex &lt;Systems&gt; &amp; &quot;Co&quot;');
      }
      const detail = await (await fetch(`${custom.url}/careers/globex-demo/jobs/gx-1`)).text();
      expect(detail).toContain('<p>Line one &lt;b&gt;bold&lt;/b&gt;.</p>');

      const form = new FormData();
      form.set('q.start', '"><script>alert(1)</script>');
      form.set('q.on_call', 'true');
      const posted = await fetch(`${custom.url}/careers/globex-demo/jobs/gx-1/apply`, {
        method: 'POST',
        body: form,
      });
      const html = await posted.text();
      expect(posted.status).toBe(422);
      expect(html).not.toContain('<script>');
      expect(html).toContain('value="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');

      const ok = new FormData();
      ok.set('q.start', '2027-01-15');
      ok.append('q.shifts', 'day');
      ok.append('q.shifts', 'night');
      ok.set('q.on_call', 'false');
      expect(
        (await fetch(`${custom.url}/careers/globex-demo/jobs/gx-1/apply`, { method: 'POST', body: ok }))
          .status,
      ).toBe(200);
    } finally {
      await custom.close();
    }
  });

  it('refuses a key that is too short to be a key', async () => {
    await expect(startSampleEmployer({ apiKey: 'short' })).rejects.toThrow(/at least 16/);
  });
});
