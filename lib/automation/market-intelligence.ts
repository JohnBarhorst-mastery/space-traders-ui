import "server-only";

import type { components } from "@/lib/api/types";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { calcDistance } from "@/lib/nav-estimates";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

/**
 * Find the best market in the ship's current system to sell a given good.
 * Uses only SQLite market snapshots — no live API calls.
 *
 * Ranks by sellPrice descending. Returns null if no snapshot found.
 * Only considers markets with a post-reset snapshot (same resetDate guard
 * as routing.ts uses in getLatestMarketSnapshot).
 */
export function getBestSellMarket(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): { waypointSymbol: string; sellPrice: number } | null {
  const systemSymbol = ship.nav.systemSymbol;
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return null;

  let best: { waypointSymbol: string; sellPrice: number } | null = null;

  for (const waypoint of waypoints) {
    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    const tradeGood = snapshot.tradeGoods.find(
      (g) =>
        g.symbol === tradeSymbol &&
        (g.type === "IMPORT" || g.type === "EXCHANGE")
    );
    if (!tradeGood) continue;

    if (!best || tradeGood.sellPrice > best.sellPrice) {
      best = {
        waypointSymbol: waypoint.symbol,
        sellPrice: tradeGood.sellPrice,
      };
    }
  }

  return best;
}

/**
 * Return all waypoints in a system that are known fuel sources.
 * Uses the same logic as routing.ts isFuelSource (extracted for reuse).
 */
export function getFuelSourcesInSystem(
  waypoints: Waypoint[],
  resetDate: Date
): Waypoint[] {
  return waypoints.filter((waypoint) => {
    // FUEL_STATION type is always a fuel source
    if (waypoint.type === "FUEL_STATION") return true;

    // MARKETPLACE waypoints qualify only if a post-reset snapshot shows FUEL
    // as EXPORT or EXCHANGE
    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) return false;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) return false;

    return snapshot.tradeGoods.some(
      (g) =>
        g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
  });
}

/**
 * Return the nearest waypoint with a SHIPYARD trait.
 * Uses Euclidean distance from the ship's current position.
 * Returns null if no shipyard found in the provided waypoints.
 */
export function getNearestShipyard(
  waypoints: Waypoint[],
  shipX: number,
  shipY: number
): Waypoint | null {
  const shipyards = waypoints.filter((wp) =>
    wp.traits.some((t) => t.symbol === "SHIPYARD")
  );

  if (shipyards.length === 0) return null;

  return shipyards.reduce((nearest, wp) => {
    const dNearest = calcDistance(nearest.x, nearest.y, shipX, shipY);
    const dWp = calcDistance(wp.x, wp.y, shipX, shipY);
    return dWp < dNearest ? wp : nearest;
  });
}

/**
 * Return the nearest fuel source waypoint.
 * Returns null if none found.
 */
export function getNearestFuelSource(
  waypoints: Waypoint[],
  shipX: number,
  shipY: number,
  resetDate: Date
): Waypoint | null {
  const fuelSources = getFuelSourcesInSystem(waypoints, resetDate);

  if (fuelSources.length === 0) return null;

  return fuelSources.reduce((nearest, wp) => {
    const dNearest = calcDistance(nearest.x, nearest.y, shipX, shipY);
    const dWp = calcDistance(wp.x, wp.y, shipX, shipY);
    return dWp < dNearest ? wp : nearest;
  });
}
