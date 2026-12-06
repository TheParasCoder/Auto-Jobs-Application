// What the HTTP layer attaches to requests and routes. Importing this module (for its types) also
// applies the Fastify declaration merging below.
import type { RouteAuth } from '@jaa/contracts';

/** The only source of the acting user: set by the session guard from a verified access token. */
export interface SessionAuth {
  readonly userId: string;
  readonly sessionId: string;
}

/** An extra rate limit on top of the general one (30-api section 3). */
export type RateLimitClass = 'auth' | 'uploads' | 'searchStarts';

/** Per-route settings the request guard reads from `request.routeOptions.config.jaa`. */
export interface RouteSecurity {
  readonly routeId: string;
  readonly auth: RouteAuth;
  readonly limit: RateLimitClass | null;
  /** How errors are rendered: the JSON envelope, or a small HTML page for routes a browser visits. */
  readonly responds: 'json' | 'html';
  /**
   * The route is the target of a form on a page this server renders: besides the extension origins,
   * the API's own origin is accepted.
   */
  readonly sameOriginForm: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** null until the session guard has verified the bearer token (always null on `auth: 'none'` routes). */
    auth: SessionAuth | null;
  }
  interface FastifyContextConfig {
    jaa?: RouteSecurity;
  }
}
