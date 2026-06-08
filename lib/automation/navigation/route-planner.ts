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
  legs: TaskRouteState["legs"]
): TaskRouteState {
  return {
    destinationWaypoint,
    legs,
    legIndex: 0,
    plannedAt: Date.now(),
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
  if (!waypointBySymbol.has(shipWaypointSymbol)) {
    return {
      kind: "BLOCKED",
      reason: `current waypoint ${shipWaypointSymbol} not found in cache`,
    };
  }

  if (!waypointBySymbol.has(destinationWaypoint)) {
    return {
      kind: "BLOCKED",
      reason: `destination waypoint ${destinationWaypoint} not found in cache`,
    };
  }

  const directMode = pickReachableMode({
    waypointBySymbol,
    fromSymbol: shipWaypointSymbol,
    toSymbol: destinationWaypoint,
    availableFuel: shipFuelCurrent,
    allowZeroFuelDrift,
    preferredFlightMode: shipFlightMode,
  });
  if (directMode) {
    return {
      kind: "ROUTE",
      routeState: buildRouteState(destinationWaypoint, [
        {
          waypointSymbol: destinationWaypoint,
          flightMode: directMode,
          legType: "NAVIGATE",
        },
      ]),
    };
  }

  const uniqueFuelSources = [...new Set(fuelSourceWaypointSymbols)].filter((symbol) =>
    waypointBySymbol.has(symbol)
  );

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
        routeState: buildRouteState(destinationWaypoint, [
          {
            waypointSymbol: shipWaypointSymbol,
            flightMode: shipFlightMode,
            legType: "REFUEL_STOP",
          },
          {
            waypointSymbol: destinationWaypoint,
            flightMode: onwardMode,
            legType: "NAVIGATE",
          },
        ]),
      };
    }
  }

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
      bestSource = {
        waypointSymbol: fuelSourceSymbol,
        approachMode,
        onwardMode,
        approachFuel,
        onwardFuel,
      };
      continue;
    }

    const bestTotal = bestSource.approachFuel + bestSource.onwardFuel;
    const candidateTotal = approachFuel + onwardFuel;

    if (
      candidateTotal < bestTotal ||
      (candidateTotal === bestTotal &&
        fuelSourceSymbol.localeCompare(bestSource.waypointSymbol) < 0)
    ) {
      bestSource = {
        waypointSymbol: fuelSourceSymbol,
        approachMode,
        onwardMode,
        approachFuel,
        onwardFuel,
      };
    }
  }

  if (!bestSource) {
    return {
      kind: "BLOCKED",
      reason:
        "insufficient fuel to reach destination and no viable refuel-stop route",
    };
  }

  return {
    kind: "ROUTE",
    routeState: buildRouteState(destinationWaypoint, [
      {
        waypointSymbol: bestSource.waypointSymbol,
        flightMode: bestSource.approachMode,
        legType: "REFUEL_STOP",
      },
      {
        waypointSymbol: destinationWaypoint,
        flightMode: bestSource.onwardMode,
        legType: "NAVIGATE",
      },
    ]),
  };
}
