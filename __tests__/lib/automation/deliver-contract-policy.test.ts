import { describe, expect, it } from "vitest";

import { decideDeliverContractStep } from "@/lib/automation/tasks/deliver-contract-policy";
import type { DeliverContractMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "DOCKED",
      waypointSymbol: "X1-TEST-MARKET",
    },
    cargo: {
      inventory: [],
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<DeliverContractMeta>): DeliverContractMeta {
  return {
    contractId: "CONTRACT-1",
    tradeSymbol: "IRON_ORE",
    destinationWaypoint: "X1-TEST-MARKET",
    requiredUnitsSnapshot: 40,
    ...overrides,
  };
}

describe("decideDeliverContractStep", () => {
  it("waits while in transit", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-MARKET" },
      }),
      meta: makeMeta(),
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to destination when away", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A1" },
      }),
      meta: makeMeta({ destinationWaypoint: "X1-TEST-MARKET" }),
    });

    expect(decision).toEqual({
      kind: "TRAVEL",
      targetWaypoint: "X1-TEST-MARKET",
    });
  });

  it("docks when at destination but not docked", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MARKET" },
      }),
      meta: makeMeta(),
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-MARKET",
      desiredStatus: "DOCKED",
    });
  });

  it("fails when no matching cargo exists", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        cargo: {
          inventory: [{ symbol: "COPPER_ORE", units: 12 }],
        },
      }),
      meta: makeMeta({ tradeSymbol: "IRON_ORE" }),
    });

    expect(decision).toEqual({ kind: "FAIL_NO_CARGO" });
  });

  it("fails when matching cargo has zero units", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        cargo: {
          inventory: [{ symbol: "IRON_ORE", units: 0 }],
        },
      }),
      meta: makeMeta({ tradeSymbol: "IRON_ORE" }),
    });

    expect(decision).toEqual({ kind: "FAIL_NO_CARGO" });
  });

  it("delivers all matching held units when ready", () => {
    const decision = decideDeliverContractStep({
      ship: makeShip({
        cargo: {
          inventory: [{ symbol: "IRON_ORE", units: 19 }],
        },
      }),
      meta: makeMeta({ tradeSymbol: "IRON_ORE" }),
    });

    expect(decision).toEqual({ kind: "DELIVER", units: 19 });
  });
});
