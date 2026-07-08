import type { Edge } from "./edges";
import { edgeCost, generateEdges } from "./edges";
import type {
  FlightMode,
  FuelSourceTier,
  Route,
  RouteLeg,
  RouteRequest,
  SystemGraph,
  Waypoint,
} from "./types";

// ─── Search state ────────────────────────────────────────────────────────────

interface State {
  waypointSymbol: string;
  /** Fuel level on arrival at `waypointSymbol` before any refuel here. */
  fuel: number;
}

interface Node {
  state: State;
  /** Accumulated planner-weight (seconds) so far. */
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

function stateKey(s: State): string {
  return `${s.waypointSymbol}:${s.fuel}`;
}

// ─── Path reconstruction ─────────────────────────────────────────────────────

function reconstructLegs(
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

function pickDominantMode(legs: RouteLeg[]): FlightMode {
  const counts = new Map<FlightMode, number>();
  for (const l of legs) counts.set(l.flightMode, (counts.get(l.flightMode) ?? 0) + 1);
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

// ─── Dijkstra ────────────────────────────────────────────────────────────────

/**
 * Find the fastest fuel-aware route from origin to destination within a
 * single system.
 *
 * Cost = travel seconds + DRIFT penalty + PLAUSIBLE-refuel multiplier.
 * State expansion terminates the first time a fuel-shape-agnostic destination
 * node is popped from the frontier (Dijkstra's optimality).
 *
 * Fuel model:
 *  - Every leg consumes `edge.fuelCost` from the ship's fuel pool.
 *  - Arriving at a fuel-source waypoint resets fuel to capacity BEFORE the
 *    next leg leaves. The reset is applied when generating successor states.
 *  - DRIFT is always available (1 fuel unit); solar probes (capacity === 0)
 *    with `allowZeroFuelDrift` can DRIFT for free.
 */
export function planDijkstra(request: RouteRequest): Route {
  const { ship, destinationSymbol, graph } = request;
  const {
    fuelCurrent,
    fuelCapacity,
    engineSpeed,
    originSymbol,
    allowedModes,
  } = ship;
  const allowZeroFuelDrift = request.allowZeroFuelDrift ?? fuelCapacity === 0;

  const originWp = graph.waypoints.get(originSymbol);
  const destWp = graph.waypoints.get(destinationSymbol);
  if (!originWp) {
    return { kind: "BLOCKED", reason: `origin ${originSymbol} not in system graph` };
  }
  if (!destWp) {
    return {
      kind: "BLOCKED",
      reason: `destination ${destinationSymbol} not in system graph`,
    };
  }

  if (originSymbol === destinationSymbol) {
    return {
      kind: "ROUTE",
      legs: [],
      totalSeconds: 0,
      totalFuel: 0,
      dominantMode: "CRUISE",
      usedDriftLegs: 0,
    };
  }

  const costCtx = {
    driftPenaltySeconds: request.driftPenaltySeconds ?? 3600,
    plausibleFuelCostMultiplier: request.plausibleFuelCostMultiplier ?? 1.1,
  };

  // Origin fuel: if we start on a fuel source, we can top up before leaving.
  const originTier = graph.fuelSources.get(originSymbol) ?? "UNKNOWN";
  const canRefuelAtOrigin =
    originTier === "CONFIRMED" || originTier === "PLAUSIBLE";
  const startFuel = canRefuelAtOrigin && fuelCapacity > 0 ? fuelCapacity : fuelCurrent;

  const initialState: State = { waypointSymbol: originSymbol, fuel: startFuel };
  const initial: Node = {
    state: initialState,
    cost: 0,
    fuelSpent: 0,
    travelSeconds: 0,
    refueledOnArrival: canRefuelAtOrigin,
    prev: null,
    incomingEdge: null,
  };

  // Best cost seen per state. Dijkstra optimality: once a state is
  // finalized, it never gets a better cost.
  const bestCost = new Map<string, number>();
  bestCost.set(stateKey(initialState), 0);

  // Frontier: simple sorted-on-insert array. Fine for our graph sizes
  // (typically <50 waypoints × <500 fuel buckets = 25k max states, but
  // fuel bucketing keeps it much smaller in practice since fuel-source
  // arrivals collapse many states to `fuel = capacity`).
  const frontier: Node[] = [initial];

  const waypointList = [...graph.waypoints.values()];

  while (frontier.length > 0) {
    // Extract min. `frontier` is a small array; sort is O(n log n) each pop
    // but n is bounded by the (waypoint × fuel-bucket) state space.
    frontier.sort((a, b) => a.cost - b.cost);
    const current = frontier.shift()!;

    // Skip stale entries superseded by a better path to the same state.
    if ((bestCost.get(stateKey(current.state)) ?? Infinity) < current.cost) continue;

    // Goal check: pop the first destination state we reach.
    if (current.state.waypointSymbol === destinationSymbol) {
      const legs = reconstructLegs(current, graph.fuelSources, destinationSymbol);
      const usedDriftLegs = legs.filter((l) => l.flightMode === "DRIFT").length;
      return {
        kind: "ROUTE",
        legs,
        totalSeconds: current.travelSeconds,
        totalFuel: current.fuelSpent,
        dominantMode: pickDominantMode(legs),
        usedDriftLegs,
      };
    }

    const fromWp = graph.waypoints.get(current.state.waypointSymbol);
    if (!fromWp) continue;

    for (const toWp of waypointList) {
      const successor = expandEdge({
        fromWp,
        toWp,
        current,
        graph,
        capacity: fuelCapacity,
        engineSpeed,
        allowedModes,
        allowZeroFuelDrift,
        costCtx,
      });
      for (const next of successor) {
        const key = stateKey(next.state);
        const priorCost = bestCost.get(key);
        if (priorCost !== undefined && priorCost <= next.cost) continue;
        bestCost.set(key, next.cost);
        frontier.push(next);
      }
    }
  }

  return {
    kind: "BLOCKED",
    reason: "no path found within fuel constraints",
  };
}

function expandEdge(params: {
  fromWp: Waypoint;
  toWp: Waypoint;
  current: Node;
  graph: SystemGraph;
  capacity: number;
  engineSpeed: number;
  allowedModes: readonly FlightMode[];
  allowZeroFuelDrift: boolean;
  costCtx: { driftPenaltySeconds: number; plausibleFuelCostMultiplier: number };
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
