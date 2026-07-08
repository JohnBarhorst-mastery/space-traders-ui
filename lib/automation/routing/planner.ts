import "server-only";

import { getRouteCache } from "./cache";
import { planDijkstra } from "./dijkstra";
import type { Route, RouteRequest } from "./types";

/**
 * Plan an optimal same-system route from `ship.originSymbol` to
 * `destinationSymbol`, respecting fuel constraints and cost preferences.
 *
 * Pure function — no I/O beyond the read-only SystemGraph the caller
 * provides. Results are memoized in an in-process LRU keyed by the request
 * shape, so repeated calls (e.g. across multiple orchestrator ticks with
 * unchanged intel) return instantly.
 */
export function planRoute(request: RouteRequest): Route {
  const cache = getRouteCache();
  const cached = cache.get(request);
  if (cached) return cached;

  const result = planDijkstra(request);
  cache.set(request, result);
  return result;
}
