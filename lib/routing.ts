import "server-only";

import type { components } from "@/lib/api/types";
import { calcDistance, calcFuelCost, calcTravelTime } from "@/lib/nav-estimates";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getSystem } from "@/lib/api/queries/systems";
import { getJumpGate } from "@/lib/api/queries/jump-gate";
import { getSystemWaypoints } from "@/lib/api/queries/systems";
import { getServerResetDate } from "@/lib/api/queries/server-status";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];

// ─── Public types ─────────────────────────────────────────────────────────────

export type LegType = "navigate" | "warp" | "jump";

export type RouteLeg = {
  /** Destination waypoint of this leg */
  waypointSymbol: string;
  legType: LegType;
  /** Effective flight mode (CRUISE, DRIFT, etc.) — only relevant for navigate/warp */
  flightMode: ShipNavFlightMode;
  /** Estimated fuel consumed for this leg */
  fuelCost: number;
  /** Estimated travel time in seconds */
  travelSecs: number;
};

export type RouteResult = {
  legs: RouteLeg[];
  /** false when no path exists (fuel-locked, no warp drive, no jump connection) */
  viable: boolean;
  totalSecs: number;
  totalFuelCost: number;
};

// ─── Warp multipliers ─────────────────────────────────────────────────────────
// Different from navigate multipliers (CRUISE=25). Warp is faster per distance
// unit but uses system-level galactic coords (much larger distances).

