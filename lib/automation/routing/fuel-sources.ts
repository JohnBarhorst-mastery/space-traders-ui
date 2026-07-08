import "server-only";

import { getLatestMarketSnapshot } from "@/lib/db/market";

import type { FuelSourceTier, Waypoint } from "./types";

/**
 * Classify every waypoint in a system by fuel-source certainty tier.
 *
 * Used by the unified route planner (Dijkstra edge weights depend on tier)
 * and by diagnostics.
 */
export function classifyFuelSources(
  waypoints: Waypoint[],
  resetDate: Date
): Map<string, FuelSourceTier> {
  const tiers = new Map<string, FuelSourceTier>();

  for (const wp of waypoints) {
    tiers.set(wp.symbol, classifyOne(wp, resetDate));
  }

  return tiers;
}

/**
 * Classify a single waypoint. Extracted so callers can spot-check without
 * building a full map.
 */
export function classifyOne(waypoint: Waypoint, resetDate: Date): FuelSourceTier {
  if (waypoint.type === "FUEL_STATION") return "CONFIRMED";

  const hasMarketplace = waypoint.traits.some((t) => t.symbol === "MARKETPLACE");
  if (!hasMarketplace) return "UNKNOWN";

  const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
  const sellsFuel = snapshot?.tradeGoods?.some(
    (g) => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
  );

  return sellsFuel ? "CONFIRMED" : "PLAUSIBLE";
}

/**
 * Build a compact ordered fingerprint of a fuel-source map. Cache keys use
 * this to invalidate planner memoization when new intel arrives (a PLAUSIBLE
 * upgrading to CONFIRMED changes the hash).
 */
export function fuelSourceHash(tiers: ReadonlyMap<string, FuelSourceTier>): string {
  // Sort by symbol so the hash is stable regardless of iteration order.
  const entries = [...tiers.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([sym, tier]) => `${sym}=${tier}`);
  return entries.join("|");
}
