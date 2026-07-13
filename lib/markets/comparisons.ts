import "server-only";

import type { components } from "@/lib/api/types";
import { getCachedWaypointsByTrait } from "@/lib/db/waypoints";
import { getLatestMarketPricingSnapshotsForWaypoints } from "@/lib/db/market";
import {
  calcDistance,
  calcFuelCost,
  SHIP_FUEL_UNITS_PER_MARKET_UNIT,
} from "@/lib/nav-estimates";

type MarketTradeGood = components["schemas"]["MarketTradeGood"];
type SupplyLevel = components["schemas"]["SupplyLevel"];
type ActivityLevel = components["schemas"]["ActivityLevel"];

export interface TradeRoute {
  /** Trade symbol, e.g. "IRON_ORE" */
  tradeSymbol: string;
  /** Waypoint where you purchase this good */
  buyWaypoint: string;
  buyType: "EXPORT" | "EXCHANGE";
  buyPrice: number;
  buySupply: SupplyLevel;
  /** Waypoint where you sell this good */
  sellWaypoint: string;
  sellType: "IMPORT" | "EXCHANGE";
  sellPrice: number;
  sellActivity: ActivityLevel | undefined;
  /** Euclidean distance between the two waypoints, rounded */
  distance: number;
  /** Fuel units consumed travelling in CRUISE mode */
  fuelUnits: number;
  /**
   * Best known FUEL purchase price (per market unit) across the system.
   * Null when no fuel pricing data is available.
   */
  fuelPricePerMarketUnit: number | null;
  /**
   * Estimated credit cost of fuel for this leg.
   * Null when no fuel pricing data is available.
   */
  fuelCredits: number | null;
  /**
   * Per-unit margin: sellPrice - buyPrice.
   * Multiply by cargo quantity and subtract fuelCredits to get net profit.
   */
  unitMargin: number;
}

interface GoodSource {
  waypointSymbol: string;
  x: number;
  y: number;
  good: MarketTradeGood;
}

/**
 * Build the full cross-product of buy→sell trade routes for all markets within
 * a system (or all known systems when `systemSymbol` is undefined).
 *
 * Only considers markets where we have a full pricing snapshot (ship docked).
 * Routes where buy and sell market are the same waypoint are excluded.
 *
 * Sorted by net profit descending (falls back to gross profit when fuel price
 * is unknown). Negative-profit routes appear at the bottom.
 */
export function buildTradeRoutesForSystem(
  systemSymbol: string | undefined,
  resetDate: Date
): TradeRoute[] {
  // All MARKETPLACE waypoints (filter by system when specified)
  const allMarketWaypoints = getCachedWaypointsByTrait("MARKETPLACE", resetDate);
  const systemWaypoints = systemSymbol
    ? allMarketWaypoints.filter((wp) => wp.systemSymbol === systemSymbol)
    : allMarketWaypoints;

  if (systemWaypoints.length === 0) return [];

  const waypointSymbols = systemWaypoints.map((wp) => wp.symbol);
  const waypointCoords = new Map(
    systemWaypoints.map((wp) => [wp.symbol, { x: wp.x, y: wp.y }])
  );

  // Bulk-fetch pricing snapshots (only markets where a ship was docked)
  const snapshots = getLatestMarketPricingSnapshotsForWaypoints(
    waypointSymbols,
    resetDate
  );

  if (snapshots.size === 0) return [];

  // ── Find best FUEL purchase price across all snapshots ────────────────────
  let bestFuelPrice: number | null = null;
  for (const { market } of snapshots.values()) {
    if (!market.tradeGoods) continue;
    for (const good of market.tradeGoods) {
      if (good.symbol !== "FUEL") continue;
      if (good.type !== "EXPORT" && good.type !== "EXCHANGE") continue;
      const p = good.purchasePrice;
      if (bestFuelPrice === null || p < bestFuelPrice) bestFuelPrice = p;
    }
  }

  // ── Collect buy and sell sources per trade symbol ─────────────────────────
  const buySources = new Map<string, GoodSource[]>();
  const sellDestinations = new Map<string, GoodSource[]>();

  for (const [waypointSymbol, { market }] of snapshots.entries()) {
    const coords = waypointCoords.get(waypointSymbol);
    if (!coords || !market.tradeGoods) continue;

    for (const good of market.tradeGoods) {
      const source: GoodSource = {
        waypointSymbol,
        x: coords.x,
        y: coords.y,
        good,
      };

      // FUEL is used only for cost estimation — exclude it from trade routes
      if (good.symbol === "FUEL") continue;

      if (good.type === "EXPORT" || good.type === "EXCHANGE") {
        const list = buySources.get(good.symbol) ?? [];
        list.push(source);
        buySources.set(good.symbol, list);
      }

      if (good.type === "IMPORT" || good.type === "EXCHANGE") {
        const list = sellDestinations.get(good.symbol) ?? [];
        list.push(source);
        sellDestinations.set(good.symbol, list);
      }
    }
  }

  // ── Cross-product all buy × sell pairs per trade symbol ───────────────────
  const routes: TradeRoute[] = [];

  for (const [tradeSymbol, buyers] of buySources.entries()) {
    const sellers = sellDestinations.get(tradeSymbol);
    if (!sellers || sellers.length === 0) continue;

    for (const buyer of buyers) {
      for (const seller of sellers) {
        // Skip same-market routes (no travel required, no arbitrage)
        if (buyer.waypointSymbol === seller.waypointSymbol) continue;

        const rawDist = calcDistance(buyer.x, buyer.y, seller.x, seller.y);
        const distance = Math.round(rawDist);
        const fuelUnits = calcFuelCost(rawDist, "CRUISE");

        const fuelCredits =
          bestFuelPrice !== null
            ? Math.round(
                (fuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * bestFuelPrice
              )
            : null;

        const unitMargin = seller.good.sellPrice - buyer.good.purchasePrice;

        routes.push({
          tradeSymbol,
          buyWaypoint: buyer.waypointSymbol,
          buyType: buyer.good.type as "EXPORT" | "EXCHANGE",
          buyPrice: buyer.good.purchasePrice,
          buySupply: buyer.good.supply,
          sellWaypoint: seller.waypointSymbol,
          sellType: seller.good.type as "IMPORT" | "EXCHANGE",
          sellPrice: seller.good.sellPrice,
          sellActivity: seller.good.activity,
          distance,
          fuelUnits,
          fuelPricePerMarketUnit: bestFuelPrice,
          fuelCredits,
          unitMargin,
        });
      }
    }
  }

  // Sort descending by net profit at 40 units (fuel cost is static per leg).
  // Falls back to gross margin × 40 when fuel price is unknown.
  // Negative routes naturally sink to the bottom.
  routes.sort((a, b) => {
    const aVal = a.unitMargin * 40 - (a.fuelCredits ?? 0);
    const bVal = b.unitMargin * 40 - (b.fuelCredits ?? 0);
    return bVal - aVal;
  });

  return routes;
}
