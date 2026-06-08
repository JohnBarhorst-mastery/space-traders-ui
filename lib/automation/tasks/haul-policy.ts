import type { components } from "@/lib/api/types";
import type { HaulTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredHaulStatus = Extract<
  components["schemas"]["ShipNavStatus"],
  "IN_ORBIT" | "DOCKED"
>;

export type HaulDecision =
  | {
      kind: "WAIT_IN_TRANSIT";
    }
  | {
      kind: "TRAVEL";
      targetWaypoint: string;
    }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredHaulStatus;
    }
  | {
      kind: "PICKUP_FROM_MINERS";
    }
  | {
      kind: "REFINE";
      produce: Extract<
        components["schemas"]["TradeSymbol"],
        | "IRON"
        | "COPPER"
        | "SILVER"
        | "GOLD"
        | "ALUMINUM"
        | "PLATINUM"
        | "URANITE"
        | "MERITIUM"
        | "FUEL"
      >;
    }
  | {
      kind: "SELL";
    }
  | {
      kind: "COMPLETE";
    }
  | {
      kind: "WAIT";
    };

export function decideHaulStep(params: {
  ship: Ship;
  meta: HaulTaskMeta;
  waitingProducersCount: number;
  nonFuelCargoUnits: number;
  singleRunCollectedCargo: boolean;
  hasSellableCargo: boolean;
  refineProduce: Extract<
    components["schemas"]["TradeSymbol"],
    | "IRON"
    | "COPPER"
    | "SILVER"
    | "GOLD"
    | "ALUMINUM"
    | "PLATINUM"
    | "URANITE"
    | "MERITIUM"
    | "FUEL"
  > | null;
}): HaulDecision {
  const {
    ship,
    meta,
    waitingProducersCount,
    nonFuelCargoUnits,
    singleRunCollectedCargo,
    hasSellableCargo,
    refineProduce,
  } = params;

  const singleRunMode = meta.singleRun === true;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  const cargoFraction =
    ship.cargo.capacity > 0 ? ship.cargo.units / ship.cargo.capacity : 0;

  const shouldSell =
    cargoFraction >= 0.8 || (waitingProducersCount === 0 && ship.cargo.units > 0);

  if (!shouldSell) {
    if (ship.nav.waypointSymbol !== meta.miningWaypoint) {
      return {
        kind: "TRAVEL",
        targetWaypoint: meta.miningWaypoint,
      };
    }

    if (ship.nav.status !== "IN_ORBIT") {
      return {
        kind: "ENSURE_POSTURE",
        targetWaypoint: meta.miningWaypoint,
        desiredStatus: "IN_ORBIT",
      };
    }

    if (singleRunMode && waitingProducersCount === 0 && nonFuelCargoUnits === 0) {
      return { kind: "COMPLETE" };
    }

    if (waitingProducersCount > 0) {
      return { kind: "PICKUP_FROM_MINERS" };
    }

    return { kind: "WAIT" };
  }

  if (ship.nav.waypointSymbol !== meta.sellMarket) {
    return {
      kind: "TRAVEL",
      targetWaypoint: meta.sellMarket,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: meta.sellMarket,
      desiredStatus: "DOCKED",
    };
  }

  if (refineProduce) {
    return {
      kind: "REFINE",
      produce: refineProduce,
    };
  }

  if (!hasSellableCargo) {
    if (singleRunMode && singleRunCollectedCargo) {
      return { kind: "COMPLETE" };
    }
    return { kind: "WAIT" };
  }

  return { kind: "SELL" };
}
