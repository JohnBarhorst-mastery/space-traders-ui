import { describe, expect, it } from "vitest";

import { decideRepairStep } from "@/lib/automation/tasks/repair-policy";
import type { RepairTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-A1",
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<RepairTaskMeta>): RepairTaskMeta {
  return {
    targetWaypoint: "X1-TEST-SY",
    ...overrides,
  };
}

describe("decideRepairStep", () => {
  it("waits while in transit", () => {
    const decision = decideRepairStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta(),
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to target waypoint when away", () => {
    const decision = decideRepairStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A1" } }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-SY" });
  });

  it("docks at target waypoint when orbiting there", () => {
    const decision = decideRepairStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-SY" } }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-SY",
      desiredStatus: "DOCKED",
    });
  });

  it("repairs when docked at target waypoint", () => {
    const decision = decideRepairStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-SY" } }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({ kind: "REPAIR" });
  });
});
