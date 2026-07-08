import type { components } from "@/lib/api/types";
import type { TaskRouteState } from "@/lib/automation/types";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";

type Waypoint = components["schemas"]["Waypoint"];
type FlightMode = components["schemas"]["ShipNavFlightMode"];

type PlanRouteParams = {
  shipWaypointSymbol: string;
  shipFlightMode: FlightMode;
  shipFuelCurrent: number;
  shipFuelCapacity: number;
  destinationWaypoint: string;
  waypoints: Waypoint[];
  fuelSourceWaypointSymbols: string[];
};

export type PlanSameSystemRouteResult =
  | {
      kind: "ROUTE";
      routeState: TaskRouteState;
    }
  | {
      kind: "BLOCKED";
      reason: string;
    };

function estimateFuel(
  waypointBySymbol: Map<string, Waypoint>,
  fromSymbol: string,
  toSymbol: string,
  mode: FlightMode
): number | null {
  if (fromSymbol === toSymbol) return 0;
  const from = waypointBySymbol.get(fromSymbol);
  const to = waypointBySymbol.get(toSymbol);
  if (!from || !to) return null;

  const distance = calcDistance(from.x, from.y, to.x, to.y);
  return calcFuelCost(distance, mode);
}

function pickReachableMode(params: {
  waypointBySymbol: Map<string, Waypoint>;
  fromSymbol: string;
  toSymbol: string;
  availableFuel: number;
  allowZeroFuelDrift: boolean;
  preferredFlightMode: FlightMode;
}): FlightMode | null {
  const {
    waypointBySymbol,
    fromSymbol,
    toSymbol,
    availableFuel,
    allowZeroFuelDrift,
    preferredFlightMode,
  } = params;

  const preferredFuel = estimateFuel(
    waypointBySymbol,
    fromSymbol,
    toSymbol,
    preferredFlightMode
  );
  if (
    preferredFuel !== null &&
    (preferredFuel <= availableFuel ||
      (allowZeroFuelDrift && preferredFlightMode === "DRIFT" && availableFuel === 0))
  ) {
    return preferredFlightMode;
  }

  if (preferredFlightMode !== "DRIFT") {
    const driftFuel = estimateFuel(waypointBySymbol, fromSymbol, toSymbol, "DRIFT");
    if (
      driftFuel !== null &&
      (driftFuel <= availableFuel || (allowZeroFuelDrift && availableFuel === 0))
    ) {
      return "DRIFT";
    }
  }

  return null;
}

function buildRouteState(
  destinationWaypoint: string,
  legs: TaskRouteState["legs"],
  fuelAtPlanTime: number
): TaskRouteState {
  return {
    destinationWaypoint,
    legs,
    legIndex: 0,
    plannedAt: Date.now(),
    fuelAtPlanTime,
  };
}

