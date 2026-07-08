import "server-only";

import type { TaskRouteState, TaskRouteLeg } from "@/lib/automation/types";

import type { Route } from "./types";

/**
 * Convert a unified `Route` into the legacy `TaskRouteState` format used by
 * `decideRouteStep` and the tick-time state machine.
 *
 * Preserves per-leg `fuelCost` so `decideRouteStep` can preflight-check the
 * ship's current fuel against the leg's cost before firing a `/navigate` API
 * call (see `.opencode/plans/unified-route-planner.md` Phase 6). Also stores
 * the fuel level at plan time so we can detect a stale DRIFT plan that
 * should upgrade to CRUISE once the ship refuels.
 */
export function unifiedRouteToTaskRouteState(params: {
  route: Route;
  destinationWaypoint: string;
  fuelAtPlanTime: number;
}): TaskRouteState | null {
  const { route, destinationWaypoint, fuelAtPlanTime } = params;
  if (route.kind !== "ROUTE") return null;

  const legs: TaskRouteLeg[] = route.legs.map((leg) => ({
    waypointSymbol: leg.toSymbol,
    flightMode: leg.flightMode,
    legType: leg.legType,
    // Fuel cost is the travel cost of the leg regardless of type — arriving
    // at a REFUEL_STOP still burns fuel to get there. Refuel happens after
    // arrival; the preflight guard in `decideRouteStep` still needs to know
    // this leg's fuel bill before firing /navigate.
    fuelCost: leg.fuelCost,
  }));

  return {
    destinationWaypoint,
    legs,
    legIndex: 0,
    plannedAt: Date.now(),
    fuelAtPlanTime,
  };
}
