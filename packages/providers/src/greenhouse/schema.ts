// Greenhouse Job Board API, list item of GET /v1/boards/{board_token}/jobs?content=true.
// Unknown keys are stripped; only what discovery uses is described.
import * as z from 'zod';

const isoOffset = z.iso.datetime({ offset: true });

export const GreenhouseJobSchema = z.object({
  id: z.int().positive(),
  /** null = a "prospect" post (a general application, not a vacancy). */
  internal_job_id: z.int().nullish(),
  title: z.string().min(1),
  updated_at: isoOffset,
  first_published: isoOffset.nullish(),
  requisition_id: z.string().nullish(),
  company_name: z.string().nullish(),
  location: z.object({ name: z.string().nullish() }).nullish(),
  absolute_url: z.httpUrl(),
  /** HTML, entity-encoded once. Only present with `?content=true`. */
  content: z.string().nullish(),
  metadata: z
    .array(z.object({ name: z.string(), value: z.unknown().optional(), value_type: z.string().nullish() }))
    .nullish(),
  /** Only on the single-post endpoint with `?pay_transparency=true`; mapped when a list carries it. */
  pay_input_ranges: z
    .array(
      z.object({
        min_cents: z.number().nullish(),
        max_cents: z.number().nullish(),
        currency_type: z.string().nullish(),
      }),
    )
    .nullish(),
});
export type GreenhouseJob = z.infer<typeof GreenhouseJobSchema>;
