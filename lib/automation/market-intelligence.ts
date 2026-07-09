import "server-only";

import type { components } from "@/lib/api/types";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { calcDistance, calcFuelCost, SHIP_FUEL_UNITS_PER_MARKET_UNIT } from "@/lib/nav-estimates";
import type { RoutingSettings } from "@/lib/settings/sections/routing";
import { buildSystemGraph, classifyFuelSources, planRoute } from "@/lib/automation/routing";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

export interface SellMarketMatch {
  waypointSymbol: string;
  sellPrice: number;
  fuelRequired: number;
}

export interface NetSellMarketMatch {
  waypointSymbol: string;
  grossRevenue: number;
  fuelRequired: number;
  fuelUnitPrice: number;
  fuelCostCredits: number;
  netRevenue: number;
}

function getShipPosition(ship: Ship): { x: number; y: number } {
  return {
    x: ship.nav.route.destination.x,
    y: ship.nav.route.destination.y,
  };
}

function estimateFuelRequired(ship: Ship, waypoint: Waypoint): number {
  if (ship.nav.waypointSymbol === waypoint.symbol) return 0;
  const pos = getShipPosition(ship);
  const dist = calcDistance(pos.x, pos.y, waypoint.x, waypoint.y);
  return calcFuelCost(dist, ship.nav.flightMode);
}

/**
 * Estimate the fuel cost (ship-fuel-units) to travel between two waypoints in
 * the given flight mode. Returns 0 if from and to are the same waypoint.
 *
 * Canonical helper — used across trade ranking, circuit planning, and market
 * intelligence. Import from here instead of duplicating locally.
 */
export function estimateFuelBetween(
  from: Waypoint,
  to: Waypoint,
  mode: components["schemas"]["ShipNavFlightMode"]
): number {
  if (from.symbol === to.symbol) return 0;
  const dist = calcDistance(from.x, from.y, to.x, to.y);
  return calcFuelCost(dist, mode);
}

/**
 * Find the cheapest FUEL purchase price across all fresh marketplace snapshots
 * in the provided waypoint list. Returns 0 if no fuel pricing data is available
 * (fuel cost is treated as free when price is unknown).
 *
 * Canonical helper — used across trade ranking, circuit planning, and market
 * intelligence. Import from here instead of duplicating locally.
 */
export function getBestFuelPrice(
  waypoints: Waypoint[],
  resetDate: Date
): number {
  let best: number | null = null;

  for (const waypoint of waypoints) {
    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    const fuelGood = snapshot.tradeGoods.find(
      (g) =>
        g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
    if (!fuelGood) continue;

    const purchasePrice = Number(fuelGood.purchasePrice);
    if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) continue;

    if (best === null || purchasePrice < best) {
      best = purchasePrice;
    }
  }

  return best ?? 0;
}

function canReachWaypointWithCurrentFuel(ship: Ship, waypoint: Waypoint): boolean {
  if (ship.nav.waypointSymbol === waypoint.symbol) return true;
  if (ship.fuel.capacity <= 0) return false;
  return ship.fuel.current >= estimateFuelRequired(ship, waypoint);
}

export function isWaypointReachableWithCurrentFuel(
  ship: Ship,
  waypoint: Waypoint
): boolean {
  return canReachWaypointWithCurrentFuel(ship, waypoint);
}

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

