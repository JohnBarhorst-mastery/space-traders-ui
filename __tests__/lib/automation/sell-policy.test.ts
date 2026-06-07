import { describe, expect, it } from "vitest";

import { decideSellStep } from "@/lib/automation/tasks/sell-policy";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      waypointSymbol: "X1-TEST-A1",
      status: "IN_ORBIT",
    },
    cargo: {
      inventory: [],
    },
    ...overrides,
  } as never;
}

describe("decideSellStep", () => {
  it("waits while in transit", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "IN_TRANSIT",
        },
      }),
      targetMarket: "X1-TEST-A2",
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("travels when not at target market", () => {
    const decision = decideSellStep({
      ship: makeShip(),
      targetMarket: "X1-TEST-A2",
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "TRAVEL",
      targetWaypoint: "X1-TEST-A2",
    });
  });

  it("docks when at target but not docked", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "IN_ORBIT",
        },
      }),
      targetMarket: "X1-TEST-A1",
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-A1",
      desiredStatus: "DOCKED",
    });
  });

  it("refines first when refine produce is available", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "DOCKED",
        },
      }),
      targetMarket: "X1-TEST-A1",
      refineProduce: "IRON",
    });

    expect(decision).toEqual({
      kind: "REFINE",
      produce: "IRON",
    });
  });

  it("sells first matching trade symbol when constrained", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "DOCKED",
        },
        cargo: {
          inventory: [
            { symbol: "IRON_ORE", units: 14 },
            { symbol: "COPPER_ORE", units: 9 },
          ],
        },
      }),
      targetMarket: "X1-TEST-A1",
      tradeSymbols: ["COPPER_ORE"],
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "SELL",
      tradeSymbol: "COPPER_ORE",
      units: 9,
    });
  });

  it("excludes fuel when unconstrained", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "DOCKED",
        },
        cargo: {
          inventory: [
            { symbol: "FUEL", units: 20 },
            { symbol: "IRON_ORE", units: 5 },
          ],
        },
      }),
      targetMarket: "X1-TEST-A1",
      refineProduce: null,
    });

    expect(decision).toEqual({
      kind: "SELL",
      tradeSymbol: "IRON_ORE",
      units: 5,
    });
  });

  it("completes when no sellable cargo remains", () => {
    const decision = decideSellStep({
      ship: makeShip({
        nav: {
          waypointSymbol: "X1-TEST-A1",
          status: "DOCKED",
        },
        cargo: {
          inventory: [{ symbol: "FUEL", units: 50 }],
        },
      }),
      targetMarket: "X1-TEST-A1",
      refineProduce: null,
    });

    expect(decision).toEqual({ kind: "COMPLETE" });
  });
});
