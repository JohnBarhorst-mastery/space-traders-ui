import type { components } from "@/lib/api/types";
import type { ScrapTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredScrapStatus = Extract<components["schemas"]["ShipNavStatus"], "DOCKED">;

export type ScrapDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredScrapStatus;
    }
  | { kind: "SCRAP" };

export function decideScrapStep(params: {
  ship: Ship;
  meta: ScrapTaskMeta;
}): ScrapDecision {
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

  return { kind: "SCRAP" };
}
