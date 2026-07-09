import "server-only";

import { planAstar } from "./astar";
import { getRouteCache } from "./cache";
import { planDijkstra } from "./dijkstra";
import type { Route, RouteRequest } from "./types";

/**
 * Which pathfinding algorithm to use inside `planRoute`. Set via
 * `USE_DIJKSTRA_FALLBACK` env var (mostly for debugging/comparison).
 *
 * A* is the default because our waypoints have (x, y) coordinates, which
 * give us an admissible Euclidean-time heuristic. On dense same-system
 * graphs (~91 waypoints × fuel buckets) it prunes 10–50× of the node
 * expansions Dijkstra would perform. Dijkstra remains the safety net —
 * both algorithms are provably optimal, but A* is unfamiliar in this
 * codebase and I want an escape hatch for the first few weeks.
 *
 * See `.opencode/plans/route-planner-refactor.md`.
 */
const USE_DIJKSTRA = process.env.USE_DIJKSTRA_FALLBACK === "1";

/**
 * Plan an optimal same-system route from `ship.originSymbol` to
 * `destinationSymbol`, respecting fuel constraints and cost preferences.
 *
 * Pure function — no I/O beyond the read-only SystemGraph the caller
 * provides. Results are memoized in an in-process LRU keyed by the request
 * shape, so repeated calls (e.g. across multiple orchestrator ticks with
 * unchanged intel) return instantly.
 *
 * Dispatches to A* by default; falls back to Dijkstra when
 * `USE_DIJKSTRA_FALLBACK=1` is set in the environment.
 */
export function planRoute(request: RouteRequest): Route {
  const cache = getRouteCache();
  const cached = cache.get(request);
  if (cached) return cached;

  const result = USE_DIJKSTRA ? planDijkstra(request) : planAstar(request);
  cache.set(request, result);
  return result;
}
