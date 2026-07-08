import type { components } from "@/lib/api/types";
import type { TaskRouteState } from "@/lib/automation/types";

type ShipNavStatus = components["schemas"]["ShipNavStatus"];
type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];
type DesiredRouteStatus = Extract<ShipNavStatus, "IN_ORBIT" | "DOCKED">;

export type RouteDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "PLAN_ROUTE"; destinationWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredRouteStatus;
    }
  | {
      kind: "SET_FLIGHT_MODE";
      flightMode: ShipNavFlightMode;
    }
  | {
      kind: "NAVIGATE";
      waypointSymbol: string;
    }
  | {
      kind: "REFUEL";
      waypointSymbol: string;
    }
  | {
      kind: "ARRIVED";
      atDestination: boolean;
      nextLegIndex: number | null;
    }
  | {
      kind: "FAIL_BLOCKED";
      reason: string;
    };

export function decideRouteStep(params: {
  shipWaypointSymbol: string;
  shipNavStatus: ShipNavStatus;
  shipFlightMode: ShipNavFlightMode;
  shipFuelCurrent: number;
  shipFuelCapacity: number;
  destinationWaypoint: string;
  routeState?: TaskRouteState;
}): RouteDecision {
  const {
    shipWaypointSymbol,
    shipNavStatus,
    shipFlightMode,
    shipFuelCurrent,
    shipFuelCapacity,
    destinationWaypoint,
    routeState,
  } = params;

  if (shipNavStatus === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (shipWaypointSymbol === destinationWaypoint) {
    return { kind: "ARRIVED", atDestination: true, nextLegIndex: null };
  }

  if (
    !routeState ||
    routeState.destinationWaypoint !== destinationWaypoint ||
    !Array.isArray(routeState.legs) ||
    routeState.legs.length === 0 ||
    routeState.legIndex < 0 ||
    routeState.legIndex >= routeState.legs.length
  ) {
    return { kind: "PLAN_ROUTE", destinationWaypoint };
  }

  const leg = routeState.legs[routeState.legIndex];

  // If the planned leg is DRIFT but the ship now has more fuel than when the
  // route was planned, a CRUISE route may have become viable — replan.
  if (
    leg.flightMode === "DRIFT" &&
    routeState.fuelAtPlanTime !== undefined &&
    shipFuelCurrent > routeState.fuelAtPlanTime
  ) {
    return { kind: "PLAN_ROUTE", destinationWaypoint };
  }

  if (shipWaypointSymbol === leg.waypointSymbol) {
    if (leg.legType === "REFUEL_STOP") {
      if (shipNavStatus !== "DOCKED") {
        return {
          kind: "ENSURE_POSTURE",
          targetWaypoint: leg.waypointSymbol,
          desiredStatus: "DOCKED",
        };
      }

      if (shipFuelCapacity > 0 && shipFuelCurrent < shipFuelCapacity) {
        return {
          kind: "REFUEL",
          waypointSymbol: leg.waypointSymbol,
        };
      }

      const nextLegIndex = routeState.legIndex + 1;
      const hasNextLeg = nextLegIndex < routeState.legs.length;
      return {
        kind: "ARRIVED",
        atDestination: !hasNextLeg,
        nextLegIndex: hasNextLeg ? nextLegIndex : null,
      };
    }

    if (leg.legType === "NAVIGATE") {
      const nextLegIndex = routeState.legIndex + 1;
      const hasNextLeg = nextLegIndex < routeState.legs.length;
      const atDestination =
        leg.waypointSymbol === destinationWaypoint || !hasNextLeg;
      return {
        kind: "ARRIVED",
        atDestination,
        nextLegIndex: atDestination ? null : nextLegIndex,
      };
    }

    return {
      kind: "FAIL_BLOCKED",
      reason: `unknown leg type ${(leg as { legType?: string }).legType ?? "UNKNOWN"}`,
    };
  }

  if (shipNavStatus === "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: shipWaypointSymbol,
      desiredStatus: "IN_ORBIT",
    };
  }

  if (shipFlightMode !== leg.flightMode) {
    return {
      kind: "SET_FLIGHT_MODE",
      flightMode: leg.flightMode,
    };
  }

  return {
    kind: "NAVIGATE",
    waypointSymbol: leg.waypointSymbol,
  };
}
