import "server-only";

import type { components } from "@/lib/api/types";
import type { TradeLeg, TradeGoodAction } from "@/lib/automation/types";
import type { TradingSettings } from "@/lib/settings/sections/trading";
import type { EnrichedTradeRoute } from "./trade-route-policy";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getLatestMarketSnapshot, getMarketSnapshotAge } from "@/lib/db/market";
import { calcDistance, calcFuelCost, SHIP_FUEL_UNITS_PER_MARKET_UNIT } from "@/lib/nav-estimates";
import { rankTradeRoutes, enrichRouteWithSupplementals } from "./trade-route-policy";

const logger = createAutomationLogger("circuitPlanner");

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];
type MarketTradeGood = components["schemas"]["MarketTradeGood"];

const MAX_SNAPSHOT_AGE_MS = 2 * 60 * 60 * 1000; // 2 hours

// ─── Internal helpers ─────────────────────────────────────────────────────────

function calcFuelBetween(
  from: Waypoint,
  to: Waypoint,
  mode: components["schemas"]["ShipNavFlightMode"]
): number {
  if (from.symbol === to.symbol) return 0;
  const dist = calcDistance(from.x, from.y, to.x, to.y);
  return calcFuelCost(dist, mode);
}

/**
 * Find the cheapest FUEL purchase price across all fresh marketplace snapshots.
 * Returns 0 if no fuel pricing data is available (fuel cost treated as zero).
 */
