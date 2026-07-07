import "server-only";

import type { components } from "@/lib/api/types";
import type { TradeLeg, TradeGoodAction } from "@/lib/automation/types";
import type { TradingSettings } from "@/lib/settings/sections/trading";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getLatestMarketSnapshot, getMarketSnapshotAge } from "@/lib/db/market";
import { calcDistance, calcFuelCost, SHIP_FUEL_UNITS_PER_MARKET_UNIT } from "@/lib/nav-estimates";

const logger = createAutomationLogger("tradeRoutePolicy");

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];
type MarketTradeGood = components["schemas"]["MarketTradeGood"];

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Snapshot age at which confidence starts fading (30 minutes in ms).
 * Routes with fresher data are weighted more heavily.
 */
const CONFIDENCE_FADE_MS = 30 * 60 * 1000;

/**
 * Snapshot age at which a route is excluded entirely (2 hours in ms).
 * Stale data is too unreliable to commit cargo capital to.
 */
const MAX_SNAPSHOT_AGE_MS = 2 * 60 * 60 * 1000;

/** Price tolerance before a BUY is abandoned at the gate (10%). */
export const BUY_PRICE_TOLERANCE = 1.1;

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TradeRoute {
  buyWaypoint: string;
  sellWaypoint: string;
  tradeSymbol: string;
  /** Units the market can transact at the quoted price per interaction. */
  tradeVolume: number;
  purchasePrice: number;
  sellPrice: number;
  /** Estimated one-way fuel units: buy market → sell market (CRUISE). */
  outboundFuelUnits: number;
  /** Estimated one-way fuel units: sell market → buy market (CRUISE, return leg). */
  returnFuelUnits: number;
  /** Total fuel cost in credits for the round trip using CRUISE flight mode. */
  roundTripFuelCostCredits: number;
  /** Total fuel cost in credits for the round trip using DRIFT flight mode (last-resort fallback). */
  roundTripDriftFuelCostCredits: number;
  /** Gross profit before fuel: (sellPrice - purchasePrice) × tradeVolume. */
  grossProfit: number;
  /** Net profit after round-trip fuel cost. */
  netProfit: number;
  /** Net profit as a fraction of capital invested (0–1). */
  marginFraction: number;
  /** Age (ms) of the older of the two snapshots used for pricing. */
  snapshotAgeMs: number;
  /** 0–1 confidence multiplier derived from snapshot age. */
  confidence: number;
  /** Final score used for ranking: netProfit × confidence. */
  score: number;
}

