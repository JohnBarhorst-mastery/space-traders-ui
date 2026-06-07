import type { components } from "@/lib/api/types";
import type { SiphonTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredSiphonStatus = Extract<components["schemas"]["ShipNavStatus"], "IN_ORBIT">;

const FUEL_FAIL_THRESHOLD = 0.15;

export type SiphonDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "FAIL_LOW_FUEL"; fuelFraction: number }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredSiphonStatus;
    }
  | { kind: "WAIT_COOLDOWN" }
  | { kind: "COMPLETE" }
  | { kind: "FAIL_CANNOT_SIPHON" }
  | { kind: "SIPHON" };

export function decideSiphonStep(params: {
  ship: Ship;
  meta: SiphonTaskMeta;
  cooldownRemaining: number;
  canSiphonAtWaypoint: boolean | null;
}): SiphonDecision {
  const { ship, meta, cooldownRemaining, canSiphonAtWaypoint } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  const fuelFraction =
    ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (fuelFraction < FUEL_FAIL_THRESHOLD) {
    return { kind: "FAIL_LOW_FUEL", fuelFraction };
  }

  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    return {
      kind: "TRAVEL",
      targetWaypoint: meta.targetWaypoint,
    };
  }

  if (ship.nav.status !== "IN_ORBIT") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: meta.targetWaypoint,
      desiredStatus: "IN_ORBIT",
    };
  }

  if (cooldownRemaining > 0) {
    return { kind: "WAIT_COOLDOWN" };
  }

  if (ship.cargo.units >= ship.cargo.capacity) {
    return { kind: "COMPLETE" };
  }

  if (canSiphonAtWaypoint === false) {
    return { kind: "FAIL_CANNOT_SIPHON" };
  }

  return { kind: "SIPHON" };
}
