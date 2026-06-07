import { describe, expect, it } from "vitest";

import { decideSurveyStep } from "@/lib/automation/tasks/survey-policy";
import type { SurveyTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-AST",
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<SurveyTaskMeta>): SurveyTaskMeta {
  return {
    targetWaypoint: "X1-TEST-AST",
    ...overrides,
  };
}

describe("decideSurveyStep", () => {
  it("waits while in transit", () => {
    const decision = decideSurveyStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-AST" },
      }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to target waypoint when not present", () => {
    const decision = decideSurveyStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-AST" }),
      cooldownRemaining: 0,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-AST" });
  });

  it("ensures orbit at target when docked", () => {
    const decision = decideSurveyStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-AST" } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-AST",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("waits while cooldown is active", () => {
    const decision = decideSurveyStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 7,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "WAIT_COOLDOWN" });
  });

  it("fails when ship has no surveyor mount", () => {
    const decision = decideSurveyStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasSurveyorMount: false,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "FAIL_NO_SURVEYOR" });
  });

  it("fails when current waypoint cannot be surveyed", () => {
    const decision = decideSurveyStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "FAIL_CANNOT_SURVEY" });
  });

  it("surveys when ready and cache capability is unknown", () => {
    const decision = decideSurveyStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasSurveyorMount: true,
      canSurveyAtWaypoint: null,
    });

    expect(decision).toEqual({ kind: "SURVEY" });
  });
});
