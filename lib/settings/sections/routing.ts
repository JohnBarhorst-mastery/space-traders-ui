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
   * Additive time penalty (seconds) applied to DRIFT edges during Dijkstra
   * search.
   *
   * DRIFT is the game's slowest travel mode and should be a genuine last
   * resort — never selected when a viable CRUISE/BURN chain (with refuel
   * stops) exists. By adding a large fixed cost to every DRIFT edge, the
   * planner will exhaust every fuel-stop chain before conceding to DRIFT.
   *
   * Default: 3600 seconds (1 hour). Tune once we have deployment metrics —
   * lower values allow DRIFT for short hops when refuel chains would be
   * significantly slower; higher values force CRUISE/BURN even when it means
   * long refuel detours.
   */
  driftPenaltySeconds: number;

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
  driftPenaltySeconds: 3600,
  plausibleFuelCostMultiplier: 1.1,
  cacheMaxEntries: 512,
  maxReplanAttempts: 5,
};
