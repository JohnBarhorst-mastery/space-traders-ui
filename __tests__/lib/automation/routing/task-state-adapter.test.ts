import { describe, expect, it } from "vitest";

import { unifiedRouteToTaskRouteState } from "@/lib/automation/routing/task-state-adapter";
import type { Route } from "@/lib/automation/routing";

describe("unifiedRouteToTaskRouteState", () => {
  it("returns null for BLOCKED routes", () => {
    const blocked: Route = { kind: "BLOCKED", reason: "test" };
    const result = unifiedRouteToTaskRouteState({
      route: blocked,
      destinationWaypoint: "X1-DEST",
      fuelAtPlanTime: 100,
    });
    expect(result).toBeNull();
  });

  it("preserves ordered legs with waypoint + flight mode + leg type", () => {
    const route: Route = {
      kind: "ROUTE",
      legs: [
        {
          fromSymbol: "X1-A",
          toSymbol: "X1-FUEL",
          legType: "REFUEL_STOP",
          flightMode: "CRUISE",
          fuelCost: 3,
          travelSeconds: 20,
          fuelSourceTier: "CONFIRMED",
        },
        {
          fromSymbol: "X1-FUEL",
          toSymbol: "X1-DEST",
          legType: "NAVIGATE",
          flightMode: "CRUISE",
          fuelCost: 7,
          travelSeconds: 30,
        },
      ],
      totalSeconds: 50,
      totalFuel: 10,
      dominantMode: "CRUISE",
      usedDriftLegs: 0,
    };

    const result = unifiedRouteToTaskRouteState({
      route,
      destinationWaypoint: "X1-DEST",
      fuelAtPlanTime: 50,
    });

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.destinationWaypoint).toBe("X1-DEST");
    expect(result.legIndex).toBe(0);
    expect(result.fuelAtPlanTime).toBe(50);
    expect(result.legs).toEqual([
      {
        waypointSymbol: "X1-FUEL",
        flightMode: "CRUISE",
        legType: "REFUEL_STOP",
        fuelCost: 3,
      },
      {
        waypointSymbol: "X1-DEST",
        flightMode: "CRUISE",
        legType: "NAVIGATE",
        fuelCost: 7,
      },
    ]);
  });

  it("handles zero-leg routes (origin === destination)", () => {
    const route: Route = {
      kind: "ROUTE",
      legs: [],
      totalSeconds: 0,
      totalFuel: 0,
      dominantMode: "CRUISE",
      usedDriftLegs: 0,
    };

    const result = unifiedRouteToTaskRouteState({
      route,
      destinationWaypoint: "X1-SAME",
      fuelAtPlanTime: 100,
    });

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.legs).toEqual([]);
    expect(result.destinationWaypoint).toBe("X1-SAME");
  });

  it("carries DRIFT flight mode through when the planner had to fall back", () => {
    const route: Route = {
      kind: "ROUTE",
      legs: [
        {
          fromSymbol: "X1-A",
          toSymbol: "X1-B",
          legType: "NAVIGATE",
          flightMode: "DRIFT",
          fuelCost: 1,
          travelSeconds: 250,
        },
      ],
      totalSeconds: 250,
      totalFuel: 1,
      dominantMode: "DRIFT",
      usedDriftLegs: 1,
    };

    const result = unifiedRouteToTaskRouteState({
      route,
      destinationWaypoint: "X1-B",
      fuelAtPlanTime: 5,
    });

    expect(result).not.toBeNull();
    if (!result) return;
    expect(result.legs[0].flightMode).toBe("DRIFT");
    // fuelAtPlanTime is preserved so `decideRouteStep`'s stale-DRIFT-replan
    // check has the info it needs when the ship refuels mid-route.
    expect(result.fuelAtPlanTime).toBe(5);
  });
});
