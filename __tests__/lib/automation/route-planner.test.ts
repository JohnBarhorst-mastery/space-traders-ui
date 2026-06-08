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

  it("falls back to direct drift when cruise is not reachable", () => {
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
