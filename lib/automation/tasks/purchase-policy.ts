import type { components } from "@/lib/api/types";
import type { PurchaseTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredPurchaseStatus = Extract<components["schemas"]["ShipNavStatus"], "DOCKED">;

export type PurchaseDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredPurchaseStatus;
    }
  | { kind: "PURCHASE" };

export function decidePurchaseStep(params: {
  ship: Ship;
  meta: PurchaseTaskMeta;
}): PurchaseDecision {
  const { ship, meta } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (ship.nav.waypointSymbol !== meta.targetShipyard) {
    return {
      kind: "TRAVEL",
      targetWaypoint: meta.targetShipyard,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: meta.targetShipyard,
      desiredStatus: "DOCKED",
    };
  }

  return { kind: "PURCHASE" };
}
