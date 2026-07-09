import type { Edge } from "./edges";
import { edgeCost, generateEdges, REFUEL_OVERHEAD_SECONDS } from "./edges";
import type {
  FlightMode,
  FuelSourceTier,
  RouteLeg,
  ShipRoutingProfile,
  SystemGraph,
  Waypoint,
} from "./types";

// ─── Search state ────────────────────────────────────────────────────────────

/**
 * A single vertex in the fuel-aware search graph. Two states at the same
 * waypoint with different fuel levels are distinct nodes — one may reach
 * the destination and the other may not.
 */
export interface State {
  waypointSymbol: string;
  /** Fuel level on arrival at `waypointSymbol` before any refuel here. */
  fuel: number;
}

/**
 * A node visited by Dijkstra / A*. Carries enough back-pointer information
 * to reconstruct the full leg list once the destination is popped.
 */
export interface Node {
  state: State;
  /**
   * Accumulated planner-weight (seconds) so far. In Dijkstra this equals
   * `g`. In A* it's still `g` — the priority-queue key is `g + h`, but
   * `cost` stored on the node remains `g` so pop-time staleness checks
   * against `bestCost` map work identically.
   */
  cost: number;
  /** True fuel spent so far (sum of edge fuelCost). Used for totalFuel. */
  fuelSpent: number;
  /** True travel time (unpenalized) so far. */
  travelSeconds: number;
  /**
   * Whether the previous stop was consumed as a refuel opportunity. Recorded
   * so path reconstruction can classify each visited waypoint as
   * REFUEL_STOP (yes) or NAVIGATE-through (no).
   */
  refueledOnArrival: boolean;
  prev: Node | null;
  incomingEdge: Edge | null;
}

export function stateKey(s: State): string {
  return `${s.waypointSymbol}:${s.fuel}`;
}

// ─── Path reconstruction ─────────────────────────────────────────────────────

export function reconstructLegs(
  final: Node,
  fuelSources: ReadonlyMap<string, FuelSourceTier>,
  destinationSymbol: string
): RouteLeg[] {
  const legs: RouteLeg[] = [];
  let cursor: Node | null = final;

  while (cursor?.incomingEdge) {
    const edge = cursor.incomingEdge;
    const arrivalIsDestination = edge.toSymbol === destinationSymbol;
    const arrivalTier = fuelSources.get(edge.toSymbol) ?? "UNKNOWN";
    const isRefuelStop =
      !arrivalIsDestination &&
      cursor.refueledOnArrival &&
      (arrivalTier === "CONFIRMED" || arrivalTier === "PLAUSIBLE");

    legs.unshift({
      fromSymbol: edge.fromSymbol,
      toSymbol: edge.toSymbol,
      legType: isRefuelStop ? "REFUEL_STOP" : "NAVIGATE",
      flightMode: edge.flightMode,
      fuelCost: edge.fuelCost,
      travelSeconds: edge.travelSeconds,
      ...(isRefuelStop ? { fuelSourceTier: arrivalTier } : {}),
    });

    cursor = cursor.prev;
  }

  return legs;
}

