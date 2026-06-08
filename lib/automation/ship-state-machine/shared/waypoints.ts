import type { components } from "@/lib/api/types";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";
import type { TickContext } from "@/lib/automation/types";

import type { Ship } from "../types";

export function getCurrentWaypoint(ship: Ship, ctx: TickContext) {
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);
  if (!waypoints) return null;
  return waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol) ?? null;
}

export function estimateFuelToWaypoint(
  ship: Ship,
  targetWaypoint: string,
  ctx: TickContext,
  mode: components["schemas"]["ShipNavFlightMode"]
): number | null {
  if (ship.nav.waypointSymbol === targetWaypoint) return 0;
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);
  if (!waypoints) return null;

  const from = waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol);
  const to = waypoints.find((wp) => wp.symbol === targetWaypoint);
  if (!from || !to) return null;

  const dist = calcDistance(from.x, from.y, to.x, to.y);
  return calcFuelCost(dist, mode);
}
