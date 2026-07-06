import "server-only";

import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];

// ─── Viability check ─────────────────────────────────────────────────────────

/**
 * Result of a system viability evaluation.
 */
export type SystemViabilityResult =
  | { viable: true }
  | { viable: false; reason: "NO_SHIPYARD" | "NO_MARKET" | "NO_WAYPOINTS" };

/**
 * Determine whether a set of charted waypoints represents a viable system
 * for establishing a new fleet presence.
 *
 * A system is viable when it has at least one:
 *   - SHIPYARD  — required to purchase probes and traders
 *   - MARKETPLACE — required for trade route discovery
 *
 * This should be called with the charted (non-UNCHARTED) waypoints only.
 * Waypoints that still have the UNCHARTED trait are not yet usable and should
 * not be counted as evidence of missing traits.
 */
export function evaluateSystemViability(
  waypoints: Waypoint[]
): SystemViabilityResult {
  if (waypoints.length === 0) {
    return { viable: false, reason: "NO_WAYPOINTS" };
  }

  // Only consider waypoints whose traits are revealed (not UNCHARTED)
  const charted = waypoints.filter(
    (wp) => !wp.traits.some((t) => t.symbol === "UNCHARTED")
  );

  const hasShipyard = charted.some((wp) =>
    wp.traits.some((t) => t.symbol === "SHIPYARD")
  );
  const hasMarket = charted.some((wp) =>
    wp.traits.some((t) => t.symbol === "MARKETPLACE")
  );

  if (!hasShipyard) return { viable: false, reason: "NO_SHIPYARD" };
  if (!hasMarket)   return { viable: false, reason: "NO_MARKET" };

  return { viable: true };
}

/**
 * Check whether early-exit viability is satisfied given waypoints charted so far.
 *
 * Used during the EXPLORE_AND_CHART step to short-circuit further exploration
 * as soon as we have confirmed both a SHIPYARD and MARKETPLACE.
 *
 * Returns true when we can stop exploring and move to NAVIGATE_TO_SHIPYARD.
 */
export function canStopExploring(chartedWaypoints: Waypoint[]): boolean {
  const hasShipyard = chartedWaypoints.some((wp) =>
    wp.traits.some((t) => t.symbol === "SHIPYARD")
  );
  const hasMarket = chartedWaypoints.some((wp) =>
    wp.traits.some((t) => t.symbol === "MARKETPLACE")
  );
  return hasShipyard && hasMarket;
}

/**
 * From a list of charted waypoints, pick the best shipyard to use.
 *
 * "Best" is currently just the first one found. Future improvement: prefer
 * shipyards that stock the desired ship types (SHIP_PROBE, SHIP_LIGHT_SHUTTLE).
 */
export function pickBestShipyard(waypoints: Waypoint[]): Waypoint | null {
  return (
    waypoints.find((wp) => wp.traits.some((t) => t.symbol === "SHIPYARD")) ??
    null
  );
}

/**
 * Sort waypoints by distance from an origin point, ascending.
 * Used to build the EXPLORE_AND_CHART traversal order.
 */
export function sortByDistance(
  waypoints: Waypoint[],
  originX: number,
  originY: number
): Waypoint[] {
  return [...waypoints].sort((a, b) => {
    const da = Math.sqrt((a.x - originX) ** 2 + (a.y - originY) ** 2);
    const db = Math.sqrt((b.x - originX) ** 2 + (b.y - originY) ** 2);
    return da - db;
  });
}
