import { describe, expect, it } from "vitest";

import { decideRouteStep } from "@/lib/automation/navigation/route-policy";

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
