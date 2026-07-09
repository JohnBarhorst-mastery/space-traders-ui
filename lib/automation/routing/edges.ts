import { calcDistance, calcFuelCost, calcTravelTime } from "@/lib/nav-estimates";

import type { FlightMode, FuelSourceTier, Waypoint } from "./types";

// ─── Origin-refuel overhead ──────────────────────────────────────────────────

/**
 * Planner-cost (seconds) for a synthetic "refuel where the ship already sits"
 * leg. Emitted by `seedInitialFrontier` when the ship starts on a
 * CONFIRMED/PLAUSIBLE fuel source with less than a full tank.
 *
 * Corresponds to three state-machine ticks needed to execute the refuel
 * starting from IN_ORBIT:
 *   Tick N:   ENSURE_POSTURE(DOCK) → /dock
 *   Tick N+1: REFUEL              → /refuel
 *   Tick N+3: ENSURE_POSTURE(IN_ORBIT) → /orbit
 * (Tick N+2 is the in-tick replan, no wall time)
 *
 * `TICK_INTERVAL_MS = 5_000` in `lib/automation/automation-loop.ts`, so
 * 3 × 5s = 15s. Documented here rather than referenced dynamically because
 * it's an approximation, not a strict SLA — the planner just needs enough
 * cost to prefer the non-refuel path when both reach the destination in the
 * same total time.
 *
 * See `.opencode/plans/honest-fuel-planner.md`.
 */
export const REFUEL_OVERHEAD_SECONDS = 15;

/**
 * A single directed edge in the Dijkstra graph.
 *
 * The "graph" here is dense — every ordered pair (from, to) has one edge per
 * allowed flight mode, but we don't pre-materialize the whole edge set (that
 * would be O(|W|² × |modes|)). Instead we generate edges on demand as
 * Dijkstra expands each node.
 */
export interface Edge {
  fromSymbol: string;
  toSymbol: string;
  flightMode: FlightMode;
  fuelCost: number;
  travelSeconds: number;
}

/**
 * Generate every affordable edge from `fromSymbol` to `toSymbol` across the
 * ship's allowed flight modes. "Affordable" means the ship can actually
 * spend the fuel — the caller (Dijkstra) is responsible for enforcing the
 * ship's per-state fuel budget.
 *
 * DRIFT always emits an edge — it costs 1 fuel unit regardless of distance
 * and is our "cannot fail" fallback. CRUISE/BURN emit edges only when
 * `capacity >= fuelCost`, since even a full tank must be able to hold
 * enough fuel to complete the leg.
 */
export function generateEdges(params: {
  from: Waypoint;
  to: Waypoint;
  capacity: number;
  engineSpeed: number;
  allowedModes: readonly FlightMode[];
}): Edge[] {
  const { from, to, capacity, engineSpeed, allowedModes } = params;
  if (from.symbol === to.symbol) return [];

  const distance = calcDistance(from.x, from.y, to.x, to.y);
  const edges: Edge[] = [];

  for (const mode of allowedModes) {
    const fuelCost = calcFuelCost(distance, mode);

    // A CRUISE/BURN edge is unusable if a full tank can't cover it. DRIFT
    // is always retained (1 unit). Zero-capacity ships (probes) let the
    // Dijkstra layer decide via `allowZeroFuelDrift`.
    if (capacity > 0 && mode !== "DRIFT" && fuelCost > capacity) continue;

    edges.push({
      fromSymbol: from.symbol,
      toSymbol: to.symbol,
      flightMode: mode,
      fuelCost,
      travelSeconds: calcTravelTime(distance, mode, engineSpeed),
    });
  }

  return edges;
}

// ─── Cost model ──────────────────────────────────────────────────────────────

export interface EdgeCostContext {
  /**
   * Multiplier applied to DRIFT edge `travelSeconds`. See
   * `RoutingSettings.driftPenaltyMultiplier` for the full rationale; the
   * short version is that multiplicative-not-additive keeps `engineSpeed`
   * as a pure scalar over path cost (both DRIFT time and CRUISE detour
   * time scale identically with `1/speed`), which lets us share
   * precomputed shortest-paths across ship classes that differ only in
   * speed.
   */
  driftPenaltyMultiplier: number;
  /**
   * Multiplier applied to travelSeconds when `to` is a PLAUSIBLE fuel source
   * and the leg is being counted as a refuel stop. Applied only when the
   * planner would use the arrival as a refuel opportunity.
   */
  plausibleFuelCostMultiplier: number;
}

/**
 * Compute Dijkstra edge weight (in "planner-seconds").
 *
 * Weight is dominated by real travel time. DRIFT gets a multiplicative
 * penalty so it's the last resort. Arriving at a PLAUSIBLE fuel source
 * incurs a small multiplicative penalty to nudge the planner toward
 * CONFIRMED alternatives when they exist.
 */
export function edgeCost(params: {
  edge: Edge;
  arrivalTier: FuelSourceTier;
  /**
   * True when the planner intends to use this arrival as a refuel stop —
   * only then does the PLAUSIBLE multiplier apply. Passthrough legs to a
   * non-fuel-source (or a CONFIRMED source we don't intend to top up at)
   * pay only base travel time.
   */
  willRefuelAtArrival: boolean;
  ctx: EdgeCostContext;
}): number {
  const { edge, arrivalTier, willRefuelAtArrival, ctx } = params;

  let cost = edge.travelSeconds;

  if (edge.flightMode === "DRIFT") {
    cost *= ctx.driftPenaltyMultiplier;
  }

  if (willRefuelAtArrival && arrivalTier === "PLAUSIBLE") {
    cost = cost * ctx.plausibleFuelCostMultiplier;
  }

  return cost;
}
