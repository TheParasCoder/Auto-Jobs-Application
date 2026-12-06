// Lever Postings API, item of GET /v0/postings/{site}?mode=json. Unknown keys are stripped.
//
// Only what identifies a posting is strict: id, title and link. Every other field is optional
// detail: when its value is not what is described here it is read as absent (`.catch(null)`), so a
// format change in such a field costs that field and never the posting.
import * as z from 'zod';

export const LeverPostingSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  // Every category is optional in live data.
  categories: z
    .object({
      location: z.string().nullish().catch(null),
      commitment: z.string().nullish().catch(null),
      allLocations: z.array(z.string()).nullish().catch(null),
    })
    .nullish()
    .catch(null),
  /** `remote` | `hybrid` | `unspecified` | `on-site` (documented) | `onsite` (live). */
  workplaceType: z.string().nullish().catch(null),
  /** Epoch milliseconds. Read by `parseTimestamp`, which answers null for anything else. */
  createdAt: z.unknown().optional(),
  hostedUrl: z.httpUrl(),
  /** An unusable apply link leaves the posting without a route; it does not drop the posting. */
  applyUrl: z.httpUrl().nullish().catch(null),
  description: z.string().nullish().catch(null),
  descriptionPlain: z.string().nullish().catch(null),
  /** `content` is `<li>` markup that `descriptionPlain` does not include. */
  lists: z
    .array(z.object({ text: z.string().nullish(), content: z.string().nullish() }))
    .nullish()
    .catch(null),
  additional: z.string().nullish().catch(null),
  additionalPlain: z.string().nullish().catch(null),
  salaryRange: z
    .object({
      currency: z.string().nullish(),
      interval: z.string().nullish(),
      min: z.number().nullish(),
      max: z.number().nullish(),
    })
    .nullish()
    .catch(null),
});
export type LeverPosting = z.infer<typeof LeverPostingSchema>;
