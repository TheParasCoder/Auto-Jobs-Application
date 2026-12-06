import { z } from 'zod';

import { ERROR_CODES } from '../errors';
import {
  MAX_CODE_LENGTH,
  MAX_CURSOR_LENGTH,
  MAX_HOSTNAME_LENGTH,
  MAX_ID_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_URL_LENGTH,
  PAGE_LIMIT_DEFAULT,
  PAGE_LIMIT_MAX,
  PAGE_LIMIT_MIN,
} from '../limits';

// --- Primitives ----------------------------------------------------------------------------

/** RFC 9562 UUID (what `gen_random_uuid()` produces). Hand-written test ids must be valid UUIDs. */
export const UuidSchema = z.uuid();
export type Uuid = z.infer<typeof UuidSchema>;

/** UTC ISO-8601 timestamp ending in `Z` (what `Date#toISOString()` produces). */
export const IsoDateTimeSchema = z.iso.datetime();
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

/** Calendar date `YYYY-MM-DD`. */
export const IsoDateSchema = z.iso.date();
export type IsoDate = z.infer<typeof IsoDateSchema>;

export const YEAR_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
/** `YYYY-MM`. */
export const YearMonthSchema = z.string().regex(YEAR_MONTH_PATTERN, 'Expected YYYY-MM');
export type YearMonth = z.infer<typeof YearMonthSchema>;

/** ISO 3166-1 alpha-2, upper case. The shape is checked here; the country table lives in the domain. */
export const CountryCodeSchema = z.string().regex(/^[A-Z]{2}$/, 'Expected an ISO 3166-1 alpha-2 code');
export type CountryCode = z.infer<typeof CountryCodeSchema>;

/** ISO 4217, upper case. */
export const CurrencyCodeSchema = z.string().regex(/^[A-Z]{3}$/, 'Expected an ISO 4217 code');
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

/** Opaque base64url pagination cursor. */
export const CursorSchema = z
  .string()
  .min(1)
  .max(MAX_CURSOR_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/, 'Expected a base64url cursor');
export type Cursor = z.infer<typeof CursorSchema>;

/** A short machine-readable code (error code, blocker code, status reason). */
export const CodeSchema = z.string().min(1).max(MAX_CODE_LENGTH);

/** An external identifier (provider job id, tenant, question id): opaque, bounded. */
export const ExternalIdSchema = z.string().min(1).max(MAX_ID_LENGTH);

/** A stored link. Safety (`assessUrl`) is a domain rule applied by the service, not by the schema. */
export const UrlStringSchema = z.string().min(1).max(MAX_URL_LENGTH);

export const HostnameSchema = z.string().min(1).max(MAX_HOSTNAME_LENGTH);

/** Lower-case hex SHA-256. */
export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/, 'Expected a sha256 hex digest');

export const CountSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Optimistic-lock version of a mutable document. */
export const VersionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

/** Event feed position (`application_events.seq`). */
export const SeqSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// --- Pagination ----------------------------------------------------------------------------

const limitQuery = z.coerce
  .number<number | string>()
  .int()
  .min(PAGE_LIMIT_MIN)
  .max(PAGE_LIMIT_MAX)
  .default(PAGE_LIMIT_DEFAULT);

/** `?limit=&cursor=` (limit 1-100, default 25). */
export const PaginationQuerySchema = z.object({
  limit: limitQuery,
  cursor: CursorSchema.optional(),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

/** `?after=<seq>&limit=` for event feeds: items with `seq > after`, oldest first. */
export const EventsQuerySchema = z.object({
  after: z.coerce.number<number | string>().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  limit: limitQuery,
});
export type EventsQuery = z.infer<typeof EventsQuerySchema>;

/** `{ items, nextCursor }` — `nextCursor` is null on the last page. */
export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(PAGE_LIMIT_MAX),
    nextCursor: CursorSchema.nullable(),
  });
}

/** `{ items, nextAfter }` — pass `nextAfter` as the next `?after=`; it equals the request's `after` when nothing is new. */
export function eventPageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(PAGE_LIMIT_MAX),
    nextAfter: SeqSchema,
  });
}

/** `{ items }` for short, unpaginated lists. */
export function listOf<T extends z.ZodType>(item: T, max: number) {
  return z.object({ items: z.array(item).max(max) });
}

/** The response schema of every 204 route. */
export const NoContentSchema = z.void();

// --- Error envelope ------------------------------------------------------------------------

export const ErrorCodeSchema = z.enum(ERROR_CODES);

/** The body of every non-2xx JSON response (the TYPE lives in ../errors, Zod-free). */
export const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ErrorCodeSchema,
    message: z.string().max(MAX_MESSAGE_LENGTH),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().max(MAX_ID_LENGTH),
  }),
});
