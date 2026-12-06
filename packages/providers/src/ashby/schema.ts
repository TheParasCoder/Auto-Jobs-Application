// Ashby public job posting API, item of GET /posting-api/job-board/{name}?includeCompensation=true.
// Unknown keys are stripped.
//
// Only what identifies a posting or decides whether it is shown is strict: title, link and
// `isListed`. Every other field is optional detail: when its value is not what is described here it
// is read as absent (`.catch(null)`), so a format change in such a field costs that field and never
// the posting. The timestamp is read by `parseTimestamp`, which answers null for a bad one.
import * as z from 'zod';

const PostalSchema = z.object({ addressCountry: z.string().nullish() });
// The documentation shows the address fields flat; live data nests them under `postalAddress`.
const AddressSchema = PostalSchema.extend({ postalAddress: PostalSchema.nullish() });

const ComponentSchema = z.object({
  /** Seen live: Salary, EquityPercentage, Commission, Bonus. */
  compensationType: z.string().nullish(),
  /** Seen live: `1 YEAR`, `NONE`. */
  interval: z.string().nullish(),
  currencyCode: z.string().nullish(),
  minValue: z.number().nullish(),
  maxValue: z.number().nullish(),
});
export type AshbyCompensationComponent = z.infer<typeof ComponentSchema>;

export const AshbyJobSchema = z.object({
  /** Live only (not documented); the last segment of `jobUrl` is the same value. */
  id: z.string().min(1).nullish().catch(null),
  title: z.string().min(1),
  location: z.string().nullish().catch(null),
  secondaryLocations: z
    .array(z.object({ location: z.string().nullish(), address: AddressSchema.nullish() }))
    .nullish()
    .catch(null),
  /** false = reachable by direct link only: never shown in discovery. */
  isListed: z.boolean().nullish(),
  /** `OnSite` | `Remote` | `Hybrid`. (`isRemote` is true for Hybrid too, so it is not used.) */
  workplaceType: z.string().nullish().catch(null),
  /** `FullTime` | `PartTime` | `Intern` | `Contract` | `Temporary`. */
  employmentType: z.string().nullish().catch(null),
  publishedAt: z.unknown().optional(),
  jobUrl: z.httpUrl(),
  /** An unusable apply link leaves the posting without a route; it does not drop the posting. */
  applyUrl: z.httpUrl().nullish().catch(null),
  descriptionHtml: z.string().nullish().catch(null),
  descriptionPlain: z.string().nullish().catch(null),
  address: AddressSchema.nullish().catch(null),
  /** Live only: the employer asked for pay not to be displayed. An unreadable value hides the pay. */
  shouldDisplayCompensationOnJobPostings: z.boolean().nullish().catch(false),
  compensation: z
    .object({
      summaryComponents: z.array(ComponentSchema).nullish(),
      compensationTiers: z.array(z.object({ components: z.array(ComponentSchema).nullish() })).nullish(),
    })
    .nullish()
    .catch(null),
});
export type AshbyJob = z.infer<typeof AshbyJobSchema>;
