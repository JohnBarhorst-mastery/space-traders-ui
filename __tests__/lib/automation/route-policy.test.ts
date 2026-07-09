import { describe, expect, it } from "vitest";

import {
  computeNextReplanAttempts,
  decideRouteStep,
  isSameStateReplan,
} from "@/lib/automation/navigation/route-policy";

describe("decideRouteStep", () => {
  it("waits while in transit", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_TRANSIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
    });

    expect(decision).toEqual({ kind: "WAIT_IN_TRANSIT" });
  });

  it("requests planning when no route state exists", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
    });

    expect(decision).toEqual({
      kind: "PLAN_ROUTE",
      destinationWaypoint: "X1-TEST-B",
    });
  });

  it("arrives immediately when already at destination", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-B",
      shipNavStatus: "DOCKED",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
    });

    expect(decision).toEqual({ kind: "ARRIVED", atDestination: true, nextLegIndex: null });
  });

  it("undocks before navigation when docked away from leg target", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "DOCKED",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-A",
      desiredStatus: "IN_ORBIT",
    });
  });

  it("sets flight mode when current mode differs from leg", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "SET_FLIGHT_MODE", flightMode: "DRIFT" });
  });

  it("navigates when posture and mode already match", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "NAVIGATE", waypointSymbol: "X1-TEST-B" });
  });

  it("requires dock posture at refuel-stop waypoint", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-FUEL",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 1,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-FUEL",
            flightMode: "CRUISE",
            legType: "REFUEL_STOP",
          },
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-FUEL",
      desiredStatus: "DOCKED",
    });
  });

  it("requests refuel while docked at refuel stop and not full", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-FUEL",
      shipNavStatus: "DOCKED",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 5,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-FUEL",
            flightMode: "CRUISE",
            legType: "REFUEL_STOP",
          },
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "REFUEL", waypointSymbol: "X1-TEST-FUEL" });
  });

  it("replans after refuel stop is complete (partial-refuel + fresh-graph defense)", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-FUEL",
      shipNavStatus: "DOCKED",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 10,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-FUEL",
            flightMode: "CRUISE",
            legType: "REFUEL_STOP",
          },
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    // After a refuel stop we always re-plan the remainder — cheap Dijkstra
    // call, and it protects against partial-refuel scenarios where the
    // pre-computed downstream legs assume a full tank we didn't get.
    expect(decision).toEqual({
      kind: "PLAN_ROUTE",
      destinationWaypoint: "X1-TEST-B",
    });
  });

  // Honest-fuel: leg 0 may be a REFUEL_STOP at the ship's current waypoint
  // (the "refuel-at-origin" synthetic leg produced by the planner when the
  // ship starts on a fuel source with less than a full tank). This exercises
  // exactly the same execution branches as an intermediate REFUEL_STOP the
  // ship happens to have arrived at, but calling it out with a dedicated
  // test documents the intended flow. See planner.test.ts "honest origin
  // fuel" suite and .opencode/plans/honest-fuel-planner.md.
  it("orbit → dock when leg 0 is REFUEL_STOP at the ship's own waypoint (origin refuel)", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-ORIGIN",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 452,
      shipFuelCapacity: 800,
      destinationWaypoint: "X1-TEST-DEST",
      routeState: {
        destinationWaypoint: "X1-TEST-DEST",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 452,
        originWaypoint: "X1-TEST-ORIGIN",
        legs: [
          {
            waypointSymbol: "X1-TEST-ORIGIN",
            flightMode: "CRUISE",
            legType: "REFUEL_STOP",
            fuelCost: 0,
          },
          {
            waypointSymbol: "X1-TEST-DEST",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
            fuelCost: 496,
          },
        ],
      },
    });

    expect(decision).toEqual({
      kind: "ENSURE_POSTURE",
      targetWaypoint: "X1-TEST-ORIGIN",
      desiredStatus: "DOCKED",
    });
  });

  it("docked → refuel when leg 0 is REFUEL_STOP at origin and tank is not full", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-ORIGIN",
      shipNavStatus: "DOCKED",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 452,
      shipFuelCapacity: 800,
      destinationWaypoint: "X1-TEST-DEST",
      routeState: {
        destinationWaypoint: "X1-TEST-DEST",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 452,
        originWaypoint: "X1-TEST-ORIGIN",
        legs: [
          {
            waypointSymbol: "X1-TEST-ORIGIN",
            flightMode: "CRUISE",
            legType: "REFUEL_STOP",
            fuelCost: 0,
          },
          {
            waypointSymbol: "X1-TEST-DEST",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
            fuelCost: 496,
          },
        ],
      },
    });

    expect(decision).toEqual({
      kind: "REFUEL",
      waypointSymbol: "X1-TEST-ORIGIN",
    });
  });

  it("replans a DRIFT route when ship has more fuel than at plan time", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 50,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 2,
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "PLAN_ROUTE", destinationWaypoint: "X1-TEST-B" });
  });

  it("does not replan a DRIFT route when fuel is unchanged since plan time", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 2,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 2,
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    // Fuel hasn't improved — proceed with the planned DRIFT (set the mode).
    expect(decision).toEqual({ kind: "SET_FLIGHT_MODE", flightMode: "DRIFT" });
  });

  it("does not replan a DRIFT route when fuelAtPlanTime is absent (legacy route state)", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 500,
      shipFuelCapacity: 600,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        // fuelAtPlanTime absent — old route stored in DB before this feature
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    // No fuelAtPlanTime means we can't tell if fuel has changed — don't replan.
    expect(decision).toEqual({ kind: "SET_FLIGHT_MODE", flightMode: "DRIFT" });
  });

  it("marks destination arrival on navigate leg", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-B",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 10,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "ARRIVED", atDestination: true, nextLegIndex: null });
  });

  // ─── Plan-vs-execute reconciliation guards ──────────────────────────────

  it("replans when the current leg is no longer affordable (preflight fuel guard)", () => {
    // Plan called for a CRUISE leg costing 50 fuel; by execution time
    // the ship has only 30. Should replan so a refuel stop can be inserted
    // (or the mode downgraded) instead of firing a doomed /navigate.
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 30,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 100,
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
            fuelCost: 50,
          },
        ],
      },
    });

    expect(decision).toEqual({
      kind: "PLAN_ROUTE",
      destinationWaypoint: "X1-TEST-B",
    });
  });

  it("proceeds when the current leg is still affordable", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 60,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        fuelAtPlanTime: 100,
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
            fuelCost: 50,
          },
        ],
      },
    });

    expect(decision).toEqual({ kind: "NAVIGATE", waypointSymbol: "X1-TEST-B" });
  });

  it("falls through to existing behavior when leg fuelCost is undefined (legacy route state)", () => {
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 1,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "CRUISE",
            legType: "NAVIGATE",
            // no fuelCost — pre-existing route state from before this feature
          },
        ],
      },
    });

    // We can't verify affordability without fuelCost — proceed with the
    // plan as-is (matches prior behavior; 4203 diagnostic log will trigger
    // if it fails at the API).
    expect(decision).toEqual({ kind: "NAVIGATE", waypointSymbol: "X1-TEST-B" });
  });

  it("fails blocked when ship is out of fuel at a non-destination waypoint", () => {
    // Ship has 0 fuel — can't even DRIFT. Surface the truly-stuck state
    // instead of looping on guaranteed 4203s.
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 0,
      shipFuelCapacity: 100,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
            fuelCost: 1,
          },
        ],
      },
    });

    expect(decision.kind).toBe("FAIL_BLOCKED");
    if (decision.kind === "FAIL_BLOCKED") {
      expect(decision.reason).toContain("out of fuel");
    }
  });

  it("does not fail-blocked a zero-fuel probe (capacity 0)", () => {
    // Solar-powered probes have capacity 0 and current 0. DRIFT costs 1
    // fuel in the game but capacity-0 ships are game-mechanic exceptions —
    // no fuel is consumed. The truly-stuck guard should skip them.
    const decision = decideRouteStep({
      shipWaypointSymbol: "X1-TEST-A",
      shipNavStatus: "IN_ORBIT",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 0,
      shipFuelCapacity: 0,
      destinationWaypoint: "X1-TEST-B",
      routeState: {
        destinationWaypoint: "X1-TEST-B",
        legIndex: 0,
        plannedAt: Date.now(),
        legs: [
          {
            waypointSymbol: "X1-TEST-B",
            flightMode: "DRIFT",
            legType: "NAVIGATE",
            fuelCost: 1,
          },
        ],
      },
    });

    // Probe should proceed to SET_FLIGHT_MODE or NAVIGATE, not FAIL_BLOCKED.
    expect(decision.kind).not.toBe("FAIL_BLOCKED");
  });
});

