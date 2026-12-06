// Ashby public job posting API, item of GET /posting-api/job-board/{name}?includeCompensation=true.
// Unknown keys are stripped.
import * as z from 'zod';

const isoOffset = z.iso.datetime({ offset: true });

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
  id: z.string().min(1).nullish(),
  title: z.string().min(1),
  location: z.string().nullish(),
  secondaryLocations: z
    .array(z.object({ location: z.string().nullish(), address: AddressSchema.nullish() }))
    .nullish(),
  /** false = reachable by direct link only: never shown in discovery. */
  isListed: z.boolean().nullish(),
  /** `OnSite` | `Remote` | `Hybrid`. (`isRemote` is true for Hybrid too, so it is not used.) */
  workplaceType: z.string().nullish(),
  /** `FullTime` | `PartTime` | `Intern` | `Contract` | `Temporary`. */
  employmentType: z.string().nullish(),
  publishedAt: isoOffset.nullish(),
  jobUrl: z.httpUrl(),
  applyUrl: z.httpUrl().nullish(),
  descriptionHtml: z.string().nullish(),
  descriptionPlain: z.string().nullish(),
  address: AddressSchema.nullish(),
  /** Live only: the employer asked for pay not to be displayed. */
  shouldDisplayCompensationOnJobPostings: z.boolean().nullish(),
  compensation: z
    .object({
      summaryComponents: z.array(ComponentSchema).nullish(),
      compensationTiers: z.array(z.object({ components: z.array(ComponentSchema).nullish() })).nullish(),
    })
    .nullish(),
});
export type AshbyJob = z.infer<typeof AshbyJobSchema>;