export function getBestNetSellMarketForCargo(params: {
  ship: Ship;
  cargo: Array<{
    symbol: components["schemas"]["TradeSymbol"];
    units: number;
  }>;
  resetDate: Date;
  returnWaypointSymbol?: string;
  /** Waypoint symbols to exclude from consideration (e.g. the market that just rejected the sell). */
  excludeWaypointSymbols?: string[];
  /**
   * Routing settings for the unified route planner. Feeds `driftPenaltyMultiplier`
   * and `plausibleFuelCostMultiplier` into the outbound + return route plans.
   */
  routingSettings: RoutingSettings;
}): NetSellMarketMatch | null {
  const { ship, cargo, resetDate, returnWaypointSymbol, excludeWaypointSymbols, routingSettings } = params;

  const systemSymbol = ship.nav.systemSymbol;
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return null;

  const cargoBySymbol = new Map<string, number>();
  for (const item of cargo) {
    if (item.symbol === "FUEL") continue;
    if (!Number.isFinite(item.units) || item.units <= 0) continue;
    cargoBySymbol.set(item.symbol, (cargoBySymbol.get(item.symbol) ?? 0) + item.units);
  }
  if (cargoBySymbol.size === 0) return null;

  const waypointBySymbol = new Map(waypoints.map((waypoint) => [waypoint.symbol, waypoint]));
  const returnWaypoint = returnWaypointSymbol
    ? waypointBySymbol.get(returnWaypointSymbol)
    : undefined;
  const fuelUnitPrice = getBestFuelPrice(waypoints, resetDate);

  const systemGraph = buildSystemGraph({ systemSymbol, waypoints, resetDate });

  let best: NetSellMarketMatch | null = null;

  for (const waypoint of waypoints) {
    if (excludeWaypointSymbols?.includes(waypoint.symbol)) continue;

    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    let grossRevenue = 0;
    for (const [symbol, units] of cargoBySymbol.entries()) {
      const tradeGood = snapshot.tradeGoods.find(
        (g) =>
          g.symbol === symbol && (g.type === "IMPORT" || g.type === "EXCHANGE")
      );
      if (!tradeGood) continue;
      grossRevenue += units * tradeGood.sellPrice;
    }

    if (grossRevenue <= 0) continue;

    // Plan approach and (if a return waypoint is set) return. Skip markets
    // that can't be reached in CRUISE — those would silently DRIFT.
    const outbound = planRoute({
      ship: {
        originSymbol: ship.nav.waypointSymbol,
        fuelCurrent: ship.fuel.current,
        fuelCapacity: ship.fuel.capacity,
        engineSpeed: ship.engine.speed,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: waypoint.symbol,
      graph: systemGraph,
      driftPenaltyMultiplier: routingSettings.driftPenaltyMultiplier,
      plausibleFuelCostMultiplier:
        routingSettings.plausibleFuelCostMultiplier,
    });
    if (outbound.kind !== "ROUTE") continue;
    if (outbound.usedDriftLegs > 0) continue;

    let returnFuel = 0;
    if (returnWaypoint && waypoint.symbol !== returnWaypoint.symbol) {
      const ret = planRoute({
        ship: {
          originSymbol: waypoint.symbol,
          // Hypothetical: full tank after selling (proactive refuel would
          // top up the ship at the sell market if it sells fuel; if not,
          // the return still needs to be reachable in CRUISE via the
          // graph's fuel sources).
          fuelCurrent: ship.fuel.capacity,
          fuelCapacity: ship.fuel.capacity,
          engineSpeed: ship.engine.speed,
          allowedModes: ["CRUISE", "DRIFT"],
        },
        destinationSymbol: returnWaypoint.symbol,
        graph: systemGraph,
        driftPenaltyMultiplier: routingSettings.driftPenaltyMultiplier,
        plausibleFuelCostMultiplier:
          routingSettings.plausibleFuelCostMultiplier,
      });
      if (ret.kind !== "ROUTE") continue;
      if (ret.usedDriftLegs > 0) continue;
      returnFuel = ret.totalFuel;
    }
    const fuelRequired = outbound.totalFuel + returnFuel;
    const fuelCostCredits = (fuelRequired / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;
    const netRevenue = grossRevenue - fuelCostCredits;

    const candidate: NetSellMarketMatch = {
      waypointSymbol: waypoint.symbol,
      grossRevenue,
      fuelRequired,
      fuelUnitPrice,
      fuelCostCredits,
      netRevenue,
    };

    if (!best) {
      best = candidate;
      continue;
    }

    if (candidate.netRevenue > best.netRevenue) {
      best = candidate;
      continue;
    }

    if (candidate.netRevenue === best.netRevenue) {
      if (candidate.grossRevenue > best.grossRevenue) {
        best = candidate;
        continue;
      }

      if (candidate.grossRevenue === best.grossRevenue) {
        if (candidate.fuelRequired < best.fuelRequired) {
          best = candidate;
          continue;
        }

        if (
          candidate.fuelRequired === best.fuelRequired &&
          candidate.waypointSymbol.localeCompare(best.waypointSymbol) < 0
        ) {
          best = candidate;
        }
      }
    }
  }

  return best;
}

/**
 * Find the best sell market that is reachable with the ship's current fuel.
 *
 * Ranks by sellPrice descending with fuelRequired as a tie-breaker.
 * Returns null when no reachable market snapshot exists for the good.
 */
export function getBestReachableSellMarket(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): SellMarketMatch | null {
  const matches = getReachableSellMarketsForSymbol(tradeSymbol, ship, resetDate);
  return matches[0] ?? null;
}

export function getKnownSellMarketsForSymbol(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): SellMarketMatch[] {
  const systemSymbol = ship.nav.systemSymbol;
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return [];

  const matches: SellMarketMatch[] = [];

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

    matches.push({
      waypointSymbol: waypoint.symbol,
      sellPrice: tradeGood.sellPrice,
      fuelRequired: estimateFuelRequired(ship, waypoint),
    });
  }

  return matches.sort((a, b) => {
    if (b.sellPrice !== a.sellPrice) return b.sellPrice - a.sellPrice;
    return a.fuelRequired - b.fuelRequired;
  });
}

export function getReachableSellMarketsForSymbol(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): SellMarketMatch[] {
  const systemSymbol = ship.nav.systemSymbol;
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return [];

  const matches: SellMarketMatch[] = [];

  for (const waypoint of waypoints) {
    const hasMarketplace = waypoint.traits.some(
      (t) => t.symbol === "MARKETPLACE"
    );
    if (!hasMarketplace) continue;
    if (!canReachWaypointWithCurrentFuel(ship, waypoint)) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    const tradeGood = snapshot.tradeGoods.find(
      (g) =>
        g.symbol === tradeSymbol &&
        (g.type === "IMPORT" || g.type === "EXCHANGE")
    );
    if (!tradeGood) continue;

    const fuelRequired = estimateFuelRequired(ship, waypoint);
    matches.push({
      waypointSymbol: waypoint.symbol,
      sellPrice: tradeGood.sellPrice,
      fuelRequired,
    });
  }

  return matches.sort((a, b) => {
    if (b.sellPrice !== a.sellPrice) return b.sellPrice - a.sellPrice;
    return a.fuelRequired - b.fuelRequired;
  });
}

/**
 * Return all waypoints in a system that are CONFIRMED fuel sources —
 * FUEL_STATION type, or a MARKETPLACE with a fresh post-reset snapshot
 * showing FUEL as EXPORT/EXCHANGE.
 *
 * Thin wrapper over `classifyFuelSources` from the unified route planner;
 * used by legacy helpers that only need "is this a confirmed fuel source
 * yes/no" rather than the full tier map.
 */
function getConfirmedFuelSourcesInSystem(
  waypoints: Waypoint[],
  resetDate: Date
): Waypoint[] {
  const tiers = classifyFuelSources(waypoints, resetDate);
  return waypoints.filter((wp) => tiers.get(wp.symbol) === "CONFIRMED");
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
  const fuelSources = getConfirmedFuelSourcesInSystem(waypoints, resetDate);

  if (fuelSources.length === 0) return null;

  return fuelSources.reduce((nearest, wp) => {
    const dNearest = calcDistance(nearest.x, nearest.y, shipX, shipY);
    const dWp = calcDistance(wp.x, wp.y, shipX, shipY);
    return dWp < dNearest ? wp : nearest;
  });
}

/**
 * Return the nearest fuel source reachable with current fuel.
 */
export function getNearestReachableFuelSource(
  ship: Ship,
  waypoints: Waypoint[],
  resetDate: Date
): Waypoint | null {
  const fuelSources = getConfirmedFuelSourcesInSystem(waypoints, resetDate).filter(
    (wp) => canReachWaypointWithCurrentFuel(ship, wp)
  );

  if (fuelSources.length === 0) return null;

  const pos = getShipPosition(ship);
  return fuelSources.reduce((nearest, wp) => {
    const dNearest = calcDistance(nearest.x, nearest.y, pos.x, pos.y);
    const dWp = calcDistance(wp.x, wp.y, pos.x, pos.y);
    return dWp < dNearest ? wp : nearest;
  });
}

// ─── Trade buying intelligence ────────────────────────────────────────────────

export interface BuyMarketMatch {
  waypointSymbol: string;
  purchasePrice: number;
  tradeVolume: number;
  fuelRequired: number;
}

/**
 * Find all known markets in the ship's system that sell (EXPORT or EXCHANGE)
 * a given trade good, sorted by lowest purchase price then least fuel required.
 *
 * Uses only SQLite market snapshots — no live API calls.
 * Only returns markets with a post-reset snapshot that includes tradeGoods.
 */
export function getBuyMarketsForGood(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): BuyMarketMatch[] {
  const systemSymbol = ship.nav.systemSymbol;
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return [];

  const matches: BuyMarketMatch[] = [];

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
        (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
    if (!tradeGood) continue;

    const purchasePrice = Number(tradeGood.purchasePrice);
    const tradeVolume = Number(tradeGood.tradeVolume);
    if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) continue;
    if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) continue;

    matches.push({
      waypointSymbol: waypoint.symbol,
      purchasePrice,
      tradeVolume,
      fuelRequired: estimateFuelRequired(ship, waypoint),
    });
  }

  return matches.sort((a, b) => {
    if (a.purchasePrice !== b.purchasePrice) return a.purchasePrice - b.purchasePrice;
    return a.fuelRequired - b.fuelRequired;
  });
}

/**
 * Find the best (lowest purchase price) market to buy a good from, within
 * the ship's current system, reachable with current fuel.
 *
 * Returns null if no reachable snapshot exists for the good.
 */
export function getBestReachableBuyMarket(
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): BuyMarketMatch | null {
  const all = getBuyMarketsForGood(tradeSymbol, ship, resetDate);
  // fuel.capacity <= 0 means solar-powered (probe) — always reachable
  const fuelBudget = ship.fuel.capacity <= 0 ? Infinity : ship.fuel.current;
  return all.find((m) => m.fuelRequired <= fuelBudget) ?? null;
}
