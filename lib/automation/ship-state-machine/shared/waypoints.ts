import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import type { TickContext } from "@/lib/automation/types";

import type { Ship } from "../types";

export function getCurrentWaypoint(ship: Ship, ctx: TickContext) {
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);
  if (!waypoints) return null;
  return waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol) ?? null;
}
