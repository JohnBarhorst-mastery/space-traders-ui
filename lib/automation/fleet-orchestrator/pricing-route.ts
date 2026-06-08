import type { PricingDataRouteTarget } from "@/lib/automation/types";
import { calcDistance } from "@/lib/nav-estimates";

import type { Waypoint } from "@/lib/automation/fleet-orchestrator/types";

export function buildPricingDataTargets(
  waypoints: Waypoint[]
): PricingDataRouteTarget[] {
  const targets = waypoints
    .map((wp) => {
      const hasMarket = wp.traits.some((t) => t.symbol === "MARKETPLACE");
      const hasShipyard = wp.traits.some((t) => t.symbol === "SHIPYARD");
      if (!hasMarket && !hasShipyard) return null;

      return {
        waypointSymbol: wp.symbol,
        hasMarket,
        hasShipyard,
      };
    })
    .filter((target): target is PricingDataRouteTarget => target !== null);

  if (targets.length <= 2) {
    return targets.sort((a, b) => a.waypointSymbol.localeCompare(b.waypointSymbol));
  }

  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  const unvisited = new Map(
    targets.map((target) => [target.waypointSymbol, target])
  );
  const start = [...targets].sort((a, b) =>
    a.waypointSymbol.localeCompare(b.waypointSymbol)
  )[0];
  const route: PricingDataRouteTarget[] = [];
  let current: PricingDataRouteTarget | null = start;

  while (current) {
    route.push(current);
    unvisited.delete(current.waypointSymbol);
    if (unvisited.size === 0) break;

    const currentWp = waypointBySymbol.get(current.waypointSymbol);
    if (!currentWp) break;

    let next: PricingDataRouteTarget | null = null;
    let bestDist = Infinity;

    for (const candidate of unvisited.values()) {
      const candidateWp = waypointBySymbol.get(candidate.waypointSymbol);
      if (!candidateWp) continue;
      const dist = calcDistance(
        currentWp.x,
        currentWp.y,
        candidateWp.x,
        candidateWp.y
      );

      if (dist < bestDist) {
        bestDist = dist;
        next = candidate;
        continue;
      }

      if (dist === bestDist && next) {
        if (candidate.waypointSymbol.localeCompare(next.waypointSymbol) < 0) {
          next = candidate;
        }
      }
    }

    current = next;
  }

  for (const leftover of unvisited.values()) {
    route.push(leftover);
  }

  return route;
}

export function partitionPricingRoute(
  route: PricingDataRouteTarget[],
  partitions: number
): PricingDataRouteTarget[][] {
  if (partitions <= 0 || route.length === 0) return [];

  const actualPartitions = Math.min(partitions, route.length);
  const baseSize = Math.floor(route.length / actualPartitions);
  const remainder = route.length % actualPartitions;
  const slices: PricingDataRouteTarget[][] = [];
  let cursor = 0;

  for (let i = 0; i < actualPartitions; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    slices.push(route.slice(cursor, cursor + size));
    cursor += size;
  }

  return slices;
}
