import "server-only";

import type { components } from "@/lib/api/types";
import type { TradeLeg, TradeGoodAction } from "@/lib/automation/types";
import type { TradingSettings } from "@/lib/settings/sections/trading";
import type { RoutingSettings } from "@/lib/settings/sections/routing";
import { createAutomationLogger } from "@/lib/automation/logger";
import { estimateFuelBetween, getBestFuelPrice } from "@/lib/automation/market-intelligence";
import { getLatestMarketSnapshot, getMarketSnapshotAge } from "@/lib/db/market";
import { calcDistance, calcFuelCost, SHIP_FUEL_UNITS_PER_MARKET_UNIT } from "@/lib/nav-estimates";
import {
  evaluateRoundTrip,
  type SystemGraph,
} from "@/lib/automation/routing";

const logger = createAutomationLogger("tradeRoutePolicy");

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];
type MarketTradeGood = components["schemas"]["MarketTradeGood"];

// ─── Constants ────────────────────────────────────────────────────────────────

/**
 * Snapshot age at which a route is excluded entirely (2 hours in ms).
 * Stale data is too unreliable to commit cargo capital to.
 */
const MAX_SNAPSHOT_AGE_MS = 2 * 60 * 60 * 1000;

/**
 * Snapshot age at which confidence starts fading (same as MAX_SNAPSHOT_AGE_MS).
 *
 * Routes with fresher data are weighted more heavily, fading linearly from 1.0
 * at age 0 down to 0.0 at MAX_SNAPSHOT_AGE_MS (2 hours). This matches the
 * hard exclusion gate, so data aged 30–90 minutes participates in route
 * ranking at reduced weight rather than being silently excluded.
 *
 * Previously this was 30 minutes, which caused the zeroConfidence filter to
 * silently exclude all data older than 30 min even though the hard gate was
 * 2 hours. With both values aligned, confidence decays smoothly over the full
 * usable data window.
 */
const CONFIDENCE_FADE_MS = MAX_SNAPSHOT_AGE_MS; // 2 hours

/** Price tolerance before a BUY is abandoned at the gate (10%). */
export const BUY_PRICE_TOLERANCE = 1.1;

// ─── Price impact model ───────────────────────────────────────────────────────

type SupplyLevel = components["schemas"]["SupplyLevel"];

/**
 * Empirically derived from market_snapshots + credit_events:
 * average purchase-price increase per full tradeVolume purchase,
 * measured from immediate post-trade snapshots (within 2 min).
 *
 * Supply level → approximate % price rise per batch:
 *   ABUNDANT ~3%  (51 samples)
 *   HIGH     ~5%  (56 samples)
 *   MODERATE ~8%  (138 samples)
 *   LIMITED  ~11% (46 samples)
 *   SCARCE   ~13% (4 samples)
 *
 * Impact also scales roughly linearly with fraction of tradeVolume purchased.
 */
const SUPPLY_PRICE_IMPACT: Record<SupplyLevel, number> = {
  ABUNDANT: 0.03,
  HIGH:     0.05,
  MODERATE: 0.08,
  LIMITED:  0.11,
  SCARCE:   0.13,
};

/**
 * Estimate the purchase price for the Nth additional full-tradeVolume batch
 * after `batchesCompleted` batches have already been purchased.
 *
 * @param basePrice        The current (pre-purchase) snapshot price.
 * @param supply           The current supply level from the market snapshot.
 * @param batchesCompleted Number of full tradeVolume batches already bought
 *                         (0 = first batch at original price).
 */