describe("isSameStateReplan", () => {
  it("returns false when there is no previous route state (first plan)", () => {
    expect(
      isSameStateReplan({
        previousRouteState: undefined,
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 100,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(false);
  });

  it("returns false when the destination has changed since last plan", () => {
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          originWaypoint: "X1-TEST-A",
          fuelAtPlanTime: 100,
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 100,
        destinationWaypoint: "X1-TEST-C",
      })
    ).toBe(false);
  });

  it("returns false when the ship has moved to a different waypoint", () => {
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          originWaypoint: "X1-TEST-A",
          fuelAtPlanTime: 100,
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-FUEL",
        currentFuel: 100,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(false);
  });

  it("returns false when fuel changed (refueled or spent)", () => {
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          originWaypoint: "X1-TEST-A",
          fuelAtPlanTime: 100,
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 246,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(false);
  });

  it("returns true when destination + origin + fuel all match previous plan", () => {
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          originWaypoint: "X1-TEST-A",
          fuelAtPlanTime: 246,
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 246,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(true);
  });

  it("returns false when previous route state is a legacy record without originWaypoint", () => {
    // A legacy TaskRouteState (from before this feature) won't have
    // originWaypoint. We can't decide whether the ship moved — err on the
    // side of resetting the counter so we don't unfairly penalise mid-flight
    // routes that predate the replan-loop guard.
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          fuelAtPlanTime: 246,
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 246,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(false);
  });

  it("returns false when previous route state is missing fuelAtPlanTime", () => {
    expect(
      isSameStateReplan({
        previousRouteState: {
          destinationWaypoint: "X1-TEST-B",
          originWaypoint: "X1-TEST-A",
          legs: [],
          legIndex: 0,
          plannedAt: Date.now(),
        },
        currentOriginWaypoint: "X1-TEST-A",
        currentFuel: 246,
        destinationWaypoint: "X1-TEST-B",
      })
    ).toBe(false);
  });
});

describe("computeNextReplanAttempts", () => {
  it("returns 1 on the first plan (no previous attempts)", () => {
    expect(computeNextReplanAttempts(undefined, false)).toBe(1);
  });

  it("returns 1 on the first plan even if isSameState=true (nothing to bump from)", () => {
    expect(computeNextReplanAttempts(undefined, true)).toBe(1);
  });

  it("resets to 1 when the new plan is not a same-state replan", () => {
    expect(computeNextReplanAttempts(4, false)).toBe(1);
  });

  it("increments when the new plan is a same-state replan", () => {
    expect(computeNextReplanAttempts(1, true)).toBe(2);
    expect(computeNextReplanAttempts(4, true)).toBe(5);
    expect(computeNextReplanAttempts(10, true)).toBe(11);
  });
});
