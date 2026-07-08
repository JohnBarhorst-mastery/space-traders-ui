import "server-only";

import { planRoute } from "./planner";
import type { Route, RouteRequest } from "./types";

/**
 * Plan a refueling route from the ship's current position to the nearest
 * viable fuel source (or a caller-specified target).
 *
 * When `targetSymbol` is omitted the planner is asked to find the fastest
 * path to ANY confirmed/plausible fuel source. Because Dijkstra needs a
 * single destination, we compute the closest fuel source by shortest planner
 * cost — one call per candidate. Fuel sources are typically ≤ 8 per system
 * so this is cheap.
 *
 * When `targetSymbol` is provided the caller has already chosen a target
 * (e.g. via `getNearestReachableFuelSource`) and we simply plan the route.
 */
export function refuelPlan(
  request: Omit<RouteRequest, "destinationSymbol"> & { targetSymbol?: string }
): Route {
  const { targetSymbol, graph, ship, ...rest } = request;

  if (targetSymbol) {
    return planRoute({ ...rest, graph, ship, destinationSymbol: targetSymbol });
  }

  // Enumerate fuel sources; pick the one with the lowest plan cost.
  const candidates = [...graph.fuelSources.entries()].filter(
    ([, tier]) => tier === "CONFIRMED" || tier === "PLAUSIBLE"
  );

  if (candidates.length === 0) {
    return { kind: "BLOCKED", reason: "no known fuel sources in system" };
  }

  let best: Route | null = null;

  for (const [symbol] of candidates) {
    // Skip the ship's own waypoint — refueling here is a no-op at the
    // planner level; the caller is expected to have already decided a
    // refuel run is needed.
    if (symbol === ship.originSymbol) continue;

    const route = planRoute({
      ...rest,
      graph,
      ship,
      destinationSymbol: symbol,
    });

    if (route.kind !== "ROUTE") continue;
    if (!best || route.totalSeconds < (best.kind === "ROUTE" ? best.totalSeconds : Infinity)) {
      best = route;
    }
  }

  if (!best) {
    return {
      kind: "BLOCKED",
      reason: "no reachable fuel source (even in DRIFT)",
    };
  }

  return best;
}
