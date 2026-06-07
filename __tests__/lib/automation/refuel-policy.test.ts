import { describe, expect, it } from "vitest";

import { decideRefuelStep } from "@/lib/automation/tasks/refuel-policy";

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    nav: {
      status: "IN_ORBIT",
      waypointSymbol: "X1-TEST-A1",
      flightMode: "CRUISE",
    },
    fuel: {
      current: 20,
    },
    ...overrides,
  } as never;
}

describe("decideRefuelStep", () => {
  it("waits in transit", () => {
    const decision = decideRefuelStep({
      ship: makeShip({
        nav: {
          status: "IN_TRANSIT",
          waypointSymbol: "X1-TEST-A1",
          flightMode: "CRUISE",
        },
      }),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 10,
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("orbits before travel when docked away from target", () => {
    const decision = decideRefuelStep({
      ship: makeShip({
        nav: {
          status: "DOCKED",
          waypointSymbol: "X1-TEST-A1",
          flightMode: "CRUISE",
        },
      }),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 10,
    });

    expect(decision).toEqual({
      kind: "ORBIT_TO_TRAVEL",
      targetWaypoint: "X1-TEST-A2",
    });
  });

  it("switches to drift when current mode cannot reach target", () => {
    const decision = decideRefuelStep({
      ship: makeShip({
        nav: {
          status: "IN_ORBIT",
          waypointSymbol: "X1-TEST-A1",
          flightMode: "CRUISE",
        },
        fuel: {
          current: 5,
        },
      }),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 10,
    });

    expect(decision).toEqual({
      kind: "SET_DRIFT_FOR_RANGE",
      targetWaypoint: "X1-TEST-A2",
    });
  });

  it("navigates when travel is possible", () => {
    const decision = decideRefuelStep({
      ship: makeShip(),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 8,
    });

    expect(decision).toEqual({
      kind: "NAVIGATE",
      targetWaypoint: "X1-TEST-A2",
    });
  });

  it("docks at target when orbiting", () => {
    const decision = decideRefuelStep({
      ship: makeShip({
        nav: {
          status: "IN_ORBIT",
          waypointSymbol: "X1-TEST-A2",
          flightMode: "CRUISE",
        },
      }),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 0,
    });

    expect(decision).toEqual({
      kind: "DOCK_AT_TARGET",
      targetWaypoint: "X1-TEST-A2",
    });
  });

  it("refuels when already docked at target", () => {
    const decision = decideRefuelStep({
      ship: makeShip({
        nav: {
          status: "DOCKED",
          waypointSymbol: "X1-TEST-A2",
          flightMode: "CRUISE",
        },
      }),
      targetWaypoint: "X1-TEST-A2",
      fuelNeededInCurrentMode: 0,
    });

    expect(decision).toEqual({
      kind: "REFUEL",
      targetWaypoint: "X1-TEST-A2",
    });
  });
});