export function estimatePostBatchPurchasePrice(
  basePrice: number,
  supply: SupplyLevel,
  batchesCompleted: number
): number {
  const factor = SUPPLY_PRICE_IMPACT[supply] ?? SUPPLY_PRICE_IMPACT.MODERATE;
  return Math.round(basePrice * (1 + factor) ** batchesCompleted);
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface TradeRoute {
  buyWaypoint: string;
  sellWaypoint: string;
  tradeSymbol: string;
  /** Units the market can transact at the quoted price per interaction. */
  tradeVolume: number;
  purchasePrice: number;
  sellPrice: number;
  /**
   * The flight mode this route is optimised for (CRUISE or BURN).
   * Passed through to the TRADE task so navigation uses the correct mode.
   */
  flightMode: "CRUISE" | "BURN";
  /** Estimated one-way fuel units: buy market → sell market. */
  outboundFuelUnits: number;
  /** Estimated one-way fuel units: sell market → buy market (return leg). */
  returnFuelUnits: number;
  /** Total fuel cost in credits for the round trip. */
  roundTripFuelCostCredits: number;
  /** Total fuel cost in credits for the round trip using DRIFT flight mode (last-resort fallback). */
  roundTripDriftFuelCostCredits: number;
  /** Gross profit before fuel: (sellPrice - purchasePrice) × tradeVolume. */
  grossProfit: number;
  /** Net profit after round-trip fuel cost. */
  netProfit: number;
  /** Net profit as a fraction of capital invested (0–1). */
  marginFraction: number;
  /** Estimated round-trip travel time in seconds (CRUISE or BURN, ship engine speed). */
  estimatedRoundTripSeconds: number;
  /** Expected net credits per second; normalises profit across short and long routes. */
  creditsPerSecond: number;
  /** Age (ms) of the older of the two snapshots used for pricing. */
  snapshotAgeMs: number;
  /** 0–1 confidence multiplier derived from snapshot age. */
  confidence: number;
  /** Final score used for ranking: creditsPerSecond × confidence. */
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
 * Score and rank all viable trade routes in the ship's current system.
 *
 * A route is the pairing of a market that EXPORTs a good (buy cheap) with a
 * market that IMPORTs the same good (sell dear). Exchange goods are considered
 * for both buy and sell sides.
 *
 * Routes are filtered by:
 *  - Minimum profit margin from settings
 *  - Snapshot age ≤ MAX_SNAPSHOT_AGE_MS (2 hours)
 *  - Fuel reachability via the unified `evaluateRoundTrip` planner: approach
 *    + buy→sell + sell→buy must all plan without BLOCKED or DRIFT legs (any
 *    DRIFT leg → skip; DRIFT is only acceptable as an execution-time fallback)
 *  - Not already in the active set (exclusivity: one ship per route triplet)
 *
 * Routes are scored by credits-per-second × confidence, using the planner's
 * true round-trip time (which accounts for CRUISE with refuel stops).
 */
export function rankTradeRoutes(params: {
  ship: Ship;
  waypoints: Waypoint[];
  resetDate: Date;
  settings: TradingSettings;
  /** Set of active route keys to exclude (format: "buyWp|sellWp|symbol"). */
  activeRouteKeys: Set<string>;
  /**
   * Routing settings for the unified planner. Feeds `driftPenaltyMultiplier`
   * and `plausibleFuelCostMultiplier` into `evaluateRoundTrip`.
   */
  routingSettings: RoutingSettings;
  /**
   * Prebuilt system graph. Callers building the graph once per orchestrator
   * tick can pass it here to avoid per-ship rebuild cost.
   */
  systemGraph: SystemGraph;
}): TradeRoute[] {
  const {
    ship,
    waypoints,
    resetDate,
    settings,
    activeRouteKeys,
    routingSettings,
    systemGraph,
  } = params;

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

        // Geometric fuel estimates retained for BURN scoring below (the
        // unified planner is authoritative for CRUISE feasibility & totals).
        const fuelBuyToSell = estimateFuelBetween(buyWp, sellWp, ship.nav.flightMode);
        const returnFuelUnits = estimateFuelBetween(sellWp, buyWp, ship.nav.flightMode);
        const outboundFuelUnits = fuelToReachBuy + fuelBuyToSell;

        // ── Unified planner feasibility gate ────────────────────────────────
        // Ask the planner to plan approach + outbound + return. Any BLOCKED
        // leg → skip. Any DRIFT leg → skip: DRIFT is only acceptable as an
        // execution-time fallback, never as a route we deliberately choose.
        const assessment = evaluateRoundTrip({
          ship: {
            originSymbol: ship.nav.waypointSymbol,
            fuelCurrent: ship.fuel.current,
            fuelCapacity: ship.fuel.capacity,
            engineSpeed: ship.engine.speed,
            allowedModes: ["CRUISE", "DRIFT"],
          },
          buyWaypoint: buyWp.symbol,
          sellWaypoint: sellWp.symbol,
          graph: systemGraph,
            driftPenaltyMultiplier: routingSettings.driftPenaltyMultiplier,
          plausibleFuelCostMultiplier:
            routingSettings.plausibleFuelCostMultiplier,
        });

        if (!assessment.viable || assessment.usedDriftLegs > 0) {
          excluded.fuelInsufficient++;
          continue;
        }

        const unifiedRoundTripSeconds = assessment.totalSeconds;
        const unifiedRoundTripFuelUnits = assessment.totalFuelUnits;

        // Round-trip fuel cost from the unified planner's true consumption
        // (accounts for CRUISE fuel with intermediate refuel resets).
        const roundTripFuelUnits = unifiedRoundTripFuelUnits;
        const roundTripFuelCostCredits =
          (roundTripFuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * fuelUnitPrice;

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

        // Round-trip travel time from the unified planner (CRUISE with refuel
        // stops) — normalises profit across long and short routes.
        const cruiseTripSeconds = Math.max(1, unifiedRoundTripSeconds);
        const creditsPerSecond = netProfit / cruiseTripSeconds;

        const cruiseCandidate: TradeRoute = {
          buyWaypoint: buyWp.symbol,
          sellWaypoint: sellWp.symbol,
          tradeSymbol: String(buyGood.symbol),
          tradeVolume,
          purchasePrice,
          sellPrice,
          flightMode: "CRUISE",
          outboundFuelUnits,
          returnFuelUnits,
          roundTripFuelCostCredits,
          roundTripDriftFuelCostCredits,
          grossProfit,
          netProfit,
          marginFraction,
          estimatedRoundTripSeconds: cruiseTripSeconds,
          creditsPerSecond,
          snapshotAgeMs,
          confidence,
          score: creditsPerSecond * confidence,
        };

        // ── BURN mode evaluation (settings-gated) ────────────────────────────
        // BURN uses 2× fuel but 2× speed. Consider it when enabled and when the
        // extra fuel spend stays within the configured fraction of gross profit.
        // Feasibility is verified by re-running `evaluateRoundTrip` with BURN
        // in the allowed-modes list — the planner accepts BURN legs when they
        // fit fuel-wise (accounting for refuel stops).
        let bestCandidate = cruiseCandidate;

        if (settings.burnModeEnabled && grossProfit > 0) {
          const burnAssessment = evaluateRoundTrip({
            ship: {
              originSymbol: ship.nav.waypointSymbol,
              fuelCurrent: ship.fuel.current,
              fuelCapacity: ship.fuel.capacity,
              engineSpeed: ship.engine.speed,
              allowedModes: ["BURN", "CRUISE", "DRIFT"],
            },
            buyWaypoint: buyWp.symbol,
            sellWaypoint: sellWp.symbol,
            graph: systemGraph,
          driftPenaltyMultiplier: routingSettings.driftPenaltyMultiplier,
            plausibleFuelCostMultiplier:
              routingSettings.plausibleFuelCostMultiplier,
          });

          const burnUsesBurn = burnAssessment.dominantMode === "BURN";
          const burnRoundTripFuelCostCredits =
            (burnAssessment.totalFuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) *
            fuelUnitPrice;
          const burnFuelFraction =
            grossProfit > 0 ? burnRoundTripFuelCostCredits / grossProfit : 1;

          if (
            burnUsesBurn &&
            burnAssessment.viable &&
            burnAssessment.usedDriftLegs === 0 &&
            burnFuelFraction <= settings.burnModeMaxFuelCostFraction
          ) {
            const burnNetProfit = grossProfit - burnRoundTripFuelCostCredits;
            const burnMarginFraction = capital > 0 ? burnNetProfit / capital : 0;
            const burnTripSeconds = Math.max(1, burnAssessment.totalSeconds);
            const burnCreditsPerSecond = burnNetProfit / burnTripSeconds;

            if (burnCreditsPerSecond > creditsPerSecond) {
              const burnFuelBuyToSell = estimateFuelBetween(buyWp, sellWp, "BURN");
              const burnReturnFuelUnits = estimateFuelBetween(sellWp, buyWp, "BURN");
              const burnOutboundFuelUnits =
                estimateFuelFromShip(ship, buyWp, "BURN") + burnFuelBuyToSell;

              bestCandidate = {
                ...cruiseCandidate,
                flightMode: "BURN",
                outboundFuelUnits: burnOutboundFuelUnits,
                returnFuelUnits: burnReturnFuelUnits,
                roundTripFuelCostCredits: burnRoundTripFuelCostCredits,
                netProfit: burnNetProfit,
                marginFraction: burnMarginFraction,
                estimatedRoundTripSeconds: burnTripSeconds,
                creditsPerSecond: burnCreditsPerSecond,
                score: burnCreditsPerSecond * confidence,
              };
            }
          }
        }

        routes.push(bestCandidate);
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
  /**
   * True for additional batches of the primary good added after the initial
   * pre-allocation. These compete in the greedy fill alongside supplementals
   * but are merged back into primaryUnits in buildEnrichedLegs rather than
   * generating separate supplemental leg actions.
   */
  isAdditionalPrimary?: boolean;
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

  // Phase 4a: inject additional primary-good batches.
  //
  // After the first pre-allocated primary batch (primaryUnits = tradeVolume),
  // the primary good can fill remaining cargo in subsequent batches if it is
  // still more profitable than available supplementals.  Each successive batch
  // uses a price-impact-adjusted purchase price so we don't over-commit to
  // primary when the market would move against us.
  if (remainingCargo >= primaryRoute.tradeVolume) {
    const buySnap = getLatestMarketSnapshot(primaryRoute.buyWaypoint, resetDate);
    const primaryGoodSnap = buySnap?.tradeGoods?.find(
      (g) => g.symbol === primaryRoute.tradeSymbol
    );
    const primarySupply: SupplyLevel =
      (primaryGoodSnap?.supply as SupplyLevel | undefined) ?? "MODERATE";

    const maxAdditionalBatches = Math.floor(remainingCargo / primaryRoute.tradeVolume);
    for (let i = 1; i <= maxAdditionalBatches; i++) {
      const adjustedPrice = estimatePostBatchPurchasePrice(
        primaryRoute.purchasePrice,
        primarySupply,
        i
      );
      const netProfit = primaryRoute.sellPrice - adjustedPrice;
      if (netProfit <= 0) break; // no longer profitable at this price level
      eligible.push({
        tradeSymbol:         primaryRoute.tradeSymbol,
        buyWaypoint:         primaryRoute.buyWaypoint,
        sellWaypoint:        primaryRoute.sellWaypoint,
        purchasePrice:       adjustedPrice,
        sellPrice:           primaryRoute.sellPrice,
        tradeVolume:         primaryRoute.tradeVolume,
        extraFuelCostCredits: 0,
        netProfitPerUnit:    netProfit,
        needsDetour:         false,
        isAdditionalPrimary: true,
      });
    }
  }

  eligible.sort((a, b) => b.netProfitPerUnit - a.netProfitPerUnit);

  const selectedSupplementals: Array<
    SupplementalCandidate & { allocatedUnits: number }
  > = [];
  let additionalPrimaryUnits = 0;

  for (const candidate of eligible) {
    if (remainingCargo <= 0) break;
    const units = Math.min(candidate.tradeVolume, remainingCargo);
    if (units <= 0) continue;
    if (candidate.isAdditionalPrimary) {
      // Merge back into primary allocation — no separate supplemental leg needed.
      additionalPrimaryUnits += units;
    } else {
      selectedSupplementals.push({ ...candidate, allocatedUnits: units });
    }
    remainingCargo -= units;
  }

  // Phase 5: build ordered legs
  const legs = buildEnrichedLegs({
    primaryRoute,
    primaryUnits: primaryUnits + additionalPrimaryUnits,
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
