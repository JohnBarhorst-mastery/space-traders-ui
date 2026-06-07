import type { components } from "@/lib/api/types";
import type { RepairTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredRepairStatus = Extract<components["schemas"]["ShipNavStatus"], "DOCKED">;

export type RepairDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredRepairStatus;
    }
  | { kind: "REPAIR" };

export function decideRepairStep(params: {
  ship: Ship;
  meta: RepairTaskMeta;
}): RepairDecision {
  const { ship, meta } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    return {
      kind: "TRAVEL",
      targetWaypoint: meta.targetWaypoint,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: meta.targetWaypoint,
      desiredStatus: "DOCKED",
    };
  }

  return { kind: "REPAIR" };
}