export function pickDominantMode(legs: RouteLeg[]): FlightMode {
  const counts = new Map<FlightMode, number>();
  for (const l of legs)
    counts.set(l.flightMode, (counts.get(l.flightMode) ?? 0) + 1);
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

// ─── Edge expansion ──────────────────────────────────────────────────────────

/**
 * Generate every affordable successor node from `current` toward `toWp`.
 * Handles the fuel gate, refuel-on-arrival semantics, and edge cost.
 *
 * Shared by both Dijkstra and A* — the two algorithms differ only in how
 * they prioritise nodes (`g` vs `g + h`) and in the priority-queue
 * implementation, not in the graph expansion rules.
 */
export function expandEdge(params: {
  fromWp: Waypoint;
  toWp: Waypoint;
  current: Node;
  graph: SystemGraph;
  capacity: number;
  engineSpeed: number;
  allowedModes: readonly FlightMode[];
  allowZeroFuelDrift: boolean;
  costCtx: { driftPenaltyMultiplier: number; plausibleFuelCostMultiplier: number };
}): Node[] {
  const {
    fromWp,
    toWp,
    current,
    graph,
    capacity,
    engineSpeed,
    allowedModes,
    allowZeroFuelDrift,
    costCtx,
  } = params;

  if (fromWp.symbol === toWp.symbol) return [];

  const edges = generateEdges({
    from: fromWp,
    to: toWp,
    capacity,
    engineSpeed,
    allowedModes,
  });

  const arrivalTier = graph.fuelSources.get(toWp.symbol) ?? "UNKNOWN";
  const arrivalIsFuelSource =
    arrivalTier === "CONFIRMED" || arrivalTier === "PLAUSIBLE";
  const nextStates: Node[] = [];

  for (const edge of edges) {
    // Fuel gate: we must be able to afford this edge from our current fuel.
    // DRIFT special case: costs 1 unit; probes with 0 capacity can DRIFT
    // when allowZeroFuelDrift is enabled.
    let canAfford: boolean;
    if (edge.flightMode === "DRIFT") {
      canAfford =
        (capacity === 0 && allowZeroFuelDrift) ||
        current.state.fuel >= edge.fuelCost;
    } else {
      canAfford = current.state.fuel >= edge.fuelCost;
    }
    if (!canAfford) continue;

    const consumed =
      edge.flightMode === "DRIFT" && capacity === 0 && allowZeroFuelDrift
        ? 0
        : edge.fuelCost;

    // Fuel on arrival — before any potential refuel top-up.
    const arrivalFuel = Math.max(0, current.state.fuel - consumed);
    // If arriving at a fuel source we'll refuel to full before leaving.
    const departFuel = arrivalIsFuelSource ? capacity : arrivalFuel;

    const weight = edgeCost({
      edge,
      arrivalTier,
      willRefuelAtArrival: arrivalIsFuelSource && arrivalFuel < capacity,
      ctx: costCtx,
    });

    nextStates.push({
      state: { waypointSymbol: toWp.symbol, fuel: departFuel },
      cost: current.cost + weight,
      fuelSpent: current.fuelSpent + consumed,
      travelSeconds: current.travelSeconds + edge.travelSeconds,
      refueledOnArrival: arrivalIsFuelSource && arrivalFuel < capacity,
      prev: current,
      incomingEdge: edge,
    });
  }

  return nextStates;
}

// ─── Frontier seeding (honest origin fuel) ───────────────────────────────────

/**
 * Build the initial frontier nodes for a search from `ship.originSymbol`.
 *
 * The honest node always starts with the ship's actual `fuelCurrent` — we do
 * NOT pretend the tank is full "because we could refuel here." If the origin
 * IS a fuel source and the tank is under capacity, we ALSO seed a second
 * node that represents "refuel here first, then depart from origin with a
 * full tank." The search chooses whichever start yields the best total
 * cost. When the refuelled start wins, path reconstruction sees a synthetic
 * origin→origin edge tagged as a REFUEL_STOP; the executor then dispatches
 * a real dock+refuel action before the first travel leg.
 *
 * The synthetic edge carries `REFUEL_OVERHEAD_SECONDS` as travel time to
 * price in the tick cost of dock → refuel → orbit. This ensures ties are
 * broken in favour of the honest (no-refuel) start — refuelling is only
 * chosen when it unlocks a strictly faster downstream route.
 *
 * See `.opencode/plans/honest-fuel-planner.md`.
 */
export function seedInitialFrontier(params: {
  ship: ShipRoutingProfile;
  graph: SystemGraph;
}): Node[] {
  const { ship, graph } = params;
  const originTier = graph.fuelSources.get(ship.originSymbol) ?? "UNKNOWN";
  const canRefuelAtOrigin =
    originTier === "CONFIRMED" || originTier === "PLAUSIBLE";

  const honestState: State = {
    waypointSymbol: ship.originSymbol,
    fuel: ship.fuelCurrent,
  };
  const honest: Node = {
    state: honestState,
    cost: 0,
    fuelSpent: 0,
    travelSeconds: 0,
    refueledOnArrival: false,
    prev: null,
    incomingEdge: null,
  };

  // Only seed a second "refuel first" node when it would actually change the
  // ship's fuel state: origin is a fuel source AND capacity > 0 AND we're
  // under capacity. Otherwise it's a duplicate of the honest node.
  const canImproveFuel =
    canRefuelAtOrigin &&
    ship.fuelCapacity > 0 &&
    ship.fuelCurrent < ship.fuelCapacity;
  if (!canImproveFuel) return [honest];

  const syntheticRefuelEdge: Edge = {
    fromSymbol: ship.originSymbol,
    toSymbol: ship.originSymbol,
    flightMode: "CRUISE",
    fuelCost: 0,
    travelSeconds: REFUEL_OVERHEAD_SECONDS,
  };

  const refuelledState: State = {
    waypointSymbol: ship.originSymbol,
    fuel: ship.fuelCapacity,
  };
  const refuelled: Node = {
    state: refuelledState,
    cost: REFUEL_OVERHEAD_SECONDS,
    fuelSpent: 0,
    travelSeconds: REFUEL_OVERHEAD_SECONDS,
    // `reconstructLegs` uses `refueledOnArrival` (combined with a
    // non-destination arrival tier) to classify the incoming edge as
    // REFUEL_STOP. That's exactly what we want the executor to see.
    refueledOnArrival: true,
    prev: honest,
    incomingEdge: syntheticRefuelEdge,
  };

  return [honest, refuelled];
}
