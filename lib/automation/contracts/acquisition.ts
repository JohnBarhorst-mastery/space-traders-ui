import "server-only";

import type { components } from "@/lib/api/types";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  getFuelSourcesInSystem,
} from "@/lib/automation/market-intelligence";
import { planSameSystemRoute } from "@/lib/automation/navigation/route-planner";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";

type Waypoint = components["schemas"]["Waypoint"];
type FlightMode = components["schemas"]["ShipNavFlightMode"];

/**
 * A plan for acquiring a contract-required good from a specific in-system
 * market and delivering it to the contract's destination.
 *
 * "In-reach" means we found a fuel-feasible route from source → destination
 * (direct or one-refuel-stop) using a hypothetical fuel-full hauler. Actual
 * dispatch time re-checks feasibility for the specific ship assigned.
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
const HYPOTHETICAL_HAULER_FLIGHT_MODE: FlightMode = "CRUISE";

/**
 * Given two waypoints, compute the fuel needed for the cheapest reachable
 * flight mode (matching route-planner logic for single-leg direct flight).
 */
function estimateLegFuel(
  from: Waypoint | undefined,
  to: Waypoint | undefined,
  mode: FlightMode,
  availableFuel: number
): number | null {
  if (!from || !to) return null;
  if (from.symbol === to.symbol) return 0;
  const distance = calcDistance(from.x, from.y, to.x, to.y);
  const preferredFuel = calcFuelCost(distance, mode);
  if (preferredFuel <= availableFuel) return preferredFuel;
  if (mode !== "DRIFT") {
    const driftFuel = calcFuelCost(distance, "DRIFT");
    if (driftFuel <= availableFuel) return driftFuel;
  }
  return null;
}

/**
 * Sum fuel costs across legs of a route by looking up flight-mode-specific
 * distance costs. Returns Infinity if any leg is unresolvable.
 */
function computeRouteFuelCost(
  routeLegs: { waypointSymbol: string; flightMode: FlightMode; legType: string }[],
  sourceSymbol: string,
  waypointBySymbol: Map<string, Waypoint>
): number {
  let total = 0;
  let previousSymbol = sourceSymbol;
  for (const leg of routeLegs) {
    const from = waypointBySymbol.get(previousSymbol);
    const to = waypointBySymbol.get(leg.waypointSymbol);
    // Hypothetical hauler is fuel-full at each leg start (refuel stops
    // conceptually top us off). This mirrors route-planner's assumption when
    // it computes onward legs.
    const legFuel = estimateLegFuel(
      from,
      to,
      leg.flightMode,
      HYPOTHETICAL_HAULER_FUEL_CAPACITY
    );
    if (legFuel === null) return Number.POSITIVE_INFINITY;
    // REFUEL_STOP legs still consume fuel for the approach — the "stop"
    // happens on arrival, so we count the leg fuel and then treat the next
    // leg as starting from a full tank.
    total += legFuel;
    previousSymbol = leg.waypointSymbol;
  }
  return total;
}

/**
 * Locate the cheapest in-system marketplace that has a post-reset market
 * snapshot with an EXPORT or EXCHANGE trade good record for `tradeSymbol`,
 * whose route to `destinationSymbol` is fuel-feasible for a hypothetical
 * fuel-full hauler (direct or one refuel stop).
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
  resetDate: Date
): AcquisitionPlan | null {
  const waypoints = getCachedSystemWaypoints(systemSymbol, resetDate);
  if (!waypoints) return null;

  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  if (!waypointBySymbol.has(destinationSymbol)) return null;

  const fuelSourceSymbols = getFuelSourcesInSystem(waypoints, resetDate).map(
    (wp) => wp.symbol
  );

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

    // Check source → destination reachability with a hypothetical fuel-full
    // hauler. The trade-route ranker (Phase 4) will re-validate this for the
    // real assigned ship.
    const routeResult = planSameSystemRoute({
      shipWaypointSymbol: waypoint.symbol,
      shipFlightMode: HYPOTHETICAL_HAULER_FLIGHT_MODE,
      shipFuelCurrent: HYPOTHETICAL_HAULER_FUEL_CAPACITY,
      shipFuelCapacity: HYPOTHETICAL_HAULER_FUEL_CAPACITY,
      destinationWaypoint: destinationSymbol,
      waypoints,
      fuelSourceWaypointSymbols: fuelSourceSymbols,
    });
    if (routeResult.kind !== "ROUTE") continue;

    const fuelCost = computeRouteFuelCost(
      routeResult.routeState.legs,
      waypoint.symbol,
      waypointBySymbol
    );
    if (!Number.isFinite(fuelCost)) continue;

    const refuelStopLeg = routeResult.routeState.legs.find(
      (l) => l.legType === "REFUEL_STOP"
    );

    const plan: AcquisitionPlan = {
      tradeSymbol,
      sourceWaypoint: waypoint.symbol,
      destinationWaypoint: destinationSymbol,
      unitPurchasePrice,
      tradeVolume,
      fuelCost,
      refuelStopWaypoint: refuelStopLeg?.waypointSymbol ?? null,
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
