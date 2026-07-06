import type { components } from "@/lib/api/types";
import type { MineTaskMeta } from "@/lib/automation/types";
import { MINER_HANDOFF_THRESHOLD as DEFAULT_HANDOFF_THRESHOLD } from "@/lib/automation/fleet-config";

type Ship = components["schemas"]["Ship"];
type DesiredMineStatus = Extract<components["schemas"]["ShipNavStatus"], "IN_ORBIT">;

const FUEL_FAIL_THRESHOLD = 0.15;

export type MineDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "FAIL_LOW_FUEL"; fuelFraction: number }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredMineStatus;
    }
  | { kind: "WAIT_COOLDOWN" }
  | { kind: "WAIT_FOR_HAULER" }
  | { kind: "SET_WAITING_FOR_HAULER" }
  | { kind: "COMPLETE" }
  | { kind: "EXTRACT_WITH_SURVEY" }
  | { kind: "CREATE_SURVEY" }
  | { kind: "EXTRACT" };

export function decideMineStep(params: {
  ship: Ship;
  meta: MineTaskMeta;
  cooldownRemaining: number;
  hasBestSurvey: boolean;
  canSurveyAtWaypoint: boolean;
  /** Cargo fill fraction at which the miner signals its hauler. Defaults to fleet-config value. */
  handoffThreshold?: number;
}): MineDecision {
  const {
    ship,
    meta,
    cooldownRemaining,
    hasBestSurvey,
    canSurveyAtWaypoint,
    handoffThreshold = DEFAULT_HANDOFF_THRESHOLD,
  } = params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
  }

  const fuelFraction =
    ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (fuelFraction < FUEL_FAIL_THRESHOLD) {
    return { kind: "FAIL_LOW_FUEL", fuelFraction };
  }

  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    return { kind: "TRAVEL", targetWaypoint: meta.targetWaypoint };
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

  if (meta.haulerSymbol) {
    if (meta.waitingForHauler) {
      const cargoHasSpace = ship.cargo.units < ship.cargo.capacity;
      if (meta.haulerSymbol === "PENDING_HAULER" && cargoHasSpace) {
        return { kind: "COMPLETE" };
      }
      return { kind: "WAIT_FOR_HAULER" };
    }

    const cargoFraction =
      ship.cargo.capacity > 0 ? ship.cargo.units / ship.cargo.capacity : 0;
    if (cargoFraction >= handoffThreshold) {
      return { kind: "SET_WAITING_FOR_HAULER" };
    }
  }

  if (meta.contractId && meta.depositSymbol) {
    const heldUnits =
      ship.cargo.inventory.find((item) => item.symbol === meta.depositSymbol)
        ?.units ?? 0;
    if (heldUnits > 0 && ship.cargo.units >= ship.cargo.capacity) {
      return { kind: "COMPLETE" };
    }
  }

  if (ship.cargo.units >= ship.cargo.capacity) {
    if (meta.haulerSymbol) {
      return { kind: "SET_WAITING_FOR_HAULER" };
    }
    return { kind: "COMPLETE" };
  }

  if (!meta.depositSymbol) {
    return { kind: "EXTRACT" };
  }

  if (hasBestSurvey) {
    return { kind: "EXTRACT_WITH_SURVEY" };
  }

  if (canSurveyAtWaypoint) {
    return { kind: "CREATE_SURVEY" };
  }

  return { kind: "EXTRACT" };
}
