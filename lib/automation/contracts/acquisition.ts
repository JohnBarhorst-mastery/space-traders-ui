import "server-only";

import type { components } from "@/lib/api/types";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  buildSystemGraph,
  planRoute,
  type RouteLeg as UnifiedRouteLeg,
} from "@/lib/automation/routing";
import type { RoutingSettings } from "@/lib/settings/sections/routing";

type FlightMode = components["schemas"]["ShipNavFlightMode"];

/**
 * A plan for acquiring a contract-required good from a specific in-system
 * market and delivering it to the contract's destination.
 *
 * "In-reach" means the unified planner found a CRUISE-viable route from
 * source → destination (direct or via one or more refuel stops) using a
 * hypothetical fuel-full hauler. Actual dispatch time re-checks feasibility
 * for the specific ship assigned.
 */
export interface AcquisitionPlan {
  tradeSymbol: string;
  /** Waypoint we buy at (EXPORT or EXCHANGE for `tradeSymbol`). */
  sourceWaypoint: string;
  /** Contract-required delivery waypoint. */
  destinationWaypoint: string;
  /** Per-unit purchase price at the source market. */
  unitPurchasePrice: number;
  /** Per-call quantity cap at the source market. */
  tradeVolume: number;
  /** Total fuel consumed on the source → destination run (approach + onward). */
  fuelCost: number;
  /** Refuel stop waypoint, if the route requires one; null for direct. */
  refuelStopWaypoint: string | null;
}

/**
 * Hypothetical hauler fuel state used to test reachability for a contract
 * acquisition plan. This is intentionally generous — Phase 3 valuation only
 * needs to answer "is there any ship in our fleet that could theoretically
 * do this run?" A too-conservative check would reject acquisition paths that
 * a real hauler could actually complete.
 *
 * If actual dispatch later fails feasibility for the specific assigned ship,
 * the trade-route ranker (Phase 4) will re-plan or fall back.
 */
const HYPOTHETICAL_HAULER_FUEL_CAPACITY = 1200;
const HYPOTHETICAL_HAULER_ENGINE_SPEED = 30;
const HYPOTHETICAL_HAULER_ALLOWED_MODES: readonly FlightMode[] = [
  "CRUISE",
  "DRIFT",
];

/**
 * Locate the cheapest in-system marketplace that has a post-reset market
 * snapshot with an EXPORT or EXCHANGE trade good record for `tradeSymbol`,
 * whose route to `destinationSymbol` is fuel-feasible for a hypothetical
 * fuel-full hauler (as evaluated by the unified route planner).
 *
 * Routes that would require DRIFT to reach the destination are excluded —
 * matches the trade-route rank policy: DRIFT is only acceptable as an
 * execution-time fallback, never as a plan we deliberately choose.
 *
 * Ties on `unitPurchasePrice` are broken by lower `fuelCost`, then by
 * lexicographic source-waypoint symbol for deterministic output.
 *
 * Returns null if no viable acquisition path exists. This signals REJECT to
 * the caller (or ACCEPT_UPFRONT_ONLY, if that strategy is enabled).
 *
 * NOTE: Cross-system acquisition via jump gate is not yet supported — see
 * `.opencode/plans/contract-automation.md` Phase 3 deferrals.
 */
export function findCheapestAcquisitionInReach(
  tradeSymbol: string,
  destinationSymbol: string,
  systemSymbol: string,
  resetDate: Date,
  routingSettings: RoutingSettings,
): AcquisitionPlan | null {
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return null;

  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  if (!waypointBySymbol.has(destinationSymbol)) return null;

  const systemGraph = buildSystemGraph({ systemSymbol, waypoints, resetDate });

  let best: AcquisitionPlan | null = null;

  for (const waypoint of waypoints) {
    const hasMarketplace = waypoint.traits.some((t) => t.symbol === "MARKETPLACE");
    if (!hasMarketplace) continue;

    const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
    if (!snapshot?.tradeGoods) continue;

    const tradeGood = snapshot.tradeGoods.find(
      (g) =>
        g.symbol === tradeSymbol &&
        (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
    if (!tradeGood) continue;

    const unitPurchasePrice = Number(tradeGood.purchasePrice);
    const tradeVolume = Number(tradeGood.tradeVolume);
    if (!Number.isFinite(unitPurchasePrice) || unitPurchasePrice <= 0) continue;
    if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) continue;

    // Ask the unified planner for the source → destination path assuming a
    // hypothetical fuel-full hauler. Fuel cost + refuel stops come directly
    // from the planner's Route legs.
    const route = planRoute({
      ship: {
        originSymbol: waypoint.symbol,
        fuelCurrent: HYPOTHETICAL_HAULER_FUEL_CAPACITY,
        fuelCapacity: HYPOTHETICAL_HAULER_FUEL_CAPACITY,
        engineSpeed: HYPOTHETICAL_HAULER_ENGINE_SPEED,
        allowedModes: HYPOTHETICAL_HAULER_ALLOWED_MODES,
      },
      destinationSymbol,
      graph: systemGraph,
      driftPenaltyMultiplier: routingSettings.driftPenaltyMultiplier,
      plausibleFuelCostMultiplier:
        routingSettings.plausibleFuelCostMultiplier,
    });
    if (route.kind !== "ROUTE") continue;
    // Skip DRIFT-heavy routes — same rationale as trade rank.
    if (route.usedDriftLegs > 0) continue;

    const fuelCost = route.totalFuel;
    const refuelStopLeg = route.legs.find(
      (l: UnifiedRouteLeg) => l.legType === "REFUEL_STOP"
    );
    const refuelStopWaypoint = refuelStopLeg?.toSymbol ?? null;

    const plan: AcquisitionPlan = {
      tradeSymbol,
      sourceWaypoint: waypoint.symbol,
      destinationWaypoint: destinationSymbol,
      unitPurchasePrice,
      tradeVolume,
      fuelCost,
      refuelStopWaypoint,
    };

    if (!best || isBetter(plan, best)) {
      best = plan;
    }
  }

  return best;
}

function isBetter(a: AcquisitionPlan, b: AcquisitionPlan): boolean {
  if (a.unitPurchasePrice !== b.unitPurchasePrice) {
    return a.unitPurchasePrice < b.unitPurchasePrice;
  }
  if (a.fuelCost !== b.fuelCost) {
    return a.fuelCost < b.fuelCost;
  }
  return a.sourceWaypoint.localeCompare(b.sourceWaypoint) < 0;
}
