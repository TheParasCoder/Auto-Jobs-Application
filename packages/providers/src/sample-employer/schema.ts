// Shapes of the sample employer's answers (fixtures/src/sample-employer/README.md). Everything a
// provider sends is untrusted: each document is validated here before any field is used.
import { FormQuestionSchema, MAX_FORM_QUESTIONS, MAX_ID_LENGTH, RevisionSchema } from '@jaa/contracts';
import * as z from 'zod';

const text = z.string().nullish();
const amount = z.number().nullish();

/** One entry of `GET /api/v1/tenants/:tenant/jobs`. Enumerated fields are checked by the mapper. */
export const SampleEmployerJobSchema = z.object({
  id: z.string().min(1).max(MAX_ID_LENGTH),
  requisitionId: text,
  title: z.string(),
  company: text,
  location: text,
  city: text,
  countryCode: text,
  workMode: text,
  employmentType: text,
  description: text,
  postedAt: text,
  updatedAt: text,
  jobUrl: z.string(),
  applyUrl: text,
  status: z.string(),
  compensation: z.object({ min: amount, max: amount, currency: text, period: text }).nullish(),
});
export type SampleEmployerJobItem = z.infer<typeof SampleEmployerJobSchema>;

/** `GET /api/v1/tenants/:tenant/jobs/:jobId/form`. */
export const SampleEmployerFormSchema = z.object({
  jobId: z.string().min(1).max(MAX_ID_LENGTH),
  formRevision: RevisionSchema,
  questions: z.array(FormQuestionSchema).max(MAX_FORM_QUESTIONS),
});
export type SampleEmployerForm = z.infer<typeof SampleEmployerFormSchema>;

/** The `fields` list of a 422 answer. Only `field` and `code` are ever read. */
export const SampleEmployerFieldErrorsSchema = z.array(
  z.object({ field: z.string().max(200), code: z.string().max(64) }),
);
