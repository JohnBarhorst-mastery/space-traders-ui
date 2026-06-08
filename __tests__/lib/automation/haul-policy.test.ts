import { describe, expect, it } from "vitest";

import { decideHaulStep } from "@/lib/automation/tasks/haul-policy";
import type { HaulTaskMeta } from "@/lib/automation/types";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-MINE",
    },
    cargo: {
      units: 0,
      capacity: 100,
      inventory: [],
    },
    ...overrides,
  } as never;
}

function makeMeta(overrides?: Partial<HaulTaskMeta>): HaulTaskMeta {
  return {
    miningWaypoint: "X1-TEST-MINE",
    sellMarket: "X1-TEST-MARKET",
    ...overrides,
  };
}

describe("decideHaulStep", () => {
  it("waits while in transit", () => {
    const decision = decideHaulStep({
      ship: makeShip({ nav: { status: "IN_TRANSIT", waypointSymbol: "X1-TEST-MINE" } }),
      meta: makeMeta(),
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to mining waypoint when pickup phase and away", () => {
    const decision = decideHaulStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A2" } }),
      meta: makeMeta(),
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-MINE" });
  });

  it("ensures orbit at mining waypoint for pickup phase", () => {
    const decision = decideHaulStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MINE" } }),
      meta: makeMeta(),
      waitingProducersCount: 1,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-MINE",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("picks up from miners when at mining waypoint in orbit", () => {
    const decision = decideHaulStep({
      ship: makeShip(),
      meta: makeMeta(),
      waitingProducersCount: 3,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "PICKUP_FROM_MINERS" });
  });

  it("keeps collecting when not full and producers are still waiting", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 90, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 2,
      nonFuelCargoUnits: 90,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "PICKUP_FROM_MINERS" });
  });

  it("travels to sell market when cargo is full", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 100, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 2,
      nonFuelCargoUnits: 100,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-MARKET" });
  });

  it("ensures docked posture at sell market", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MARKET" },
        cargo: { units: 20, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-MARKET",
      desiredStatus: "DOCKED",
    });
  });

  it("refines before sell when configured", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MARKET" },
        cargo: { units: 20, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      refineProduce: "IRON",
    });

    expect(decision).toEqual({ kind: "REFINE", produce: "IRON" });
  });

  it("sells when docked with sellable cargo", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MARKET" },
        cargo: { units: 20, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "SELL" });
  });

  it("completes single-run haul when no cargo remains after collection", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta({ singleRun: true }),
      waitingProducersCount: 0,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: true,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("waits when nothing to sell in non-single-run mode", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      waitingProducersCount: 0,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "WAIT" });
  });
});
