import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];

export type RefuelDecision =
  | {
      kind: "WAIT_IN_TRANSIT";
    }
  | {
      kind: "ORBIT_TO_TRAVEL";
      targetWaypoint: string;
    }
  | {
      kind: "SET_DRIFT_FOR_RANGE";
      targetWaypoint: string;
    }
  | {
      kind: "NAVIGATE";
      targetWaypoint: string;
    }
  | {
      kind: "DOCK_AT_TARGET";
      targetWaypoint: string;
    }
  | {
      kind: "REFUEL";
      targetWaypoint: string;
    };

export function decideRefuelStep(params: {
  ship: Ship;
  targetWaypoint: string;
  fuelNeededInCurrentMode: number | null;
}): RefuelDecision {
  const { ship, targetWaypoint, fuelNeededInCurrentMode } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (ship.nav.waypointSymbol !== targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      return {
        kind: "ORBIT_TO_TRAVEL",
        targetWaypoint,
      };
    }

    if (
      fuelNeededInCurrentMode !== null &&
      ship.fuel.current < fuelNeededInCurrentMode &&
      ship.nav.flightMode !== "DRIFT"
    ) {
      return {
        kind: "SET_DRIFT_FOR_RANGE",
        targetWaypoint,
      };
    }

    return {
      kind: "NAVIGATE",
      targetWaypoint,
    };
  }

  if (ship.nav.status === "IN_ORBIT") {
    return {
      kind: "DOCK_AT_TARGET",
      targetWaypoint,
    };
  }

  return {
    kind: "REFUEL",
    targetWaypoint,
  };
}
