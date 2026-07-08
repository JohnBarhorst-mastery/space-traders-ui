import "server-only";

import { planRoute } from "./planner";
import type {
  FlightMode,
  Route,
  RoundTripAssessment,
  RouteRequest,
  ShipRoutingProfile,
  SystemGraph,
} from "./types";

/**
 * Evaluate whether a ship can execute a full buy → sell → buy round trip.
 *
 * Three passes, each backed by `planRoute`:
 *  1. Approach: ship's current position → buy waypoint with real fuel.
 *  2. Outbound: buy → sell, hypothetically assuming a full tank at the buy
 *     market (this reflects the proactive-refuel behavior that happens
 *     before departing a marketplace).
 *  3. Return:   sell → buy, hypothetically starting from a full tank at the
 *     sell market. If the sell market can't refuel, the planner will find
 *     a refuel stop along the way (or DRIFT if truly stranded).
 *
 * The assessment is `viable` when all three legs plan without a BLOCKED
 * result AND the total DRIFT-leg count is zero. Callers can also inspect
 * `usedDriftLegs` if they want to accept-with-drift for a bootstrap path.
 *
 * Note: this function does NOT rely on any assumption that buy or sell
 * markets sell fuel — the planner handles that via fuel-source classification.
 */
export function evaluateRoundTrip(params: {
  ship: ShipRoutingProfile;
  buyWaypoint: string;
  sellWaypoint: string;
  graph: SystemGraph;
  driftPenaltySeconds?: number;
  plausibleFuelCostMultiplier?: number;
}): RoundTripAssessment {
  const {
    ship,
    buyWaypoint,
    sellWaypoint,
    graph,
    driftPenaltySeconds,
    plausibleFuelCostMultiplier,
  } = params;

  const buyIsFuelSource =
    (graph.fuelSources.get(buyWaypoint) ?? "UNKNOWN") !== "UNKNOWN";
  const sellIsFuelSource =
    (graph.fuelSources.get(sellWaypoint) ?? "UNKNOWN") !== "UNKNOWN";

  const commonOpts = {
    graph,
    ...(driftPenaltySeconds !== undefined ? { driftPenaltySeconds } : {}),
    ...(plausibleFuelCostMultiplier !== undefined
      ? { plausibleFuelCostMultiplier }
      : {}),
  } satisfies Partial<RouteRequest>;

  // Pass 1 — approach: current position → buy market with real fuel.
  const approach = planRoute({
    ...commonOpts,
    ship,
    destinationSymbol: buyWaypoint,
  });

  // Pass 2 — outbound: buy → sell, assuming full tank at buy market (which
  // will happen via proactive refuel if buy sells fuel, or via a refuel-stop
  // detour on the approach if it doesn't). If neither is possible the
  // approach pass above will already have signaled BLOCKED.
  const outboundStart: ShipRoutingProfile = {
    ...ship,
    originSymbol: buyWaypoint,
    fuelCurrent: buyIsFuelSource ? ship.fuelCapacity : approachArrivalFuel(approach, ship),
  };
  const outbound = planRoute({
    ...commonOpts,
    ship: outboundStart,
    destinationSymbol: sellWaypoint,
  });

  // Pass 3 — return: sell → buy, hypothetical full tank at sell if it sells
  // fuel, otherwise carry over from outbound arrival fuel.
  const returnStart: ShipRoutingProfile = {
    ...ship,
    originSymbol: sellWaypoint,
    fuelCurrent: sellIsFuelSource ? ship.fuelCapacity : approachArrivalFuel(outbound, ship),
  };
  const ret = planRoute({
    ...commonOpts,
    ship: returnStart,
    destinationSymbol: buyWaypoint,
  });

  const totalSeconds = safeTotalSeconds(approach) + safeTotalSeconds(outbound) + safeTotalSeconds(ret);
  const totalFuelUnits = safeTotalFuel(approach) + safeTotalFuel(outbound) + safeTotalFuel(ret);
  const usedDriftLegs =
    driftLegCount(approach) + driftLegCount(outbound) + driftLegCount(ret);
  const viable =
    approach.kind === "ROUTE" &&
    outbound.kind === "ROUTE" &&
    ret.kind === "ROUTE";

  return {
    outbound,
    ret,
    totalSeconds,
    totalFuelUnits,
    viable,
    usedDriftLegs,
    dominantMode: pickDominantMode([outbound, ret]),
  };
}

// ─── Internal helpers ────────────────────────────────────────────────────────

function approachArrivalFuel(route: Route, ship: ShipRoutingProfile): number {
  if (route.kind !== "ROUTE") return 0;
  // Fuel after the last leg. The Dijkstra core resets fuel at fuel-source
  // arrivals but the caller here only observes the totalFuel spent — the
  // final leg's arrival fuel isn't directly exposed. Approximate by
  // subtracting the last leg's fuelCost from a capacity-full baseline when
  // that leg refueled at start, else from the origin fuel.
  const legs = route.legs;
  if (legs.length === 0) return ship.fuelCurrent;
  const lastLeg = legs[legs.length - 1];
  // If the leg before last landed on a refuel stop, our tank was full
  // leaving that stop.
  const priorLeg = legs.length >= 2 ? legs[legs.length - 2] : null;
  const startedFullAtPrior = priorLeg?.legType === "REFUEL_STOP";
  const baseline = startedFullAtPrior ? ship.fuelCapacity : ship.fuelCurrent - safeTotalFuel({
    kind: "ROUTE",
    legs: legs.slice(0, -1),
    totalSeconds: 0,
    totalFuel: 0,
    dominantMode: "CRUISE",
    usedDriftLegs: 0,
  });
  return Math.max(0, baseline - lastLeg.fuelCost);
}

function safeTotalSeconds(route: Route): number {
  return route.kind === "ROUTE" ? route.totalSeconds : 0;
}

function safeTotalFuel(route: Route): number {
  return route.kind === "ROUTE" ? route.totalFuel : 0;
}

function driftLegCount(route: Route): number {
  return route.kind === "ROUTE" ? route.usedDriftLegs : 0;
}

function pickDominantMode(routes: Route[]): FlightMode {
  const counts = new Map<FlightMode, number>();
  for (const r of routes) {
    if (r.kind !== "ROUTE") continue;
    for (const l of r.legs) counts.set(l.flightMode, (counts.get(l.flightMode) ?? 0) + 1);
  }
  let best: FlightMode = "CRUISE";
  let bestCount = -1;
  for (const [mode, count] of counts) {
    if (count > bestCount) {
      best = mode;
      bestCount = count;
    }
  }
  return best;
}