const WARP_MULTIPLIERS: Record<ShipNavFlightMode, number> = {
  CRUISE: 50,
  DRIFT: 300,
  BURN: 25,
  STEALTH: 60,
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function systemSymbolOf(waypointSymbol: string): string {
  return waypointSymbol.split("-").slice(0, 2).join("-");
}

/**
 * Returns true if this waypoint is a known fuel source, using only SQLite data.
 * No live API calls: FUEL_STATION type is always a fuel source;
 * MARKETPLACE waypoints are fuel sources only if we have a post-reset snapshot
 * showing FUEL as an export or exchange good.
 *
 * resetDate is passed through so getLatestMarketSnapshot rejects pre-reset
 * snapshots — stale fuel-source data from a prior universe would corrupt routes.
 */
function isFuelSource(waypoint: Waypoint, resetDate: Date): boolean {
  if (waypoint.type === "FUEL_STATION") return true;

  const hasMp = waypoint.traits.some((t) => t.symbol === "MARKETPLACE");
  if (!hasMp) return false;

  const snapshot = getLatestMarketSnapshot(waypoint.symbol, resetDate);
  if (!snapshot?.tradeGoods) return false;

  return snapshot.tradeGoods.some(
    (g) =>
      g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
  );
}

/** Ship has a warp drive module installed. */
function hasWarpDrive(ship: Ship): boolean {
  return ship.modules.some((m) => m.symbol.startsWith("MODULE_WARP_DRIVE"));
}

// ─── Same-system Dijkstra ────────────────────────────────────────────────────

type DijkState = {
  waypointSymbol: string;
  fuelLevel: number;
};

type DijkNode = {
  state: DijkState;
  costSecs: number;
  prev: DijkNode | null;
  leg: RouteLeg | null;
};

/**
 * Find the fastest route within a single system using Dijkstra.
 *
 * State = (waypointSymbol, fuelLevel). At fuel-source waypoints fuel resets
 * to capacity. DRIFT (1 fuel/leg) is always available as a fallback.
 *
 * @param waypoints All waypoints in the system (pre-fetched).
 * @param origin Origin waypoint symbol.
 * @param destination Destination waypoint symbol.
 * @param fuelCurrent Current fuel level of the ship.
 * @param fuelCapacity Maximum fuel capacity of the ship.
 * @param flightMode Preferred flight mode.
 * @param engineSpeed Ship engine speed (for travel time formula).
 * @param resetDate Used to validate market snapshots for fuel-source detection.
 * @returns Array of RouteLeg or null if no path found.
 */
function dijkstraInSystem(
  waypoints: Waypoint[],
  origin: string,
  destination: string,
  fuelCurrent: number,
  fuelCapacity: number,
  flightMode: ShipNavFlightMode,
  engineSpeed: number,
  resetDate: Date
): RouteLeg[] | null {
  // If already at destination, no legs needed
  if (origin === destination) return [];

  const waypointMap = new Map<string, Waypoint>(
    waypoints.map((wp) => [wp.symbol, wp])
  );
  const allowZeroFuelDrift = fuelCapacity === 0;

  const fuelSource = new Map<string, boolean>(
    waypoints.map((wp) => [wp.symbol, isFuelSource(wp, resetDate)])
  );

  // State key: "symbol:fuel"
  const stateKey = (s: DijkState) => `${s.waypointSymbol}:${s.fuelLevel}`;

  const dist = new Map<string, number>();
  // Min-heap: [costSecs, node]
  // We use a simple array + sort for small graphs (≤50 nodes × fuel buckets)
  const heap: [number, DijkNode][] = [];

  const initialFuel = fuelSource.get(origin) ? fuelCapacity : fuelCurrent;
  const initial: DijkNode = {
    state: { waypointSymbol: origin, fuelLevel: initialFuel },
    costSecs: 0,
    prev: null,
    leg: null,
  };

  heap.push([0, initial]);
  dist.set(stateKey(initial.state), 0);

  while (heap.length > 0) {
    // Pop minimum
    heap.sort((a, b) => a[0] - b[0]);
    const [currentCost, current] = heap.shift()!;

    const { waypointSymbol: fromSymbol, fuelLevel } = current.state;

    // Found destination
    if (fromSymbol === destination) {
      // Reconstruct legs
      const legs: RouteLeg[] = [];
      let node: DijkNode | null = current;
      while (node?.leg) {
        legs.unshift(node.leg);
        node = node.prev;
      }
      return legs;
    }

    const fromWp = waypointMap.get(fromSymbol);
    if (!fromWp) continue;

    // Explore all other waypoints as potential next hops
    for (const toWp of waypoints) {
      if (toWp.symbol === fromSymbol) continue;

      const dist2d = calcDistance(fromWp.x, fromWp.y, toWp.x, toWp.y);

      // Determine which flight modes to try
      const modesWithCost: Array<[ShipNavFlightMode, number]> = [];

      // Preferred mode
      const preferredFuel = calcFuelCost(dist2d, flightMode);
      if (
        fuelLevel >= preferredFuel ||
        (allowZeroFuelDrift && flightMode === "DRIFT" && fuelLevel === 0)
      ) {
        modesWithCost.push([flightMode, preferredFuel]);
      }

      // DRIFT fallback — always 1 fuel, only if not already the preferred mode
      if (
        flightMode !== "DRIFT" &&
        (fuelLevel >= 1 || (allowZeroFuelDrift && fuelLevel === 0))
      ) {
        modesWithCost.push(["DRIFT", 1]);
      } else if (
        flightMode === "DRIFT" &&
        (fuelLevel >= 1 || (allowZeroFuelDrift && fuelLevel === 0))
      ) {
        // Already included above if preferred
        if (modesWithCost.length === 0) {
          modesWithCost.push(["DRIFT", 1]);
        }
      }

      for (const [mode, fuelNeeded] of modesWithCost) {
        const consumedFuel =
          allowZeroFuelDrift && mode === "DRIFT" && fuelLevel === 0 ? 0 : fuelNeeded;
        const travelSecs = calcTravelTime(dist2d, mode, engineSpeed);
        const newCost = currentCost + travelSecs;
        const newFuel = fuelSource.get(toWp.symbol)
          ? fuelCapacity
          : fuelLevel - consumedFuel;

        const newState: DijkState = {
          waypointSymbol: toWp.symbol,
          fuelLevel: newFuel,
        };
        const key = stateKey(newState);

        if (!dist.has(key) || newCost < dist.get(key)!) {
          dist.set(key, newCost);
          const leg: RouteLeg = {
            waypointSymbol: toWp.symbol,
            legType: "navigate",
            flightMode: mode,
            fuelCost: consumedFuel,
            travelSecs,
          };
          heap.push([
            newCost,
            {
              state: newState,
              costSecs: newCost,
              prev: current,
              leg,
            },
          ]);
        }
      }
    }
  }

  return null; // No path found
}

// ─── Cross-system helpers ─────────────────────────────────────────────────────

type SystemInfo = {
  x: number;
  y: number;
};

function calcWarpTime(
  galacticDist: number,
  mode: ShipNavFlightMode,
  engineSpeed: number
): number {
  const multiplier = WARP_MULTIPLIERS[mode] ?? 50;
  return Math.round(
    Math.round(Math.max(1, galacticDist)) * (multiplier / engineSpeed) + 15
  );
}

// Warp fuel uses same formula as navigate (max(1, round(d)) for CRUISE/STEALTH)
// but galactic distances are large so we just apply the same rule.
function calcWarpFuel(
  galacticDist: number,
  mode: ShipNavFlightMode
): number {
  return calcFuelCost(galacticDist, mode);
}

// ─── Main routing function ────────────────────────────────────────────────────

/**
 * Find a route from the ship's current position to a destination waypoint.
 *
 * Supports:
 * - Same-system: Dijkstra navigate routing with optional fuel stops
 * - Cross-system via jump: navigate to jump gate → jump → navigate in dest system
 * - Cross-system via warp: warp leg → navigate in dest system
 *
 * For cross-system, only direct connections (one hop) are supported.
 * Multi-hop BFS can be added in a follow-up.
 *
 * @param token API auth token
 * @param ship The ship to route
 * @param destinationWaypointSymbol Target waypoint symbol
 */
export async function findRoute(
  token: string,
  ship: Ship,
  destinationWaypointSymbol: string
): Promise<RouteResult> {
  const noRoute: RouteResult = {
    legs: [],
    viable: false,
    totalSecs: 0,
    totalFuelCost: 0,
  };

  const originWaypoint = ship.nav.waypointSymbol;
  const originSystem = ship.nav.systemSymbol;
  const destSystem = systemSymbolOf(destinationWaypointSymbol);
  const sameSystem = originSystem === destSystem;
  const flightMode = ship.nav.flightMode;
  const engineSpeed = ship.engine.speed;
  const fuelCurrent = ship.fuel.current;
  const fuelCapacity = ship.fuel.capacity;

  // Fetch reset date once up front — reused by all SQLite freshness checks
  // (getCachedSystemWaypoints, getLatestMarketSnapshot via isFuelSource).
  // getServerResetDate() is very cheap after the first call (globalThis cache).
  const { resetDate } = await getServerResetDate();

  // ── Fetch origin system waypoints (SQLite-backed) ──────────────────────────
  const { data: originWaypoints } = await getSystemWaypoints(
    token,
    originSystem
  );

  // ── Same-system routing ────────────────────────────────────────────────────
  if (sameSystem) {
    const legs = dijkstraInSystem(
      originWaypoints,
      originWaypoint,
      destinationWaypointSymbol,
      fuelCurrent,
      fuelCapacity,
      flightMode,
      engineSpeed,
      resetDate
    );

    if (!legs) return noRoute;

    return buildResult(legs);
  }

  // ── Cross-system routing ───────────────────────────────────────────────────

  // Fetch destination system waypoints (SQLite-backed, needed for within-dest routing)
  const { data: destWaypoints } = await getSystemWaypoints(token, destSystem);

  // Find JUMP_GATE waypoints in origin system
  const originJumpGates = originWaypoints.filter(
    (wp) => wp.type === "JUMP_GATE"
  );

  // ── Option A: Jump ─────────────────────────────────────────────────────────
  for (const jg of originJumpGates) {
    let connections: string[];
    try {
      connections = await getJumpGate(token, originSystem, jg.symbol);
    } catch {
      // Jump gate fetch failed (e.g. uncharted); skip
      continue;
    }

    // Check if any connection is in the destination system
    const destJgSymbol = connections.find(
      (c) => systemSymbolOf(c) === destSystem
    );
    if (!destJgSymbol) continue;

    // Route 1: navigate from origin to the jump gate (in origin system)
    const legsToJumpGate = dijkstraInSystem(
      originWaypoints,
      originWaypoint,
      jg.symbol,
      fuelCurrent,
      fuelCapacity,
      flightMode,
      engineSpeed,
      resetDate
    );
    if (!legsToJumpGate) continue;

    // Fuel level at jump gate after legs
    const fuelAtJumpGate = computeFuelAfterLegs(
      fuelCurrent,
      fuelCapacity,
      legsToJumpGate,
      originWaypoints,
      resetDate
    );

    // Jump leg: instantaneous travel, no fuel cost
    // Cooldown: round(15 + 0.3 * galacticDist) — we'll compute for display
    let jumpCooldownSecs = 15;
    try {
      const [originSys, destSys] = await Promise.all([
        getSystem(token, originSystem),
        getSystem(token, destSystem),
      ]);
      const galDist = calcDistance(
        originSys.x,
        originSys.y,
        destSys.x,
        destSys.y
      );
      jumpCooldownSecs = Math.round(15 + 0.3 * galDist);
    } catch {
      // System fetch failed; use default cooldown estimate
    }

    const jumpLeg: RouteLeg = {
      waypointSymbol: destJgSymbol,
      legType: "jump",
      flightMode: "CRUISE", // not used for jumps but required by type
      fuelCost: 0,
      travelSecs: jumpCooldownSecs,
    };

    // Route 2: navigate from dest jump gate to destination (in dest system)
    const legsFromJumpGate = dijkstraInSystem(
      destWaypoints,
      destJgSymbol,
      destinationWaypointSymbol,
      fuelAtJumpGate, // carry fuel level into dest system
      fuelCapacity,
      flightMode,
      engineSpeed,
      resetDate
    );
    if (!legsFromJumpGate) continue;

    const allLegs = [...legsToJumpGate, jumpLeg, ...legsFromJumpGate];
    return buildResult(allLegs);
  }

  // ── Option B: Warp ─────────────────────────────────────────────────────────
  if (hasWarpDrive(ship)) {
    try {
      const [originSys, destSys] = await Promise.all([
        getSystem(token, originSystem),
        getSystem(token, destSystem),
      ]);
      const galDist = calcDistance(
        originSys.x,
        originSys.y,
        destSys.x,
        destSys.y
      );

      const warpFuel = calcWarpFuel(galDist, flightMode);
      const warpTime = calcWarpTime(galDist, flightMode, engineSpeed);

      // Check if ship has enough fuel for warp
      if (fuelCurrent < warpFuel) {
        // Not enough fuel even for warp — no route
        return noRoute;
      }

      const warpLeg: RouteLeg = {
        waypointSymbol: destinationWaypointSymbol,
        legType: "warp",
        flightMode,
        fuelCost: warpFuel,
        travelSecs: warpTime,
      };

      // After warp, ship is at destinationWaypointSymbol in dest system
      // No navigate legs needed — warp goes directly to the destination
      return buildResult([warpLeg]);
    } catch {
      return noRoute;
    }
  }

  // No viable route found
  return noRoute;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function buildResult(legs: RouteLeg[]): RouteResult {
  const totalSecs = legs.reduce((s, l) => s + l.travelSecs, 0);
  const totalFuelCost = legs.reduce((s, l) => s + l.fuelCost, 0);
  return { legs, viable: true, totalSecs, totalFuelCost };
}

/**
 * Simulate fuel level after traversing a sequence of navigate legs.
 * Resets fuel to capacity at fuel-source waypoints.
 */
function computeFuelAfterLegs(
  startFuel: number,
  capacity: number,
  legs: RouteLeg[],
  waypoints: Waypoint[],
  resetDate: Date
): number {
  const waypointMap = new Map<string, Waypoint>(
    waypoints.map((wp) => [wp.symbol, wp])
  );
  let fuel = startFuel;
  for (const leg of legs) {
    fuel -= leg.fuelCost;
    const wp = waypointMap.get(leg.waypointSymbol);
    if (wp && isFuelSource(wp, resetDate)) {
      fuel = capacity;
    }
  }
  return Math.max(0, fuel);
}
