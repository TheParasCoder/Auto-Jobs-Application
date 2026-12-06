// Greenhouse Job Board API, list item of GET /v1/boards/{board_token}/jobs?content=true.
// Unknown keys are stripped; only what discovery uses is described.
//
// Only what identifies a posting or decides whether it is shown is strict: id, title, link and
// `internal_job_id`. Every other field is optional detail: when its value is not what is described
// here it is read as absent (`.catch(null)`), so a format change in such a field costs that field and
// never the posting. Timestamps are read by `parseTimestamp`, which answers null for a bad one.
import * as z from 'zod';

export const GreenhouseJobSchema = z.object({
  id: z.int().positive(),
  /** null = a "prospect" post (a general application, not a vacancy). */
  internal_job_id: z.int().nullish(),
  title: z.string().min(1),
  updated_at: z.unknown().optional(),
  first_published: z.unknown().optional(),
  requisition_id: z.string().nullish().catch(null),
  company_name: z.string().nullish().catch(null),
  location: z
    .object({ name: z.string().nullish().catch(null) })
    .nullish()
    .catch(null),
  absolute_url: z.httpUrl(),
  /** HTML, entity-encoded once. Only present with `?content=true`. */
  content: z.string().nullish().catch(null),
  metadata: z
    .array(z.object({ name: z.string(), value: z.unknown().optional(), value_type: z.string().nullish() }))
    .nullish()
    .catch(null),
  /** Only on the single-post endpoint with `?pay_transparency=true`; mapped when a list carries it. */
  pay_input_ranges: z
    .array(
      z.object({
        min_cents: z.number().nullish(),
        max_cents: z.number().nullish(),
        currency_type: z.string().nullish(),
      }),
    )
    .nullish()
    .catch(null),
});
export type GreenhouseJob = z.infer<typeof GreenhouseJobSchema>;