function getBestFuelPrice(waypoints: Waypoint[], resetDate: Date): number {
  let best = 0;
  for (const wp of waypoints) {
    if (!wp.traits.some((t) => t.symbol === "MARKETPLACE")) continue;
    const snap = getLatestMarketSnapshot(wp.symbol, resetDate);
    if (!snap?.tradeGoods) continue;
    const fuel = snap.tradeGoods.find(
      (g) => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
    if (!fuel) continue;
    const price = Number(fuel.purchasePrice);
    if (Number.isFinite(price) && price > 0 && (best === 0 || price < best)) {
      best = price;
    }
  }
  return best;
}

/** True if the waypoint's latest snapshot shows FUEL available for purchase. */
function waypointSellsFuel(wpSymbol: string, resetDate: Date): boolean {
  const snap = getLatestMarketSnapshot(wpSymbol, resetDate);
  return (
    snap?.tradeGoods?.some(
      (g) => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
    ) ?? false
  );
}

/**
 * Simulate net cargo units held after executing all actions in the given legs.
 * Positive = cargo in hold. Used to compute available space for rebuys.
 */
function simulateCargoAfterLegs(legs: TradeLeg[]): number {
  let cargo = 0;
  for (const leg of legs) {
    for (const action of leg.actions) {
      if (action.action === "BUY") cargo += action.units;
      if (action.action === "SELL") cargo -= action.units;
    }
  }
  return Math.max(0, cargo);
}

/**
 * Gross revenue minus gross cost across all legs.
 * Fuel cost is not deducted here; it was factored in during candidate selection.
 */
function estimateCircuitGrossProfit(legs: TradeLeg[]): number {
  let profit = 0;
  for (const leg of legs) {
    for (const action of leg.actions) {
      if (action.action === "SELL") profit += action.expectedPrice * action.units;
      if (action.action === "BUY") profit -= action.expectedPrice * action.units;
    }
  }
  return profit;
}

// ─── Rebuy scanner ────────────────────────────────────────────────────────────

interface RebuyCandidate {
  tradeSymbol: string;
  purchasePrice: number;
  sellPrice: number;
  sellWaypoint: string;
  tradeVolume: number;
  /** Net profit per unit after estimated one-way fuel cost. */
  netProfitPerUnit: number;
  /** Estimated one-way fuel units: this waypoint → sell waypoint. */
  fuelUnitsToSell: number;
}

/**
 * Scan a market for goods that can be bought here and profitably sold elsewhere.
 *
 * Excludes goods already in-flight in the current circuit (bought but not yet
 * sold) to avoid competing with planned sells for the same good.
 *
 * Returns candidates sorted by netProfitPerUnit descending.
 */
function findRebuyCandidates(params: {
  atWaypoint: Waypoint;
  waypoints: Waypoint[];
  resetDate: Date;
  fuelUnitPrice: number;
  flightMode: components["schemas"]["ShipNavFlightMode"];
  /** Trade symbols already in the circuit cargo manifest — skip these. */
  excludeSymbols: Set<string>;
  /** Current fuel budget available (units). */
  fuelBudgetUnits: number;
  shipFuelCapacity: number;
}): RebuyCandidate[] {
  const {
    atWaypoint,
    waypoints,
    resetDate,
    fuelUnitPrice,
    flightMode,
    excludeSymbols,
    fuelBudgetUnits,
    shipFuelCapacity,
  } = params;

  const snap = getLatestMarketSnapshot(atWaypoint.symbol, resetDate);
  if (!snap?.tradeGoods) return [];

  const snapAge = getMarketSnapshotAge(atWaypoint.symbol, resetDate);
  if (snapAge >= MAX_SNAPSHOT_AGE_MS) return [];

  const candidates: RebuyCandidate[] = [];

  for (const buyGood of snap.tradeGoods) {
    if (buyGood.type !== "EXPORT" && buyGood.type !== "EXCHANGE") continue;
    if (excludeSymbols.has(String(buyGood.symbol))) continue;

    const purchasePrice = Number(buyGood.purchasePrice);
    const tradeVolume = Number(buyGood.tradeVolume);
    if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) continue;
    if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) continue;

    // Find the best sell market for this good
    let bestSellPrice = 0;
    let bestSellWaypoint = "";
    let bestFuelUnits = 0;

    for (const sellWp of waypoints) {
      if (!sellWp.traits.some((t) => t.symbol === "MARKETPLACE")) continue;
      if (sellWp.symbol === atWaypoint.symbol) continue;

      const sellAge = getMarketSnapshotAge(sellWp.symbol, resetDate);
      if (sellAge >= MAX_SNAPSHOT_AGE_MS) continue;

      const sellSnap = getLatestMarketSnapshot(sellWp.symbol, resetDate);
      if (!sellSnap?.tradeGoods) continue;

      const sellGood = sellSnap.tradeGoods.find(
        (g: MarketTradeGood) =>
          g.symbol === buyGood.symbol &&
          (g.type === "IMPORT" || g.type === "EXCHANGE")
      );
      if (!sellGood) continue;

      const sellPrice = Number(sellGood.sellPrice);
      if (!Number.isFinite(sellPrice) || sellPrice <= purchasePrice) continue;

      // Check fuel reachability
      const fuelUnits = calcFuelBetween(atWaypoint, sellWp, flightMode);
      if (
        shipFuelCapacity > 0 &&
        fuelUnits > fuelBudgetUnits &&
        !waypointSellsFuel(atWaypoint.symbol, resetDate)
      ) {
        continue;
      }

      const fuelCostCredits = (fuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;
      const netPerUnit = sellPrice - purchasePrice - fuelCostCredits / tradeVolume;
      if (netPerUnit <= 0) continue;

      if (sellPrice > bestSellPrice) {
        bestSellPrice = sellPrice;
        bestSellWaypoint = sellWp.symbol;
        bestFuelUnits = fuelUnits;
      }
    }

    if (!bestSellWaypoint) continue;

    const fuelCostCredits = (bestFuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;
    const netProfitPerUnit =
      bestSellPrice - purchasePrice - fuelCostCredits / tradeVolume;

    if (netProfitPerUnit > 0) {
      candidates.push({
        tradeSymbol: String(buyGood.symbol),
        purchasePrice,
        sellPrice: bestSellPrice,
        sellWaypoint: bestSellWaypoint,
        tradeVolume,
        netProfitPerUnit,
        fuelUnitsToSell: bestFuelUnits,
      });
    }
  }

  return candidates.sort((a, b) => b.netProfitPerUnit - a.netProfitPerUnit);
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Plan a multi-stop trading circuit for a large ship.
 *
 * Extends the simple buy→sell pattern so the ship is rarely running empty:
 *
 *   Leg 0 @ BuyMarket A:   BUY primary good + supplementals
 *   Leg 1 @ SellMarket B:  SELL primary good (+ same-dest supplementals)
 *   Leg 2 @ SellMarket B:  BUY rebuy goods (new goods available at B)   ← new
 *   Leg 3 @ SellMarket C:  SELL rebuy goods                             ← new
 *   Leg 4 @ SellMarket C:  BUY more rebuy goods (if stop budget allows) ← new
 *   ...
 *
 * Legs 2+ are added by scanning each sell waypoint for buy opportunities.
 * The separate BUY leg at the same waypoint as the preceding SELL leg is
 * intentional: the state machine executes BUY actions before SELL actions
 * within a single leg, so splitting them ensures sells happen first (freeing
 * cargo) before buys fill that freed space.
 *
 * Falls back gracefully when:
 *  - No profitable circuit is found (returns null; caller uses simple route)
 *  - No rebuy opportunities exist (same as simple route — returns null to
 *    avoid wrapping the already-enriched route in a no-op circuit)
 *  - Circuit profit is below minCircuitNetProfit
 *
 * @returns EnrichedTradeRoute with multi-stop legs, or null on fallback.
 */
export function planTradingCircuit(params: {
  ship: Ship;
  waypoints: Waypoint[];
  resetDate: Date;
  settings: TradingSettings;
  activeRouteKeys: Set<string>;
}): EnrichedTradeRoute | null {
  const { ship, waypoints, resetDate, settings, activeRouteKeys } = params;

  // ── 1. Seed: find best simple trade route ─────────────────────────────────
  const seededRoutes = rankTradeRoutes({
    ship,
    waypoints,
    resetDate,
    settings,
    activeRouteKeys,
  });

  if (seededRoutes.length === 0) {
    logger.info("Circuit planner: no seed routes found", {
      shipSymbol: ship.symbol,
    });
    return null;
  }

  const seedRoute = seededRoutes[0];

  // ── 2. Enrich seed with supplementals (fills cargo at the initial buy market)
  const enriched = enrichRouteWithSupplementals({
    primaryRoute: seedRoute,
    ship,
    waypoints,
    resetDate,
    settings,
  });

  const legs: TradeLeg[] = [...enriched.legs];
  let maxSnapshotAgeMs = enriched.maxSnapshotAgeMs;

  // ── 3. Track circuit state for extension ──────────────────────────────────

  // Which goods are currently "in flight" (bought but not yet sold in this
  // circuit)? Used to prevent the rebuy scanner from buying the same good
  // twice, which would create a sell conflict.
  const inFlightGoods = new Set<string>();
  for (const leg of legs) {
    for (const action of leg.actions) {
      if (action.action === "BUY") inFlightGoods.add(action.tradeSymbol);
      if (action.action === "SELL") inFlightGoods.delete(action.tradeSymbol);
    }
  }

  // Distinct waypoints visited so far (the "depth" of the circuit)
  const distinctWaypoints = new Set<string>(legs.map((l) => l.waypointSymbol));

  const waypointMap = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  const fuelUnitPrice = getBestFuelPrice(waypoints, resetDate);
  const flightMode = ship.nav.flightMode;

  // Fuel budget starts at full capacity (ship refuels proactively at any
  // market that sells fuel). We pessimistically don't rely on mid-circuit
  // refueling when planning, except to reset the budget when we know a
  // waypoint sells fuel.
  let fuelBudgetUnits = ship.fuel.capacity > 0 ? ship.fuel.capacity : Infinity;

  // Deduct fuel for the seed route already planned (buy waypoint → sell waypoint)
  const buyWp = waypointMap.get(seedRoute.buyWaypoint);
  const primarySellWp = waypointMap.get(seedRoute.sellWaypoint);
  if (buyWp && primarySellWp) {
    if (waypointSellsFuel(buyWp.symbol, resetDate)) {
      // Refuel at buy market before the sell leg — reset budget
      fuelBudgetUnits = ship.fuel.capacity > 0 ? ship.fuel.capacity : Infinity;
    }
    fuelBudgetUnits = Math.max(
      0,
      fuelBudgetUnits - calcFuelBetween(buyWp, primarySellWp, flightMode)
    );
  }

  // The last sell waypoint is our departure point for extensions
  let currentWaypointSymbol =
    enriched.legs[enriched.legs.length - 1].waypointSymbol;

  // ── 4. Extend with rebuy chains ───────────────────────────────────────────
  const remainingExtensions =
    settings.maxCircuitStops - distinctWaypoints.size;

  for (let ext = 0; ext < remainingExtensions; ext++) {
    if (fuelBudgetUnits <= 0 && ship.fuel.capacity > 0) break;

    const currentWp = waypointMap.get(currentWaypointSymbol);
    if (!currentWp) break;

    // Reset fuel budget if this waypoint sells fuel
    if (waypointSellsFuel(currentWaypointSymbol, resetDate)) {
      fuelBudgetUnits = ship.fuel.capacity > 0 ? ship.fuel.capacity : Infinity;
    }

    // How much cargo is free after all planned buys and sells?
    const cargoUsed = simulateCargoAfterLegs(legs);
    const cargoAvailable = ship.cargo.capacity - cargoUsed;

    if (cargoAvailable <= 0) break;

    // Scan current waypoint for rebuy opportunities
    const candidates = findRebuyCandidates({
      atWaypoint: currentWp,
      waypoints,
      resetDate,
      fuelUnitPrice,
      flightMode,
      excludeSymbols: new Set(inFlightGoods),
      fuelBudgetUnits,
      shipFuelCapacity: ship.fuel.capacity,
    });

    if (candidates.length === 0) break;

    // Greedily fill available cargo with best-margin candidates
    let remainingCargo = cargoAvailable;
    const rebuyActions: TradeGoodAction[] = [];
    // Group sell actions by their destination waypoint
    const sellsByDest = new Map<string, Array<{ action: TradeGoodAction; fuelUnits: number }>>();

    for (const c of candidates) {
      if (remainingCargo <= 0) break;
      const units = Math.min(c.tradeVolume, remainingCargo);
      if (units <= 0) continue;

      const snapAge = getMarketSnapshotAge(currentWaypointSymbol, resetDate);
      maxSnapshotAgeMs = Math.max(maxSnapshotAgeMs, snapAge);

      rebuyActions.push({
        tradeSymbol: c.tradeSymbol,
        units,
        action: "BUY",
        expectedPrice: c.purchasePrice,
        isPrimary: false,
      });

      const existing = sellsByDest.get(c.sellWaypoint) ?? [];
      existing.push({
        action: {
          tradeSymbol: c.tradeSymbol,
          units,
          action: "SELL",
          expectedPrice: c.sellPrice,
          isPrimary: false,
        },
        fuelUnits: c.fuelUnitsToSell,
      });
      sellsByDest.set(c.sellWaypoint, existing);

      inFlightGoods.add(c.tradeSymbol);
      remainingCargo -= units;
    }

    if (rebuyActions.length === 0) break;

    // Pick the single best sell destination (highest total sell revenue)
    let bestSellWaypointSymbol: string | null = null;
    let bestSellRevenue = 0;
    let fuelUnitsToSell = 0;

    for (const [wp, items] of sellsByDest.entries()) {
      const revenue = items.reduce((sum, { action: a }) => sum + a.expectedPrice * a.units, 0);
      if (revenue > bestSellRevenue) {
        bestSellRevenue = revenue;
        bestSellWaypointSymbol = wp;
        fuelUnitsToSell = items[0].fuelUnits; // all items share the same destination
      }
    }

    if (!bestSellWaypointSymbol) break;

    // Verify fuel to reach the next sell waypoint
    if (
      ship.fuel.capacity > 0 &&
      fuelUnitsToSell > fuelBudgetUnits &&
      !waypointSellsFuel(currentWaypointSymbol, resetDate)
    ) {
      break;
    }

    fuelBudgetUnits = Math.max(0, fuelBudgetUnits - fuelUnitsToSell);

    // Append a BUY leg at the current waypoint (separate from the preceding
    // SELL leg so sells happen first, freeing space before we buy)
    legs.push({
      waypointSymbol: currentWaypointSymbol,
      actions: rebuyActions,
    });

    // Append a SELL leg at the chosen sell destination
    const sellActions = (sellsByDest.get(bestSellWaypointSymbol) ?? []).map(
      ({ action }) => action
    );
    legs.push({
      waypointSymbol: bestSellWaypointSymbol,
      actions: sellActions,
    });

    // Mark those goods as sold (remove from in-flight)
    for (const a of sellActions) inFlightGoods.delete(a.tradeSymbol);

    distinctWaypoints.add(bestSellWaypointSymbol);
    currentWaypointSymbol = bestSellWaypointSymbol;
  }

  // ── 5. Validate ───────────────────────────────────────────────────────────

  // Only proceed if we added at least one rebuy chain beyond the seed
  if (legs.length <= enriched.legs.length) {
    logger.info("Circuit planner: no profitable rebuy extensions, falling back to simple route", {
      shipSymbol: ship.symbol,
      seedGood: seedRoute.tradeSymbol,
      seedBuy: seedRoute.buyWaypoint,
      seedSell: seedRoute.sellWaypoint,
    });
    return null;
  }

  const grossProfit = estimateCircuitGrossProfit(legs);
  if (grossProfit < settings.minCircuitNetProfit) {
    logger.info("Circuit planner: circuit below profit threshold, falling back", {
      shipSymbol: ship.symbol,
      grossProfit,
      threshold: settings.minCircuitNetProfit,
    });
    return null;
  }

  logger.info("Circuit planner: planned multi-stop circuit", {
    shipSymbol: ship.symbol,
    distinctStops: distinctWaypoints.size,
    totalLegs: legs.length,
    grossProfit,
    seedGood: seedRoute.tradeSymbol,
    seedBuy: seedRoute.buyWaypoint,
    seedSell: seedRoute.sellWaypoint,
  });

  return {
    primaryRoute: seedRoute,
    legs,
    maxSnapshotAgeMs,
  };
}
