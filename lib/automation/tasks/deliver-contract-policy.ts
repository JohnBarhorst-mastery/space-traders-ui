import type { components } from "@/lib/api/types";
import type { DeliverContractMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredDeliverContractStatus = Extract<
  components["schemas"]["ShipNavStatus"],
  "DOCKED"
>;

export type DeliverContractDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredDeliverContractStatus;
    }
  | { kind: "FAIL_NO_CARGO" }
  | { kind: "DELIVER"; units: number };

export function decideDeliverContractStep(params: {
  ship: Ship;
  meta: DeliverContractMeta;
}): DeliverContractDecision {
  const { ship, meta } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  if (ship.nav.waypointSymbol !== meta.destinationWaypoint) {
    return {
      kind: "TRAVEL",
      targetWaypoint: meta.destinationWaypoint,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: meta.destinationWaypoint,
      desiredStatus: "DOCKED",
    };
  }

  const cargoItem = ship.cargo.inventory.find(
    (item) => item.symbol === meta.tradeSymbol
  );
  const units = cargoItem?.units ?? 0;

  if (units <= 0) {
    return { kind: "FAIL_NO_CARGO" };
  }

  return { kind: "DELIVER", units };
}
