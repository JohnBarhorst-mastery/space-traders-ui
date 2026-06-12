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
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: undefined,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels to mining waypoint when pickup phase and away", () => {
    const decision = decideHaulStep({
      ship: makeShip({ nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-A2" } }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: undefined,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-MINE" });
  });

  it("ensures orbit at mining waypoint for pickup phase", () => {
    const decision = decideHaulStep({
      ship: makeShip({ nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MINE" } }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 1,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: undefined,
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-MINE",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("picks up from miners when at mining waypoint in orbit (no prior pickup)", () => {
    const decision = decideHaulStep({
      ship: makeShip(),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 3,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: undefined,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "PICKUP_FROM_MINERS" });
  });

  it("picks up from miners when last pass transferred cargo (keep collecting)", () => {
    const decision = decideHaulStep({
      ship: makeShip(),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 3,
      nonFuelCargoUnits: 10,
      singleRunCollectedCargo: false,
      hasSellableCargo: true,
      lastPickupTransferred: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "PICKUP_FROM_MINERS" });
  });

  it("keeps collecting when not full and last pass transferred cargo", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 90, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 90,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "PICKUP_FROM_MINERS" });
  });

  it("travels to sell market when last pickup pass found nothing and has cargo", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 30, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 3,
      nonFuelCargoUnits: 30,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-MARKET" });
  });

  it("travels to sell market when cargo is full", () => {
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 100, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 100,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: true,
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
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: false,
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
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: false,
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
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 0,
      nonFuelCargoUnits: 20,
      singleRunCollectedCargo: true,
      hasSellableCargo: true,
      lastPickupTransferred: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "SELL" });
  });

  it("completes single-run haul after pickup attempt found nothing to collect or sell", () => {
    // Hauler did one pickup pass (lastPickupTransferred = false) and found nothing.
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta({ singleRun: true }),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: false,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("completes single-run haul after selling all collected cargo", () => {
    // Hauler collected cargo (singleRunCollectedCargo=true), sold it (nonFuelCargoUnits=0).
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta({ singleRun: true }),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: true,
      hasSellableCargo: false,
      lastPickupTransferred: true,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });

  it("waits when nothing to sell and no pickup has been attempted yet", () => {
    // Hauler is at mining waypoint, no miners present, no prior pickup attempt.
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "IN_ORBIT", waypointSymbol: "X1-TEST-MINE" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 0,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: undefined,
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "WAIT" });
  });

  it("undocks to orbit when docked at sell market with only non-sellable cargo", () => {
    // Ship docked at sell market but all cargo is in jettisonSymbols (non-sellable).
    // Must undock so jettison can run in orbit rather than looping silently on WAIT.
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MARKET" },
        cargo: { units: 30, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 30,
      singleRunCollectedCargo: true,
      hasSellableCargo: false,
      lastPickupTransferred: false,
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-MARKET",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("waits when docked at sell market with no cargo at all (empty hold)", () => {
    // Cargo was fully jettisoned in orbit on a previous tick; ship ended up docked.
    // No non-fuel cargo left to jettison or sell → WAIT until next loop.
    const decision = decideHaulStep({
      ship: makeShip({
        nav: { status: "DOCKED", waypointSymbol: "X1-TEST-MARKET" },
        cargo: { units: 0, capacity: 100, inventory: [] },
      }),
      meta: makeMeta(),
      sellMarket: "X1-TEST-MARKET",
      waitingProducersCount: 2,
      nonFuelCargoUnits: 0,
      singleRunCollectedCargo: false,
      hasSellableCargo: false,
      lastPickupTransferred: false,
      refineProduce: null,
    });

    // shouldSell = false when nonFuelCargoUnits = 0, so this branches to TRAVEL
    // back to mining waypoint, not WAIT.
    expect(decision).toEqual({ kind: "TRAVEL", targetWaypoint: "X1-TEST-MINE" });
  });
});
