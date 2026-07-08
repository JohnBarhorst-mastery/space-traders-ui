import "server-only";

import { classifyFuelSources, fuelSourceHash } from "./fuel-sources";
import type { SystemGraph, Waypoint } from "./types";

/**
 * Build an immutable SystemGraph from a raw waypoint list.
 *
 * The caller is responsible for fetching waypoints (typically from
 * `getCachedSystemWaypoints`) — this module is pure and does no I/O so it
 * can be called safely from any code path, including automation background
 * loops that must avoid Next.js cache APIs.
 *
 * The `hash` fingerprints the waypoint set + fuel-source tiers. Two graphs
 * with the same waypoints and same fuel-source classifications will produce
 * the same hash, enabling planner-result memoization.
 */
export function buildSystemGraph(params: {
  systemSymbol: string;
  waypoints: Waypoint[];
  resetDate: Date;
}): SystemGraph {
  const { systemSymbol, waypoints, resetDate } = params;

  const wpMap = new Map<string, Waypoint>();
  for (const wp of waypoints) wpMap.set(wp.symbol, wp);

  const fuelSources = classifyFuelSources(waypoints, resetDate);

  // Waypoint set contributes to the hash so that discovering a new waypoint
  // (probe explores a fresh area) also busts the cache.
  const wpSymbols = [...wpMap.keys()].sort().join(",");
  const hash = `${systemSymbol}::${wpSymbols}::${fuelSourceHash(fuelSources)}`;

  return {
    systemSymbol,
    resetDate,
    waypoints: wpMap,
    fuelSources,
    hash,
  };
}