export function planSameSystemRoute(params: PlanRouteParams): PlanSameSystemRouteResult {
  const {
    shipWaypointSymbol,
    shipFlightMode,
    shipFuelCurrent,
    shipFuelCapacity,
    destinationWaypoint,
    waypoints,
    fuelSourceWaypointSymbols,
  } = params;
  const allowZeroFuelDrift = shipFuelCapacity === 0;

  const waypointBySymbol = new Map(waypoints.map((waypoint) => [waypoint.symbol, waypoint]));

  if (!waypointBySymbol.has(destinationWaypoint)) {
    return {
      kind: "BLOCKED",
      reason: `destination waypoint ${destinationWaypoint} not found in cache`,
    };
  }

  // Zero-fuel ships (e.g. probes) always DRIFT — they have no fuel tank to consider.
  if (allowZeroFuelDrift) {
    return {
      kind: "ROUTE",
      routeState: buildRouteState(
        destinationWaypoint,
        [{ waypointSymbol: destinationWaypoint, flightMode: "DRIFT", legType: "NAVIGATE" }],
        shipFuelCurrent
      ),
    };
  }

  if (!waypointBySymbol.has(shipWaypointSymbol)) {
    return {
      kind: "BLOCKED",
      reason: `current waypoint ${shipWaypointSymbol} not found in cache`,
    };
  }

  // ── 1. Direct leg in preferred mode ─────────────────────────────────────────
  // DRIFT is intentionally excluded here — we exhaust refuel-stop options first.
  const directPreferredFuel = estimateFuel(
    waypointBySymbol,
    shipWaypointSymbol,
    destinationWaypoint,
    shipFlightMode
  );
  if (directPreferredFuel !== null && directPreferredFuel <= shipFuelCurrent) {
    return {
      kind: "ROUTE",
      routeState: buildRouteState(
        destinationWaypoint,
        [{ waypointSymbol: destinationWaypoint, flightMode: shipFlightMode, legType: "NAVIGATE" }],
        shipFuelCurrent
      ),
    };
  }

  const uniqueFuelSources = [...new Set(fuelSourceWaypointSymbols)].filter((symbol) =>
    waypointBySymbol.has(symbol)
  );

  // ── 2. Already at a fuel source — refuel here then go ───────────────────────
  if (uniqueFuelSources.includes(shipWaypointSymbol)) {
    const onwardMode = pickReachableMode({
      waypointBySymbol,
      fromSymbol: shipWaypointSymbol,
      toSymbol: destinationWaypoint,
      availableFuel: shipFuelCapacity,
      allowZeroFuelDrift,
      preferredFlightMode: shipFlightMode,
    });

    if (onwardMode) {
      return {
        kind: "ROUTE",
        routeState: buildRouteState(
          destinationWaypoint,
          [
            { waypointSymbol: shipWaypointSymbol, flightMode: shipFlightMode, legType: "REFUEL_STOP" },
            { waypointSymbol: destinationWaypoint, flightMode: onwardMode, legType: "NAVIGATE" },
          ],
          shipFuelCurrent
        ),
      };
    }
  }

  // ── 3. Intermediate fuel-stop route ─────────────────────────────────────────
  let bestSource: {
    waypointSymbol: string;
    approachMode: FlightMode;
    onwardMode: FlightMode;
    approachFuel: number;
    onwardFuel: number;
  } | null = null;

  for (const fuelSourceSymbol of uniqueFuelSources) {
    if (fuelSourceSymbol === shipWaypointSymbol) continue;

    const approachMode = pickReachableMode({
      waypointBySymbol,
      fromSymbol: shipWaypointSymbol,
      toSymbol: fuelSourceSymbol,
      availableFuel: shipFuelCurrent,
      allowZeroFuelDrift,
      preferredFlightMode: shipFlightMode,
    });
    if (!approachMode) continue;

    const onwardMode = pickReachableMode({
      waypointBySymbol,
      fromSymbol: fuelSourceSymbol,
      toSymbol: destinationWaypoint,
      availableFuel: shipFuelCapacity,
      allowZeroFuelDrift,
      preferredFlightMode: shipFlightMode,
    });
    if (!onwardMode) continue;

    const approachFuel =
      estimateFuel(waypointBySymbol, shipWaypointSymbol, fuelSourceSymbol, approachMode) ??
      Number.POSITIVE_INFINITY;
    const onwardFuel =
      estimateFuel(waypointBySymbol, fuelSourceSymbol, destinationWaypoint, onwardMode) ??
      Number.POSITIVE_INFINITY;

    if (!Number.isFinite(approachFuel) || !Number.isFinite(onwardFuel)) continue;

    if (!bestSource) {
      bestSource = { waypointSymbol: fuelSourceSymbol, approachMode, onwardMode, approachFuel, onwardFuel };
      continue;
    }

    const bestTotal = bestSource.approachFuel + bestSource.onwardFuel;
    const candidateTotal = approachFuel + onwardFuel;

    if (
      candidateTotal < bestTotal ||
      (candidateTotal === bestTotal &&
        fuelSourceSymbol.localeCompare(bestSource.waypointSymbol) < 0)
    ) {
      bestSource = { waypointSymbol: fuelSourceSymbol, approachMode, onwardMode, approachFuel, onwardFuel };
    }
  }

  if (bestSource) {
    return {
      kind: "ROUTE",
      routeState: buildRouteState(
        destinationWaypoint,
        [
          { waypointSymbol: bestSource.waypointSymbol, flightMode: bestSource.approachMode, legType: "REFUEL_STOP" },
          { waypointSymbol: destinationWaypoint, flightMode: bestSource.onwardMode, legType: "NAVIGATE" },
        ],
        shipFuelCurrent
      ),
    };
  }

  // ── 3b. Two-stop route ───────────────────────────────────────────────────────
  // No single fuel stop bridges the gap. Try every ordered pair (stopA, stopB):
  //   ship → stopA (refuel) → stopB (refuel) → destination
  // O(F²) where F = fuel source count, typically ≤8 — computationally trivial.
  let bestTwoStop: {
    stopA: string;
    stopB: string;
    approachMode: FlightMode;
    hopMode: FlightMode;
    onwardMode: FlightMode;
    totalFuel: number;
  } | null = null;

  for (const stopA of uniqueFuelSources) {
    if (stopA === shipWaypointSymbol) continue;

    const approachMode = pickReachableMode({
      waypointBySymbol,
      fromSymbol: shipWaypointSymbol,
      toSymbol: stopA,
      availableFuel: shipFuelCurrent,
      allowZeroFuelDrift,
      preferredFlightMode: shipFlightMode,
    });
    if (!approachMode) continue;

    const approachFuel =
      estimateFuel(waypointBySymbol, shipWaypointSymbol, stopA, approachMode) ??
      Number.POSITIVE_INFINITY;
    if (!Number.isFinite(approachFuel)) continue;

    for (const stopB of uniqueFuelSources) {
      if (stopB === stopA) continue;
      if (stopB === shipWaypointSymbol) continue;

      // From stopA with a full tank, can we reach stopB?
      const hopMode = pickReachableMode({
        waypointBySymbol,
        fromSymbol: stopA,
        toSymbol: stopB,
        availableFuel: shipFuelCapacity,
        allowZeroFuelDrift,
        preferredFlightMode: shipFlightMode,
      });
      if (!hopMode) continue;

      // From stopB with a full tank, can we reach destination?
      const onwardMode = pickReachableMode({
        waypointBySymbol,
        fromSymbol: stopB,
        toSymbol: destinationWaypoint,
        availableFuel: shipFuelCapacity,
        allowZeroFuelDrift,
        preferredFlightMode: shipFlightMode,
      });
      if (!onwardMode) continue;

      const hopFuel =
        estimateFuel(waypointBySymbol, stopA, stopB, hopMode) ??
        Number.POSITIVE_INFINITY;
      const onwardFuel =
        estimateFuel(waypointBySymbol, stopB, destinationWaypoint, onwardMode) ??
        Number.POSITIVE_INFINITY;

      if (!Number.isFinite(hopFuel) || !Number.isFinite(onwardFuel)) continue;

      const totalFuel = approachFuel + hopFuel + onwardFuel;

      if (
        !bestTwoStop ||
        totalFuel < bestTwoStop.totalFuel ||
        (totalFuel === bestTwoStop.totalFuel &&
          `${stopA}|${stopB}`.localeCompare(`${bestTwoStop.stopA}|${bestTwoStop.stopB}`) < 0)
      ) {
        bestTwoStop = { stopA, stopB, approachMode, hopMode, onwardMode, totalFuel };
      }
    }
  }

  if (bestTwoStop) {
    return {
      kind: "ROUTE",
      routeState: buildRouteState(
        destinationWaypoint,
        [
          { waypointSymbol: bestTwoStop.stopA, flightMode: bestTwoStop.approachMode, legType: "REFUEL_STOP" },
          { waypointSymbol: bestTwoStop.stopB, flightMode: bestTwoStop.hopMode, legType: "REFUEL_STOP" },
          { waypointSymbol: destinationWaypoint, flightMode: bestTwoStop.onwardMode, legType: "NAVIGATE" },
        ],
        shipFuelCurrent
      ),
    };
  }

  // ── 4. Last resort: DRIFT directly ──────────────────────────────────────────
  // Only reached when no CRUISE-viable path exists (no fuel stops reachable, or
  // even a full tank can't cover the distance in preferred mode).
  if (shipFlightMode !== "DRIFT") {
    const driftFuel = estimateFuel(waypointBySymbol, shipWaypointSymbol, destinationWaypoint, "DRIFT");
    if (driftFuel !== null && driftFuel <= shipFuelCurrent) {
      return {
        kind: "ROUTE",
        routeState: buildRouteState(
          destinationWaypoint,
          [{ waypointSymbol: destinationWaypoint, flightMode: "DRIFT", legType: "NAVIGATE" }],
          shipFuelCurrent
        ),
      };
    }
  }

  return {
    kind: "BLOCKED",
    reason: "insufficient fuel to reach destination and no viable refuel-stop route",
  };
}
