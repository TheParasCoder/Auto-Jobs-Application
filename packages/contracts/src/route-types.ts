// Type-level view of the route table. Everything here is erased at compile time, so the extension
// can type its API client with `import type { RouteBody, RouteResponse } from '@jaa/contracts'`
// without bundling Zod or the schema modules.
import type { z } from 'zod';

import type { RouteId } from './route-meta';
import type { Routes } from './routes';

export type { RouteId } from './route-meta';

type SchemaOf<K extends RouteId, Part extends 'params' | 'query' | 'body'> =
  Routes[K] extends Record<Part, infer S extends z.ZodType> ? S : never;

type InputOf<S> = [S] extends [never] ? undefined : z.input<S & z.ZodType>;
type OutputOf<S> = [S] extends [never] ? undefined : z.infer<S & z.ZodType>;

/** Path parameters of a route (`undefined` when the path has none). */
export type RouteParams<K extends RouteId> = OutputOf<SchemaOf<K, 'params'>>;

/** What a caller passes as the query: defaults are optional, numbers may be numbers. */
export type RouteQuery<K extends RouteId> = InputOf<SchemaOf<K, 'query'>>;

/** What a caller sends as the JSON body (`undefined` when the route takes none). */
export type RouteBody<K extends RouteId> = InputOf<SchemaOf<K, 'body'>>;

/** The parsed success response (`void` for 204 routes). */
export type RouteResponse<K extends RouteId> = z.infer<Routes[K]['response']>;

/** The query after server-side parsing: coerced, defaults applied. */
export type RouteQueryParsed<K extends RouteId> = OutputOf<SchemaOf<K, 'query'>>;

/** The body after server-side parsing. */
export type RouteBodyParsed<K extends RouteId> = OutputOf<SchemaOf<K, 'body'>>;

/** Everything a typed client call needs for one route; absent parts are omitted. */
export type RouteRequest<K extends RouteId> = (RouteParams<K> extends undefined
  ? { params?: undefined }
  : { params: RouteParams<K> }) &
  (RouteQuery<K> extends undefined ? { query?: undefined } : { query?: RouteQuery<K> }) &
  (RouteBody<K> extends undefined ? { body?: undefined } : { body: RouteBody<K> });

/** Route ids by trait, for client helpers. */
export type RouteIdsWithBody = { [K in RouteId]: RouteBody<K> extends undefined ? never : K }[RouteId];
export type RouteIdsWithParams = { [K in RouteId]: RouteParams<K> extends undefined ? never : K }[RouteId];
