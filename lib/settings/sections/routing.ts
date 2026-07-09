/**
 * Route planning settings.
 *
 * Controls the unified Dijkstra route planner: DRIFT gating and fuel-source
 * certainty tolerance.
 *
 * See `.opencode/plans/unified-route-planner.md` for design rationale.
 */

export interface RoutingSettings {
  /**
   * Multiplier applied to DRIFT edge travel time during Dijkstra / A* search.
   *
   * DRIFT is the game's slowest travel mode and should be a genuine last
   * resort — never selected when a viable CRUISE/BURN chain (with refuel
   * stops) exists. By multiplying every DRIFT edge's time by this factor,
   * the planner will exhaust every fuel-stop chain before conceding to
   * DRIFT.
   *
   * Multiplicative (not additive) so that `engineSpeed` remains a pure
   * scalar over path cost. If DRIFT time and detour time both scale with
   * `1/speed`, fast and slow ships prefer the same route structure — which
   * is a precondition for sharing precomputed all-pairs shortest-paths
   * across ship classes that differ only in engineSpeed. See
   * `.opencode/plans/route-planner-refactor.md` stress-test attack #1.
   *
   * Default: 10. Tuned so a hop that would take 300s in CRUISE becomes an
   * effective 3000s in DRIFT — dominates most CRUISE alternatives without
   * making DRIFT so expensive that it's never chosen (a small hop where
   * CRUISE would need a 5000s refuel detour still prefers DRIFT).
   *
   * Set to 1.0 to remove the DRIFT preference entirely (rarely useful).
   */
  driftPenaltyMultiplier: number;

  /**
   * Multiplicative penalty on legs that refuel at a `PLAUSIBLE` fuel source
   * (a marketplace we assume sells fuel but haven't confirmed with a fresh
   * snapshot).
   *
   * Example: 1.1 = a leg refueling at a PLAUSIBLE stop costs 10% more
   * "planner-seconds" than the same leg refueling at a CONFIRMED stop. When
   * CONFIRMED alternatives exist the planner prefers them; when they don't,
   * the ship happily uses the PLAUSIBLE stop and validates fuel availability
   * on arrival.
   *
   * Set to 1.0 to treat CONFIRMED and PLAUSIBLE identically.
   * Default: 1.1.
   */
  plausibleFuelCostMultiplier: number;

  /**
   * Maximum number of cached (system, hash) route-planner entries kept in
   * memory. LRU-evicted. Cache is invalidated whenever a system's fuel-source
   * inventory hash changes, so cache misses cluster around new intel arrival.
   *
   * Default: 512.
   */
  cacheMaxEntries: number;

  /**
   * How many times in a row the route planner may re-plan the same route
   * from the same ship state before the task is failed with a
   * `route replan loop` reason.
   *
   * Every task-tick where `decideRouteStep` returns `PLAN_ROUTE` but neither
   * the ship's location nor fuel has changed since the previous plan is
   * counted as one "no-progress replan". Real leg progress (arrival at a
   * leg waypoint, successful refuel, destination change) resets the counter.
   *
   * The default 5 gives the planner a handful of chances to react to fuel
   * intel arriving mid-loop before we declare the ship stuck and surface
   * it to the orchestrator's failure/backoff path. Bump up if you tolerate
   * more idle time; bump down if you want faster escalation.
   *
   * Default: 5.
   */
  maxReplanAttempts: number;
}

export const ROUTING_DEFAULTS: RoutingSettings = {
  driftPenaltyMultiplier: 10,
  plausibleFuelCostMultiplier: 1.1,
  cacheMaxEntries: 512,
  maxReplanAttempts: 5,
};
