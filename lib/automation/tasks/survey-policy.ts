import type { components } from "@/lib/api/types";
import type { SurveyTaskMeta } from "@/lib/automation/types";

type Ship = components["schemas"]["Ship"];
type DesiredSurveyStatus = Extract<components["schemas"]["ShipNavStatus"], "IN_ORBIT">;

export type SurveyDecision =
  | { kind: "WAIT_IN_TRANSIT" }
  | { kind: "TRAVEL"; targetWaypoint: string }
  | {
      kind: "ENSURE_POSTURE";
      targetWaypoint: string;
      desiredStatus: DesiredSurveyStatus;
    }
  | { kind: "WAIT_COOLDOWN" }
  | { kind: "FAIL_NO_SURVEYOR" }
  | { kind: "FAIL_CANNOT_SURVEY" }
  | { kind: "SURVEY" };

export function decideSurveyStep(params: {
  ship: Ship;
  meta: SurveyTaskMeta;
  cooldownRemaining: number;
  hasSurveyorMount: boolean;
  canSurveyAtWaypoint: boolean | null;
}): SurveyDecision {
  const { ship, meta, cooldownRemaining, hasSurveyorMount, canSurveyAtWaypoint } =
    params;

  if (ship.nav.status === "IN_TRANSIT") {
    return { kind: "WAIT_IN_TRANSIT" };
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

  if (!hasSurveyorMount) {
    return { kind: "FAIL_NO_SURVEYOR" };
  }

  if (canSurveyAtWaypoint === false) {
    return { kind: "FAIL_CANNOT_SURVEY" };
  }

  return { kind: "SURVEY" };
}
