import { describe, expect, it } from "vitest";

import { decideSiphonStep } from "@/lib/automation/tasks/siphon-policy";
import type { SiphonTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-GAS",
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

function makeMeta(overrides?: Partial<SiphonTaskMeta>): SiphonTaskMeta {
  return {
    targetWaypoint: "X1-TEST-GAS",
    ...overrides,
  };
}

describe("decideSiphonStep", () => {
  it("waits while in transit", () => {
    const decision = decideSiphonStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-GAS" },
      }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("fails for critically low fuel", () => {
    const decision = decideSiphonStep({
      ship: makeShip({ fuel: { current: 10, capacity: 100 } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "FAIL_LOW_FUEL", fuelFraction: 0.1 });
  });

  it("travels when not at target waypoint", () => {
    const decision = decideSiphonStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta({ targetWaypoint: "X1-TEST-GAS" }),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-GAS" });
  });

  it("ensures orbit at target when docked", () => {
    const decision = decideSiphonStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-GAS" } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-GAS",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("waits while cooldown is active", () => {
    const decision = decideSiphonStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 8,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "WAIT_COOLDOWN" });
  });

  it("completes when cargo is full", () => {
    const decision = decideSiphonStep({
      ship: makeShip({ cargo: { units: 40, capacity: 40, inventory: [] } }),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: true,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("fails when capability guard says ship cannot siphon", () => {
    const decision = decideSiphonStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: false,
    });

    expect(decision).toEqual({ kind: "FAIL_CANNOT_SIPHON" });
  });

  it("siphons when ready and capability is unknown from cache", () => {
    const decision = decideSiphonStep({
      ship: makeShip(),
      meta: makeMeta(),
      cooldownRemaining: 0,
      canSiphonAtWaypoint: null,
    });

    expect(decision).toEqual({ kind: "SIPHON" });
  });
});
