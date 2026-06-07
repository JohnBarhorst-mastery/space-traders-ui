import { describe, expect, it } from "vitest";

import { decidePurchaseStep } from "@/lib/automation/tasks/purchase-policy";
import type { PurchaseTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-A1",
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<PurchaseTaskMeta>): PurchaseTaskMeta {
  return {
    targetShipyard: "X1-TEST-SY",
    shipType: "SHIP_MINING_DRONE",
    ...overrides,
  };
}

describe("decidePurchaseStep", () => {
  it("waits while in transit", () => {
    const decision = decidePurchaseStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta(),
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to target shipyard when away", () => {
    const decision = decidePurchaseStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A1" } }),
      meta: makeMeta({ targetShipyard: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-SY" });
  });

  it("docks at target shipyard when orbiting there", () => {
    const decision = decidePurchaseStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-SY" } }),
      meta: makeMeta({ targetShipyard: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-SY",
      desiredStatus: "DOCKED",
    });
  });

  it("purchases when docked at target shipyard", () => {
    const decision = decidePurchaseStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-SY" } }),
      meta: makeMeta({ targetShipyard: "X1-TEST-SY" }),
    });

    expect(decision).toEqual({ kind: "PURCHASE" });
  });
});
