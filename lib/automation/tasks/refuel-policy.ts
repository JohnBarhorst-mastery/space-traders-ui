import type { components } from "@/lib/api/types";

type Ship = components["schemas"]["Ship"];
type DesiredRefuelStatus = Extract<
  components["schemas"]["ShipNavStatus"],
  "IN_ORBIT" | "DOCKED"
>;

export type RefuelDecision =
  | {
      kind: "WAIT_IN_TRANSIT";
    }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredRefuelStatus;
    }
  | {
      kind: "SET_FLIGHT_MODE";
      flightMode: Extract<components["schemas"]["ShipNavFlightMode"], "DRIFT">;
      targetWaypoint: string;
    }
  | {
      kind: "TRAVEL";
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
        kind: "ENSURE_POSTURE",
        targetWaypoint: ship.nav.waypointSymbol,
        desiredStatus: "IN_ORBIT",
      };
    }

    if (
      fuelNeededInCurrentMode !== null &&
      ship.fuel.current < fuelNeededInCurrentMode &&
      ship.nav.flightMode !== "DRIFT"
    ) {
      return {
        kind: "SET_FLIGHT_MODE",
        flightMode: "DRIFT",
        targetWaypoint,
      };
    }

    return {
      kind: "TRAVEL",
      targetWaypoint,
    };
  }

  if (ship.nav.status === "IN_ORBIT") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint,
      desiredStatus: "DOCKED",
    };
  }

  return {
    kind: "REFUEL",
    targetWaypoint,
  };
}
