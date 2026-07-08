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

  it("advances to next leg after refuel stop is complete", () => {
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

    expect(decision).toEqual({
      kind: "ARRIVED",
      atDestination: false,
      nextLegIndex: 1,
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
});
