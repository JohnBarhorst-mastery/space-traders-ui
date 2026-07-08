import { describe, expect, it } from "vitest";

import { planSameSystemRoute } from "@/lib/automation/navigation/route-planner";

function makeWaypoint(symbol: string, x: number, y: number) {
  return {
    symbol,
    x,
    y,
  } as never;
}

describe("planSameSystemRoute", () => {
  it("plans a direct leg when destination is reachable", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 15,
      shipFuelCapacity: 20,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: [],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
      {
        waypointSymbol: "X1-TEST-B",
        flightMode: "CRUISE",
        legType: "NAVIGATE",
      },
    ]);
    expect(result.routeState.destinationWaypoint).toBe("X1-TEST-B");
    expect(result.routeState.legIndex).toBe(0);
  });

  it("falls back to drift for direct leg when needed", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 2,
      shipFuelCapacity: 20,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: [],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
      {
        waypointSymbol: "X1-TEST-B",
        flightMode: "DRIFT",
        legType: "NAVIGATE",
      },
    ]);
  });

  it("prefers a refuel-stop CRUISE route over direct DRIFT when a fuel stop is reachable", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 3,
      shipFuelCapacity: 12,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-FUEL", 3, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: ["X1-TEST-FUEL"],
    });

    // Fuel source at (3,0) is reachable in CRUISE (cost 3 ≤ 3 units).
    // From there with a full tank (12) the destination at (10,0) costs 7 — also affordable.
    // DRIFT direct (cost 1) is NOT chosen because refuel + CRUISE is available.
    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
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
    ]);
  });

  it("plans in-place refuel stop when already at fuel source", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-FUEL",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 0,
      shipFuelCapacity: 12,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-FUEL", 3, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: ["X1-TEST-FUEL"],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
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
    ]);
  });

  it("allows capacity-0 ships to drift with zero fuel", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 0,
      shipFuelCapacity: 0,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: ["X1-TEST-A"],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
      {
        waypointSymbol: "X1-TEST-B",
        flightMode: "DRIFT",
        legType: "NAVIGATE",
      },
    ]);
  });

  it("approaches a distant fuel stop via DRIFT then CRUISEs onward (better than direct DRIFT)", () => {
    // Direct CRUISE (0→10) costs 10 — exceeds fuel=2.
    // Fuel stop at (30,0) is unreachable in CRUISE but reachable in DRIFT (cost 1).
    // After refuel the full tank (20) easily covers the 20-unit onward leg in CRUISE.
    // Routing via the fuel stop is preferred over drifting directly to the destination.
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 2,
      shipFuelCapacity: 20,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-FUEL", 30, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: ["X1-TEST-FUEL"],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
      {
        waypointSymbol: "X1-TEST-FUEL",
        flightMode: "DRIFT",
        legType: "REFUEL_STOP",
      },
      {
        waypointSymbol: "X1-TEST-B",
        flightMode: "CRUISE",
        legType: "NAVIGATE",
      },
    ]);
  });

  it("uses direct DRIFT as last resort when no fuel stops exist and CRUISE is unaffordable", () => {
    // No fuel sources available. Direct CRUISE (cost 10) > fuel (2). Only option is DRIFT.
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 2,
      shipFuelCapacity: 20,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 10, 0)],
      fuelSourceWaypointSymbols: [],
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;

    expect(result.routeState.legs).toEqual([
      {
        waypointSymbol: "X1-TEST-B",
        flightMode: "DRIFT",
        legType: "NAVIGATE",
      },
    ]);
  });

  it("returns blocked when no direct or refuel route exists", () => {
    const result = planSameSystemRoute({
      shipWaypointSymbol: "X1-TEST-A",
      shipFlightMode: "CRUISE",
      shipFuelCurrent: 0,
      shipFuelCapacity: 10,
      destinationWaypoint: "X1-TEST-B",
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-FUEL", 30, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceWaypointSymbols: ["X1-TEST-FUEL"],
    });

    expect(result.kind).toBe("BLOCKED");
    if (result.kind !== "BLOCKED") return;

    expect(result.reason).toContain("insufficient fuel");
  });
});
