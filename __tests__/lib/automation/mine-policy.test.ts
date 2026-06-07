import { describe, expect, it } from "vitest";

import { decideMineStep } from "@/lib/automation/tasks/mine-policy";
import type { MineTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-A1",
    },
    fuel: {
      current: 20,
      capacity: 100,
    },
    cargo: {
      units: 0,
      capacity: 40,
      inventory: [],
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<MineTaskMeta>): MineTaskMeta {
  return {
    targetWaypoint: "X1-TEST-A1",
    ...overrides,
  };
}

describe("decideMineStep", () => {
  it("waits while in transit", () => {
    const decision = decideMineStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("fails for critically low fuel", () => {
    const decision = decideMineStep({
      ship: makeShip({ fuel: { current: 10, capacity: 100 } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "FAIL_LOW_FUEL", fuelFraction: 0.1 });
  });

  it("travels to target waypoint when not present", () => {
    const decision = decideMineStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A2" } }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-A1" }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-A1" });
  });

  it("ensures orbit at target when docked", () => {
    const decision = decideMineStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-A1" } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-A1",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("waits during cooldown", () => {
    const decision = decideMineStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 12,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "WAIT_COOLDOWN" });
  });

  it("marks waiting for hauler when handoff threshold reached", () => {
    const decision = decideMineStep({
      ship: makeShip({ cargo: { units: 37, capacity: 40, inventory: [] } }),
      meta: makeMeta({ haulerSymbol: "H-1", waitingForHauler: false }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "SET_WAITING_FOR_HAULER" });
  });

  it("waits for hauler when already in waiting mode", () => {
    const decision = decideMineStep({
      ship: makeShip({ cargo: { units: 40, capacity: 40, inventory: [] } }),
      meta: makeMeta({ haulerSymbol: "H-1", waitingForHauler: true }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "WAIT_FOR_HAULER" });
  });

  it("completes pending-hauler mode once cargo has space", () => {
    const decision = decideMineStep({
      ship: makeShip({ cargo: { units: 20, capacity: 40, inventory: [] } }),
      meta: makeMeta({
        haulerSymbol: "PENDING_HAULER",
        waitingForHauler: true,
      }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("completes when contract target cargo reaches full hold", () => {
    const decision = decideMineStep({
      ship: makeShip({
        cargo: {
          units: 40,
          capacity: 40,
          inventory: [{ symbol: "IRON_ORE", units: 15 }],
        },
      }),
      meta: makeMeta({ contractId: "C-1", depositSymbol: "IRON_ORE" }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("extracts with survey when a matching survey exists", () => {
    const decision = decideMineStep({
      ship: makeShip(),
      meta: makeMeta({ depositSymbol: "IRON_ORE" }),
      cooldownRemaining: 0,
      hasBestSurvey: true,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "EXTRACT_WITH_SURVEY" });
  });

  it("creates survey when no matching survey exists but ship can survey", () => {
    const decision = decideMineStep({
      ship: makeShip(),
      meta: makeMeta({ depositSymbol: "IRON_ORE" }),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "CREATE_SURVEY" });
  });

  it("falls back to plain extract when no deposit target", () => {
    const decision = decideMineStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      hasBestSurvey: false,
      canSurveyAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "EXTRACT" });
  });
});
