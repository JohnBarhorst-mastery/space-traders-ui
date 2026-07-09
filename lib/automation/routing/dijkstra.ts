import { MinHeap } from "./binary-heap";
import type { Route, RouteRequest } from "./types";
import {
  expandEdge,
  type Node,
  reconstructLegs,
  pickDominantMode,
  seedInitialFrontier,
  stateKey,
} from "./search-common";

// ─── Dijkstra ────────────────────────────────────────────────────────────────

/**
 * Find the fastest fuel-aware route from origin to destination within a
 * single system.
 *
 * Cost = travel seconds + DRIFT multiplier + PLAUSIBLE-refuel multiplier.
 * State expansion terminates the first time a destination node is popped
 * from the frontier (Dijkstra's optimality argument still holds for
 * multi-dimensional states — see `.opencode/plans/route-planner-refactor.md`).
 *
 * Fuel model:
 *  - Every leg consumes `edge.fuelCost` from the ship's fuel pool.
 *  - Arriving at a fuel-source waypoint resets fuel to capacity BEFORE the
 *    next leg leaves. The reset is applied when generating successor states.
 *  - DRIFT is always available (1 fuel unit); solar probes (capacity === 0)
 *    with `allowZeroFuelDrift` can DRIFT for free.
 *
 * Priority queue: a binary min-heap (`MinHeap`) keyed by `cost`. Replaces
 * the old `frontier.sort()` approach — sorting a large array on every pop
 * turned Dijkstra into a per-tick hot spot on the 91-waypoint home system.
 */
export function planDijkstra(request: RouteRequest): Route {
  const { ship, destinationSymbol, graph } = request;
  const {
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
    driftPenaltyMultiplier: request.driftPenaltyMultiplier ?? 10,
    plausibleFuelCostMultiplier: request.plausibleFuelCostMultiplier ?? 1.1,
  };

  // Seed the frontier honestly: start from the ship's ACTUAL fuel. If the
  // origin is a fuel source and the tank is under capacity, `seedInitialFrontier`
  // also emits a second start node that models refuelling in place as an
  // explicit action. See `.opencode/plans/honest-fuel-planner.md`.
  const initialNodes = seedInitialFrontier({ ship: request.ship, graph });

  // Best cost seen per state. Dijkstra optimality: once a state is
  // finalized, it never gets a better cost. We only push a new node if it
  // improves on the best known cost for its state.
  const bestCost = new Map<string, number>();
  const frontier = new MinHeap<Node>((a, b) => a.cost - b.cost);
  for (const node of initialNodes) {
    bestCost.set(stateKey(node.state), node.cost);
    frontier.push(node);
  }

  const waypointList = [...graph.waypoints.values()];

  while (frontier.size() > 0) {
    const current = frontier.pop()!;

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
      const successors = expandEdge({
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
      for (const next of successors) {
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
