// Lever Postings API, item of GET /v0/postings/{site}?mode=json. Unknown keys are stripped.
import * as z from 'zod';

export const LeverPostingSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  // Every category is optional in live data.
  categories: z
    .object({
      location: z.string().nullish(),
      commitment: z.string().nullish(),
      allLocations: z.array(z.string()).nullish(),
    })
    .nullish(),
  /** `remote` | `hybrid` | `unspecified` | `on-site` (documented) | `onsite` (live). */
  workplaceType: z.string().nullish(),
  /** Epoch milliseconds. */
  createdAt: z.int().nonnegative().nullish(),
  hostedUrl: z.httpUrl(),
  applyUrl: z.httpUrl().nullish(),
  description: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  /** `content` is `<li>` markup that `descriptionPlain` does not include. */
  lists: z.array(z.object({ text: z.string().nullish(), content: z.string().nullish() })).nullish(),
  additional: z.string().nullish(),
  additionalPlain: z.string().nullish(),
  salaryRange: z
    .object({
      currency: z.string().nullish(),
      interval: z.string().nullish(),
      min: z.number().nullish(),
      max: z.number().nullish(),
    })
    .nullish(),
});
export type LeverPosting = z.infer<typeof LeverPostingSchema>;
