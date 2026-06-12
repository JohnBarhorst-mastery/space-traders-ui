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
  sellMarket: string;
  /**
   * Count of ALL producers (miners/siphoners) assigned to the mining waypoint,
   * regardless of whether they have signalled waitingForHauler.
   * Used to determine whether to travel to the mining location.
   */
  waitingProducersCount: number;
  nonFuelCargoUnits: number;
  singleRunCollectedCargo: boolean;
  hasSellableCargo: boolean;
  /**
   * Whether the most recent PICKUP_FROM_MINERS tick transferred any cargo.
   * undefined = no pickup has been attempted yet this cycle.
   * true  = last pass transferred cargo (keep collecting if not full).
   * false = last pass found no cargo to collect (sell if cargo on board).
   */
  lastPickupTransferred: boolean | undefined;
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
    sellMarket,
    waitingProducersCount,
    nonFuelCargoUnits,
    singleRunCollectedCargo,
    hasSellableCargo,
    lastPickupTransferred,
    refineProduce,
  } = params;

  const singleRunMode = meta.singleRun === true;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  const shouldSell =
    // Cargo hold is full — go sell immediately.
    ship.cargo.units >= ship.cargo.capacity ||
    // Last pickup pass found nothing to collect AND we have cargo — miners are
    // currently empty, so head to the sell market with what we have.
    (lastPickupTransferred === false && nonFuelCargoUnits > 0) ||
    // No producers assigned to this waypoint at all (edge case) — sell any cargo.
    (waitingProducersCount === 0 && nonFuelCargoUnits > 0);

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

    // Single-run completion: we attempted at least one pickup pass (transferred
    // something or found nothing) and there is no cargo left to sell.
    if (singleRunMode && lastPickupTransferred !== undefined && nonFuelCargoUnits === 0) {
      return { kind: "COMPLETE" };
    }

    if (waitingProducersCount > 0) {
      return { kind: "PICKUP_FROM_MINERS" };
    }

    return { kind: "WAIT" };
  }

  if (ship.nav.waypointSymbol !== sellMarket) {
    return {
      kind: "TRAVEL",
      targetWaypoint: sellMarket,
    };
  }

  if (ship.nav.status !== "DOCKED") {
    return {
      kind: "ENSURE_POSTURE",
      targetWaypoint: sellMarket,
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
    // Non-sellable cargo remains but can only be jettisoned in orbit.
    // If the ship docked before jettisoning everything, undock so the
    // jettison guard can run on the next tick.
    if (nonFuelCargoUnits > 0) {
      return {
        kind: "ENSURE_POSTURE",
        targetWaypoint: sellMarket,
        desiredStatus: "IN_ORBIT",
      };
    }
    return { kind: "WAIT" };
  }

  return { kind: "SELL" };
}