export interface EnrichedTradeRoute {
  primaryRoute: TradeRoute;
  /** Ordered list of stops including buys, optional detour, and primary sell. */
  legs: TradeLeg[];
  /** Age (ms) of the oldest snapshot used across all legs. */
  maxSnapshotAgeMs: number;
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

function getShipPosition(ship: Ship): { x: number; y: number } {
  return {
    x: ship.nav.route.destination.x,
    y: ship.nav.route.destination.y,
  };
}

function estimateFuelBetween(
  fromWaypoint: Waypoint,
  toWaypoint: Waypoint,
  flightMode: components["schemas"]["ShipNavFlightMode"]
): number {
  if (fromWaypoint.symbol === toWaypoint.symbol) return 0;
  const dist = calcDistance(
    fromWaypoint.x,
    fromWaypoint.y,
    toWaypoint.x,
    toWaypoint.y
  );
  return calcFuelCost(dist, flightMode);
}

function estimateFuelFromShip(
  ship: Ship,
  waypoint: Waypoint,
  mode?: components["schemas"]["ShipNavFlightMode"]
): number {
  if (ship.nav.waypointSymbol === waypoint.symbol) return 0;
  const pos = getShipPosition(ship);
  const dist = calcDistance(pos.x, pos.y, waypoint.x, waypoint.y);
  return calcFuelCost(dist, mode ?? ship.nav.flightMode);
}

function calcConfidence(snapshotAgeMs: number): number {
  if (snapshotAgeMs >= MAX_SNAPSHOT_AGE_MS) return 0;
  return Math.max(0, 1 - snapshotAgeMs / CONFIDENCE_FADE_MS);
}

/**
 * Find the best known FUEL purchase price across all marketplace snapshots.
 * Used to convert fuel units into credit cost for route scoring.
 * Returns 0 if no fuel pricing data is available (fuel cost treated as free).
 */
function getBestFuelPrice(waypoints: Waypoint[], resetDate: Date): number {
  let best = 0;
  for (const wp of waypoints) {
    const hasMarket = wp.traits.some((t) => t.symbol === "MARKETPLACE");
    if (!hasMarket) continue;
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

/**
 * True if the buy waypoint's latest market snapshot shows FUEL available for
 * purchase (EXPORT or EXCHANGE). When true, the fuel gate can be relaxed: the
 * ship only needs enough fuel to reach the buy market, after which it refuels
 * before starting the sell leg.
 */
function waypointSellsFuel(waypoint: Waypoint, resetDate: Date): boolean {
  const snap = getLatestMarketSnapshot(waypoint.symbol, resetDate);
  if (!snap?.tradeGoods) return false;
  return snap.tradeGoods.some(
    (g) => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
  );
}

/**
 * True when the ship can complete the route given its current fuel.
 *
 * Two scenarios are accepted:
 *  1. No refueling needed — ship has enough fuel for the full round trip.
 *  2. Buy market sells fuel — ship only needs enough fuel to reach the buy
 *     market. After refueling there it departs on the sell leg with a full
 *     tank; the remaining legs (buy→sell + sell→buy) must each fit within
 *     the ship's fuel capacity.
 *
 * Ships with capacity <= 0 (solar-powered probes) are always considered capable.
 */
function canShipCompleteRoundTrip(params: {
  ship: Ship;
  /** Fuel needed from the ship's current position to the buy waypoint. */
  fuelToReachBuy: number;
  /** Fuel needed from the buy waypoint to the sell waypoint. */
  fuelBuyToSell: number;
  /** Fuel needed for the return leg: sell waypoint → buy waypoint. */
  returnFuelUnits: number;
  /** True if the buy waypoint's latest snapshot shows FUEL available to purchase. */
  buyWpSellsFuel: boolean;
}): boolean {
  const { ship, fuelToReachBuy, fuelBuyToSell, returnFuelUnits, buyWpSellsFuel } = params;
  if (ship.fuel.capacity <= 0) return true;

  // Scenario 1: enough current fuel to cover the entire round trip without stopping.
  if (ship.fuel.current >= fuelToReachBuy + fuelBuyToSell + returnFuelUnits) return true;

  // Scenario 2: buy market sells fuel — only need to reach it; refuel there
  // before the sell leg. The sell leg + return must fit within a full tank.
  if (buyWpSellsFuel) {
    return (
      ship.fuel.current >= fuelToReachBuy &&
      ship.fuel.capacity >= fuelBuyToSell + returnFuelUnits
    );
  }

  return false;
}

// ─── Route ranking ────────────────────────────────────────────────────────────

/**
 * Score and rank all viable trade routes in the ship's current system.
 *
 * A route is the pairing of a market that EXPORTs a good (buy cheap) with a
 * market that IMPORTs the same good (sell dear). Exchange goods are considered
 * for both buy and sell sides.
 *
 * Routes are filtered by:
 *  - Minimum profit margin from settings
 *  - Snapshot age ≤ MAX_SNAPSHOT_AGE_MS (2 hours)
 *  - Fuel reachability: ship must be able to reach the buy market AND complete
 *    the buy→sell + sell→buy legs (refueling at the buy market if it sells fuel)
 *  - Not already in the active set (exclusivity: one ship per route triplet)
 *
 * Routes are scored by: netProfit × confidence
 */
export function rankTradeRoutes(params: {
  ship: Ship;
  waypoints: Waypoint[];
  resetDate: Date;
  settings: TradingSettings;
  /** Set of active route keys to exclude (format: "buyWp|sellWp|symbol"). */
  activeRouteKeys: Set<string>;
}): TradeRoute[] {
  const { ship, waypoints, resetDate, settings, activeRouteKeys } = params;

  const marketWaypoints = waypoints.filter((wp) =>
    wp.traits.some((t) => t.symbol === "MARKETPLACE")
  );

  if (marketWaypoints.length < 2) return [];

  const fuelUnitPrice = getBestFuelPrice(waypoints, resetDate);

  const routes: TradeRoute[] = [];

  // Diagnostic counters — logged when no routes are found to explain why.
  const excluded = {
    noSnapshotAtBuy: 0,
    staleSnapshotAtBuy: 0,
    noSnapshotAtSell: 0,
    staleSnapshotAtSell: 0,
    noImporter: 0,
    negativeProfitability: 0,
    belowMinMargin: 0,
    fuelInsufficient: 0,
    zeroConfidence: 0,
    alreadyActive: 0,
  };

  for (const buyWp of marketWaypoints) {
    const buySnap = getLatestMarketSnapshot(buyWp.symbol, resetDate);
    if (!buySnap?.tradeGoods) {
      excluded.noSnapshotAtBuy++;
      continue;
    }

    const buyAgeMs = getMarketSnapshotAge(buyWp.symbol, resetDate);
    if (buyAgeMs >= MAX_SNAPSHOT_AGE_MS) {
      excluded.staleSnapshotAtBuy++;
      continue;
    }

    // Hoist per-buy-waypoint calculations used inside the inner loops
    const fuelToReachBuy = estimateFuelFromShip(ship, buyWp);
    const buyWpSellsFuelFlag = waypointSellsFuel(buyWp, resetDate);

    // Goods this market sells (EXPORT or EXCHANGE)
    const exportGoods = buySnap.tradeGoods.filter(
      (g: MarketTradeGood) => g.type === "EXPORT" || g.type === "EXCHANGE"
    );

    for (const buyGood of exportGoods) {
      const purchasePrice = Number(buyGood.purchasePrice);
      const tradeVolume = Number(buyGood.tradeVolume);
      if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) continue;
      if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) continue;

      for (const sellWp of marketWaypoints) {
        if (sellWp.symbol === buyWp.symbol) continue;

        const sellSnap = getLatestMarketSnapshot(sellWp.symbol, resetDate);
        if (!sellSnap?.tradeGoods) {
          excluded.noSnapshotAtSell++;
          continue;
        }

        const sellAgeMs = getMarketSnapshotAge(sellWp.symbol, resetDate);
        if (sellAgeMs >= MAX_SNAPSHOT_AGE_MS) {
          excluded.staleSnapshotAtSell++;
          continue;
        }

        const sellGood = sellSnap.tradeGoods.find(
          (g: MarketTradeGood) =>
            g.symbol === buyGood.symbol &&
            (g.type === "IMPORT" || g.type === "EXCHANGE")
        );
        if (!sellGood) {
          excluded.noImporter++;
          continue;
        }

        const sellPrice = Number(sellGood.sellPrice);
        if (!Number.isFinite(sellPrice) || sellPrice <= purchasePrice) {
          excluded.negativeProfitability++;
          continue;
        }

        // Fuel cost for both legs — CRUISE (primary scoring) and DRIFT (bootstrap fallback).
        // fuelToReachBuy is hoisted above; fuelBuyToSell is route-specific.
        const fuelBuyToSell = estimateFuelBetween(buyWp, sellWp, ship.nav.flightMode);
        const returnFuelUnits = estimateFuelBetween(sellWp, buyWp, ship.nav.flightMode);
        const outboundFuelUnits = fuelToReachBuy + fuelBuyToSell;

        if (!canShipCompleteRoundTrip({
          ship,
          fuelToReachBuy,
          fuelBuyToSell,
          returnFuelUnits,
          buyWpSellsFuel: buyWpSellsFuelFlag,
        })) {
          excluded.fuelInsufficient++;
          continue;
        }

        const roundTripFuelCostCredits = ((outboundFuelUnits + returnFuelUnits) / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;

        // DRIFT equivalent: 1 fuel unit per leg regardless of distance — last-resort bootstrap cost
        const driftOutboundFuelUnits = estimateFuelFromShip(ship, buyWp, "DRIFT") + estimateFuelBetween(buyWp, sellWp, "DRIFT");
        const driftReturnFuelUnits = estimateFuelBetween(sellWp, buyWp, "DRIFT");
        const roundTripDriftFuelCostCredits = ((driftOutboundFuelUnits + driftReturnFuelUnits) / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;

        const grossProfit = (sellPrice - purchasePrice) * tradeVolume;
        const netProfit = grossProfit - roundTripFuelCostCredits;

        const capital = purchasePrice * tradeVolume;
        const marginFraction = capital > 0 ? netProfit / capital : 0;
        if (marginFraction * 100 < settings.minProfitMarginPercent) {
          excluded.belowMinMargin++;
          continue;
        }

        const snapshotAgeMs = Math.max(buyAgeMs, sellAgeMs);
        const confidence = calcConfidence(snapshotAgeMs);
        if (confidence <= 0) {
          excluded.zeroConfidence++;
          continue;
        }

        const routeKey = `${buyWp.symbol}|${sellWp.symbol}|${buyGood.symbol}`;
        if (activeRouteKeys.has(routeKey)) {
          excluded.alreadyActive++;
          continue;
        }

        routes.push({
          buyWaypoint: buyWp.symbol,
          sellWaypoint: sellWp.symbol,
          tradeSymbol: String(buyGood.symbol),
          tradeVolume,
          purchasePrice,
          sellPrice,
          outboundFuelUnits,
          returnFuelUnits,
          roundTripFuelCostCredits,
          roundTripDriftFuelCostCredits,
          grossProfit,
          netProfit,
          marginFraction,
          snapshotAgeMs,
          confidence,
          score: netProfit * confidence,
        });
      }
    }
  }

  if (routes.length === 0) {
    logger.info("No viable routes found — exclusion breakdown", {
      shipSymbol: ship.symbol,
      system: ship.nav.systemSymbol,
      marketWaypoints: marketWaypoints.length,
      minProfitMarginPercent: settings.minProfitMarginPercent,
      shipFuelCurrent: ship.fuel.current,
      shipFuelCapacity: ship.fuel.capacity,
      excluded,
    });
  }

  return routes.sort((a, b) => b.score - a.score);
}

// ─── Supplemental cargo enrichment ───────────────────────────────────────────

interface SupplementalCandidate {
  tradeSymbol: string;
  buyWaypoint: string;
  sellWaypoint: string;
  purchasePrice: number;
  sellPrice: number;
  tradeVolume: number;
  /** Extra fuel cost (credits) beyond what the primary route already pays. */
  extraFuelCostCredits: number;
  netProfitPerUnit: number;
  /** True if this good needs a detour stop to sell. */
  needsDetour: boolean;
}

/**
 * Check whether a candidate detour waypoint is "on-path" between the buy and
 * sell markets (does not require significant backtracking).
 *
 * The detour is on-path when:
 *   dist(buy→detour) + dist(detour→sell) ≤ dist(buy→sell) × (1 + maxDetourRatio)
 */
function isDetourOnPath(
  buyWp: Waypoint,
  detourWp: Waypoint,
  sellWp: Waypoint,
  maxDetourRatio: number
): boolean {
  const directDist = calcDistance(buyWp.x, buyWp.y, sellWp.x, sellWp.y);
  const detourDist =
    calcDistance(buyWp.x, buyWp.y, detourWp.x, detourWp.y) +
    calcDistance(detourWp.x, detourWp.y, sellWp.x, sellWp.y);
  return detourDist <= directDist * (1 + maxDetourRatio);
}

/**
 * Enrich a primary trade route with supplemental cargo fills.
 *
 * After buying the primary good (using up to tradeVolume cargo slots), the
 * ship may have spare capacity. This function finds other goods available at
 * the primary buy market (and at any waypoints already on the route) that
 * can be profitably sold at the primary sell destination or at a single
 * on-path detour stop.
 *
 * Cargo is allocated greedily: primary first, then supplementals sorted by
 * net profit per unit descending. The optional detour stop chosen is the one
 * with the highest incremental profit after detour fuel cost.
 */
export function enrichRouteWithSupplementals(params: {
  primaryRoute: TradeRoute;
  ship: Ship;
  waypoints: Waypoint[];
  resetDate: Date;
  settings: TradingSettings;
}): EnrichedTradeRoute {
  const { primaryRoute, ship, waypoints, resetDate, settings } = params;

  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  const flightMode = ship.nav.flightMode;

  const buyWp = waypointBySymbol.get(primaryRoute.buyWaypoint);
  const sellWp = waypointBySymbol.get(primaryRoute.sellWaypoint);

  // Resolve primary units: fill up to tradeVolume or full cargo
  const primaryUnits = Math.min(primaryRoute.tradeVolume, ship.cargo.capacity);
  let remainingCargo = ship.cargo.capacity - primaryUnits;

  const fuelUnitPrice = getBestFuelPrice(waypoints, resetDate);

  const candidates: SupplementalCandidate[] = [];
  let maxSnapshotAgeMs = primaryRoute.snapshotAgeMs;

  // Helper: find supplemental candidates at a given source market
  function scanForSupplementals(
    sourceWpSymbol: string,
    primarySellWpSymbol: string
  ): void {
    const sourceSnap = getLatestMarketSnapshot(sourceWpSymbol, resetDate);
    if (!sourceSnap?.tradeGoods) return;

    const sourceAgeMs = getMarketSnapshotAge(sourceWpSymbol, resetDate);
    if (sourceAgeMs >= MAX_SNAPSHOT_AGE_MS) return;
    maxSnapshotAgeMs = Math.max(maxSnapshotAgeMs, sourceAgeMs);

    const sourceWp = waypointBySymbol.get(sourceWpSymbol);

    for (const buyGood of sourceSnap.tradeGoods) {
      if (buyGood.symbol === primaryRoute.tradeSymbol) continue;
      if (buyGood.type !== "EXPORT" && buyGood.type !== "EXCHANGE") continue;

      const purchasePrice = Number(buyGood.purchasePrice);
      const tradeVolume = Number(buyGood.tradeVolume);
      if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) continue;
      if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) continue;

      // Try selling at primary sell market first (no detour)
      const primarySellSnap = getLatestMarketSnapshot(primarySellWpSymbol, resetDate);
      if (primarySellSnap?.tradeGoods) {
        const sellGood = primarySellSnap.tradeGoods.find(
          (g: MarketTradeGood) =>
            g.symbol === buyGood.symbol &&
            (g.type === "IMPORT" || g.type === "EXCHANGE")
        );
        if (sellGood) {
          const sellPrice = Number(sellGood.sellPrice);
          if (Number.isFinite(sellPrice) && sellPrice > purchasePrice) {
            const netProfitPerUnit = sellPrice - purchasePrice; // no extra fuel
            candidates.push({
              tradeSymbol: String(buyGood.symbol),
              buyWaypoint: sourceWpSymbol,
              sellWaypoint: primarySellWpSymbol,
              purchasePrice,
              sellPrice,
              tradeVolume,
              extraFuelCostCredits: 0,
              netProfitPerUnit,
              needsDetour: false,
            });
            continue; // already found a same-destination candidate
          }
        }
      }

      // No same-destination sell — look for an on-path detour
      if (!settings.supplementalCargoEnabled) continue;
      if (!buyWp || !sellWp) continue;

      for (const altSellWp of waypoints) {
        if (!altSellWp.traits.some((t) => t.symbol === "MARKETPLACE")) continue;
        if (altSellWp.symbol === primarySellWpSymbol) continue;
        if (altSellWp.symbol === sourceWpSymbol) continue;

        if (!isDetourOnPath(buyWp, altSellWp, sellWp, settings.maxDetourRatio)) continue;

        const altSellSnap = getLatestMarketSnapshot(altSellWp.symbol, resetDate);
        if (!altSellSnap?.tradeGoods) continue;

        const altSellAgeMs = getMarketSnapshotAge(altSellWp.symbol, resetDate);
        if (altSellAgeMs >= MAX_SNAPSHOT_AGE_MS) continue;

        const altSellGood = altSellSnap.tradeGoods.find(
          (g: MarketTradeGood) =>
            g.symbol === buyGood.symbol &&
            (g.type === "IMPORT" || g.type === "EXCHANGE")
        );
        if (!altSellGood) continue;

        const sellPrice = Number(altSellGood.sellPrice);
        if (!Number.isFinite(sellPrice) || sellPrice <= purchasePrice) continue;

        // Extra fuel: detour vs going straight buy→sell
        const directFuelUnits = sourceWp
          ? estimateFuelBetween(sourceWp, sellWp, flightMode)
          : 0;
        const detourFuelUnits = sourceWp
          ? estimateFuelBetween(sourceWp, altSellWp, flightMode) +
            estimateFuelBetween(altSellWp, sellWp, flightMode)
          : 0;
        const extraFuelUnits = Math.max(0, detourFuelUnits - directFuelUnits);
        const extraFuelCostCredits = (extraFuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;

        const grossPerUnit = sellPrice - purchasePrice;
        const extraFuelPerUnit =
          tradeVolume > 0 ? extraFuelCostCredits / tradeVolume : 0;
        const netProfitPerUnit = grossPerUnit - extraFuelPerUnit;

        if (netProfitPerUnit <= 0) continue;

        maxSnapshotAgeMs = Math.max(maxSnapshotAgeMs, altSellAgeMs);

        candidates.push({
          tradeSymbol: String(buyGood.symbol),
          buyWaypoint: sourceWpSymbol,
          sellWaypoint: altSellWp.symbol,
          purchasePrice,
          sellPrice,
          tradeVolume,
          extraFuelCostCredits,
          netProfitPerUnit,
          needsDetour: true,
        });
      }
    }
  }

  // Phase 1: scan primary buy market
  scanForSupplementals(primaryRoute.buyWaypoint, primaryRoute.sellWaypoint);

  // Phase 2: scan any marketplace waypoints already on the route legs
  // (currently just primary buy, extendable for refuel stops)
  // Future: iterate through route planner intermediate stops here

  if (!settings.supplementalCargoEnabled || remainingCargo === 0) {
    // No supplementals — return simple two-leg route
    return {
      primaryRoute,
      legs: buildSimpleLegs(primaryRoute, primaryUnits),
      maxSnapshotAgeMs,
    };
  }

  // Deduplicate candidates: keep best netProfitPerUnit per (tradeSymbol + sellWaypoint)
  const deduped = new Map<string, SupplementalCandidate>();
  for (const c of candidates) {
    const key = `${c.tradeSymbol}|${c.sellWaypoint}`;
    const existing = deduped.get(key);
    if (!existing || c.netProfitPerUnit > existing.netProfitPerUnit) {
      deduped.set(key, c);
    }
  }

  // Phase 3: evaluate best single detour stop
  // Find the detour candidate with highest total incremental profit
  // (netProfitPerUnit × units - extraFuelCostCredits) across all goods needing that detour
  const detourCandidates = [...deduped.values()].filter((c) => c.needsDetour);
  const detourByWaypoint = new Map<string, SupplementalCandidate[]>();
  for (const c of detourCandidates) {
    const list = detourByWaypoint.get(c.sellWaypoint) ?? [];
    list.push(c);
    detourByWaypoint.set(c.sellWaypoint, list);
  }

  let bestDetourWaypoint: string | null = null;
  let bestDetourScore = 0;

  for (const [detourWp, goods] of detourByWaypoint.entries()) {
    // Score: sum of (netProfitPerUnit × min(tradeVolume, remainingCargo)) across all goods at this detour
    let score = 0;
    let tempCargo = remainingCargo;
    for (const g of goods.sort((a, b) => b.netProfitPerUnit - a.netProfitPerUnit)) {
      if (tempCargo <= 0) break;
      const units = Math.min(g.tradeVolume, tempCargo);
      score += g.netProfitPerUnit * units - g.extraFuelCostCredits;
      tempCargo -= units;
    }
    if (score > bestDetourScore) {
      bestDetourScore = score;
      bestDetourWaypoint = detourWp;
    }
  }

  // Phase 4: greedy cargo fill — sort all candidates by netProfitPerUnit desc
  // Prefer same-destination goods; only include detour goods for the chosen detour
  const eligible = [...deduped.values()].filter(
    (c) => !c.needsDetour || c.sellWaypoint === bestDetourWaypoint
  );
  eligible.sort((a, b) => b.netProfitPerUnit - a.netProfitPerUnit);

  const selectedSupplementals: Array<
    SupplementalCandidate & { allocatedUnits: number }
  > = [];

  for (const candidate of eligible) {
    if (remainingCargo <= 0) break;
    const units = Math.min(candidate.tradeVolume, remainingCargo);
    if (units <= 0) continue;
    selectedSupplementals.push({ ...candidate, allocatedUnits: units });
    remainingCargo -= units;
  }

  // Phase 5: build ordered legs
  const legs = buildEnrichedLegs({
    primaryRoute,
    primaryUnits,
    supplementals: selectedSupplementals,
    detourWaypoint: bestDetourWaypoint,
  });

  return { primaryRoute, legs, maxSnapshotAgeMs };
}

// ─── Leg builders ─────────────────────────────────────────────────────────────

function buildSimpleLegs(
  route: TradeRoute,
  primaryUnits: number
): TradeLeg[] {
  const buyAction: TradeGoodAction = {
    tradeSymbol: route.tradeSymbol,
    units: primaryUnits,
    action: "BUY",
    expectedPrice: route.purchasePrice,
    isPrimary: true,
  };

  const sellAction: TradeGoodAction = {
    tradeSymbol: route.tradeSymbol,
    units: primaryUnits,
    action: "SELL",
    expectedPrice: route.sellPrice,
    isPrimary: true,
  };

  return [
    { waypointSymbol: route.buyWaypoint, actions: [buyAction] },
    { waypointSymbol: route.sellWaypoint, actions: [sellAction] },
  ];
}

function buildEnrichedLegs(params: {
  primaryRoute: TradeRoute;
  primaryUnits: number;
  supplementals: Array<SupplementalCandidate & { allocatedUnits: number }>;
  detourWaypoint: string | null;
}): TradeLeg[] {
  const { primaryRoute, primaryUnits, supplementals, detourWaypoint } = params;

  // Leg 0: buy market — buy primary + all supplementals available here
  const buyLegActions: TradeGoodAction[] = [
    {
      tradeSymbol: primaryRoute.tradeSymbol,
      units: primaryUnits,
      action: "BUY",
      expectedPrice: primaryRoute.purchasePrice,
      isPrimary: true,
    },
  ];

  for (const s of supplementals) {
    if (s.buyWaypoint !== primaryRoute.buyWaypoint) continue;
    buyLegActions.push({
      tradeSymbol: s.tradeSymbol,
      units: s.allocatedUnits,
      action: "BUY",
      expectedPrice: s.purchasePrice,
      isPrimary: false,
    });
  }

  const legs: TradeLeg[] = [
    { waypointSymbol: primaryRoute.buyWaypoint, actions: buyLegActions },
  ];

  // Optional detour sell leg
  if (detourWaypoint) {
    const detourActions: TradeGoodAction[] = supplementals
      .filter((s) => s.sellWaypoint === detourWaypoint)
      .map((s) => ({
        tradeSymbol: s.tradeSymbol,
        units: s.allocatedUnits,
        action: "SELL" as const,
        expectedPrice: s.sellPrice,
        isPrimary: false,
      }));

    if (detourActions.length > 0) {
      legs.push({ waypointSymbol: detourWaypoint, actions: detourActions });
    }
  }

  // Final sell leg: primary + any supplementals going to the primary sell market
  const sellLegActions: TradeGoodAction[] = [
    {
      tradeSymbol: primaryRoute.tradeSymbol,
      units: primaryUnits,
      action: "SELL",
      expectedPrice: primaryRoute.sellPrice,
      isPrimary: true,
    },
  ];

  for (const s of supplementals) {
    if (s.sellWaypoint !== primaryRoute.sellWaypoint) continue;
    sellLegActions.push({
      tradeSymbol: s.tradeSymbol,
      units: s.allocatedUnits,
      action: "SELL",
      expectedPrice: s.sellPrice,
      isPrimary: false,
    });
  }

  legs.push({ waypointSymbol: primaryRoute.sellWaypoint, actions: sellLegActions });

  return legs;
}
