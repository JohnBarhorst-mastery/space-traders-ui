import "server-only";

import { calcDistance, TRAVEL_MULTIPLIERS } from "@/lib/nav-estimates";

import { MinHeap } from "./binary-heap";
import type { FlightMode, Route, RouteRequest, Waypoint } from "./types";
import {
  expandEdge,
  type Node,
  reconstructLegs,
  pickDominantMode,
  seedInitialFrontier,
  stateKey,
} from "./search-common";

// ─── A* frontier entry ───────────────────────────────────────────────────────

interface FrontierEntry {
  node: Node;
  /** g + h. The heap orders by this. */
  priority: number;
}

// ─── A* ──────────────────────────────────────────────────────────────────────

/**
 * Find the fastest fuel-aware route from origin to destination using A*.
 *
 * Uses the same fuel-aware state model as `planDijkstra` — every node is
 * `(waypoint, fuel)`, arriving at a fuel source resets fuel to capacity,
 * etc. The only difference is the priority-queue key: A* orders nodes by
 * `g + h(node)`, where `h` is an admissible lower-bound estimate of the
 * remaining travel time. That focuses search toward the destination
 * instead of expanding uniformly in every direction, which typically
 * prunes 10–50× of the node expansions Dijkstra would perform on
 * point-to-point queries.
 *
 * Heuristic: `h(v, dest) = euclidean(v, dest) * minTravelMultiplier / speed`.
 * That's the best-case (straight-line, fastest mode) time to reach the
 * destination — provably admissible because no route can beat straight-line
 * at max-mode speed, and it doesn't count the additive per-hop overhead
 * (`+15`) since a single-hop direct path is a valid lower bound on any
 * multi-hop alternative.
 *
 * Correctness for the fuel-augmented state space: A* remains optimal on
 * arbitrary state graphs when the heuristic is admissible w.r.t. the
 * augmented state's true cost. Since our heuristic depends only on
 * position (not fuel) and the true cost for `(v, fuel)` is ≥ the
 * position-only lower bound, admissibility is preserved.
 */
export function planAstar(request: RouteRequest): Route {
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

  // Precompute per-request heuristic scaler. We use the FASTEST mode
  // available to the ship — since h must be a LOWER bound, using the
  // fastest mode's coefficient guarantees h ≤ any actual travel time.
  const minMultiplier = minTravelMultiplier(allowedModes);
  const heuristic = (from: Waypoint): number => {
    const d = calcDistance(from.x, from.y, destWp.x, destWp.y);
    if (d === 0) return 0;
    // Drop the per-hop `+15` overhead so the bound remains admissible for
    // pathological zero-distance corner cases.
    return (d * minMultiplier) / engineSpeed;
  };

  // Seed the frontier honestly: start from the ship's ACTUAL fuel. If the
  // origin is a fuel source and the tank is under capacity, `seedInitialFrontier`
  // also emits a second start node that models refuelling in place as an
  // explicit action — reconstruction will emit a leading REFUEL_STOP leg
  // that the executor dispatches as a real dock+refuel. See
  // `.opencode/plans/honest-fuel-planner.md`.
  const initialNodes = seedInitialFrontier({ ship: request.ship, graph });

  const bestCost = new Map<string, number>();
  const frontier = new MinHeap<FrontierEntry>(
    (a, b) => a.priority - b.priority
  );
  for (const node of initialNodes) {
    bestCost.set(stateKey(node.state), node.cost);
    frontier.push({ node, priority: node.cost + heuristic(originWp) });
  }

  const waypointList = [...graph.waypoints.values()];

  while (frontier.size() > 0) {
    const { node: current } = frontier.pop()!;

    // Skip stale entries superseded by a better path to the same state.
    if ((bestCost.get(stateKey(current.state)) ?? Infinity) < current.cost) continue;

    // Goal check on POP (not on push) so admissibility guarantees optimality.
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
        frontier.push({ node: next, priority: next.cost + heuristic(toWp) });
      }
    }
  }

  return {
    kind: "BLOCKED",
    reason: "no path found within fuel constraints",
  };
}

// ─── Heuristic helpers ───────────────────────────────────────────────────────

/**
 * Time coefficient (in seconds-per-distance-unit before per-hop overhead)
 * for the fastest allowed mode. Used to build an admissible A* heuristic.
 *
 * BURN is fastest (12.5), CRUISE next (25), DRIFT slowest (250). If the
 * ship can't BURN we fall back to CRUISE. STEALTH sits at 30 — we don't
 * currently allow it in trader flows but include it defensively.
 */
export function minTravelMultiplier(allowedModes: readonly FlightMode[]): number {
  let min = Infinity;
  for (const mode of allowedModes) {
    const coeff = TRAVEL_MULTIPLIERS[mode];
    if (coeff !== undefined && coeff < min) min = coeff;
  }
  // Safety: never return < 0 or Infinity. Falls back to CRUISE's coefficient
  // if allowedModes was empty or somehow yielded no valid modes.
  return Number.isFinite(min) && min > 0 ? min : TRAVEL_MULTIPLIERS.CRUISE;
}
