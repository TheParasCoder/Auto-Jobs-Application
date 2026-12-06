// The query helper bound to the API client: one cache entry per route + input.
import type { Me, RouteRequest, RouteResponse } from '@jaa/contracts';
import { api, isApiError, type CallInput, type JsonRouteId } from '../lib/api-client';
import {
  invalidateQueries,
  useMutation,
  useQuery,
  type Mutation,
  type MutationOptions,
  type QueryOptions,
  type QueryResult,
} from './query';

/**
 * Cache key of a route call. `queryKey('resumeList')` (no input) is also the prefix that matches every
 * input of that route, for `invalidateQueries`.
 */
export function queryKey<K extends JsonRouteId>(route: K, input?: RouteRequest<K>): string {
  return input === undefined ? `${route}:` : `${route}:${JSON.stringify(input)}`;
}

type QueryArgs<K extends JsonRouteId> =
  Record<never, never> extends RouteRequest<K>
    ? [input?: RouteRequest<K> | null, options?: QueryOptions<RouteResponse<K>>]
    : [input: RouteRequest<K> | null, options?: QueryOptions<RouteResponse<K>>];

type LooseCall = (route: JsonRouteId, input: object) => Promise<unknown>;

/**
 * Loads a GET route and keeps it in the shared cache:
 * `useApiQuery('me')`, `useApiQuery('searchGet', { params: { runId } }, { pollMs: 2000 })`.
 * Pass `null` as the input to wait (for example until an id is known).
 */
export function useApiQuery<K extends JsonRouteId>(
  route: K,
  ...args: QueryArgs<K>
): QueryResult<RouteResponse<K>> {
  const [input, options] = args;
  const request = (input ?? {}) as RouteRequest<K>;
  const key = input === null ? null : queryKey(route, request);
  return useQuery<RouteResponse<K>>(
    key,
    (signal) => (api.call as LooseCall)(route, { ...request, signal }) as Promise<RouteResponse<K>>,
    options,
  );
}

/**
 * A write through the API client: `const start = useApiMutation('searchStart', { invalidate: [...] })`,
 * then `await start.run({ body })`. `run` never rejects; check `ok` or read `error`.
 */
export function useApiMutation<K extends JsonRouteId>(
  route: K,
  options?: MutationOptions<CallInput<K>, RouteResponse<K>>,
): Mutation<CallInput<K>, RouteResponse<K>> {
  return useMutation<CallInput<K>, RouteResponse<K>>(async (input) => {
    try {
      return (await (api.call as LooseCall)(route, input)) as RouteResponse<K>;
    } catch (error) {
      // The operator's switch was engaged after the policy was last read: read it again now, so the
      // shell's banner explains this refusal and the ones that would follow.
      if (isApiError(error, 'kill_switch_engaged')) invalidateQueries(queryKey('policyGet'));
      throw error;
    }
  }, options);
}

export const ME_KEY = queryKey('me', {});

export function useMe(): QueryResult<Me> {
  return useApiQuery('me');
}
