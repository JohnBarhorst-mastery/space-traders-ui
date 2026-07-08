import { describe, expect, it, beforeEach } from "vitest";

import {
  __resetRouteCacheForTests,
  evaluateRoundTrip,
  refuelPlan,
} from "@/lib/automation/routing";
import type { FuelSourceTier, SystemGraph, Waypoint } from "@/lib/automation/routing";

function makeWaypoint(symbol: string, x: number, y: number): Waypoint {
  return {
    symbol,
    systemSymbol: "X1-TEST",
    type: "PLANET",
    x,
    y,
    orbitals: [],
    traits: [],
    faction: undefined,
    isUnderConstruction: false,
  } as unknown as Waypoint;
}

function makeGraph(params: {
  waypoints: Waypoint[];
  fuelSourceTiers?: Record<string, FuelSourceTier>;
}): SystemGraph {
  const wpMap = new Map<string, Waypoint>();
  for (const wp of params.waypoints) wpMap.set(wp.symbol, wp);

  const fuelSources = new Map<string, FuelSourceTier>();
  for (const wp of params.waypoints) {
    fuelSources.set(wp.symbol, params.fuelSourceTiers?.[wp.symbol] ?? "UNKNOWN");
  }

  return {
    systemSymbol: "X1-TEST",
    resetDate: new Date("2026-01-01T00:00:00.000Z"),
    waypoints: wpMap,
    fuelSources,
    hash: "test-hash-" + params.waypoints.map((w) => w.symbol).join(","),
  };
}

describe("evaluateRoundTrip", () => {
  beforeEach(() => __resetRouteCacheForTests());

  it("returns viable with zero DRIFT legs when the round trip is straightforward", () => {
    // Ship at ORIGIN. Buy market and sell market are both close, no fuel
    // stops needed. Full tank covers all three legs.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-ORIGIN", 0, 0),
        makeWaypoint("X1-TEST-BUY", 5, 0),
        makeWaypoint("X1-TEST-SELL", 10, 0),
      ],
    });

    const assessment = evaluateRoundTrip({
      ship: {
        originSymbol: "X1-TEST-ORIGIN",
        fuelCurrent: 40,
        fuelCapacity: 40,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      buyWaypoint: "X1-TEST-BUY",
      sellWaypoint: "X1-TEST-SELL",
      graph,
    });

    expect(assessment.viable).toBe(true);
    expect(assessment.usedDriftLegs).toBe(0);
    expect(assessment.dominantMode).toBe("CRUISE");
    expect(assessment.totalFuelUnits).toBeGreaterThan(0);
  });

  it("marks round trips viable when the sell market sells fuel (proactive refuel before return)", () => {
    // ORIGIN(0,0) → BUY(2,0) → SELL(10,0). SELL sells fuel so the return
    // leg starts with a full tank; return SELL→BUY = 8 fuel < capacity 10.
    // No DRIFT needed anywhere.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-ORIGIN", 0, 0),
        makeWaypoint("X1-TEST-BUY", 2, 0),
        makeWaypoint("X1-TEST-SELL", 10, 0),
      ],
      fuelSourceTiers: { "X1-TEST-SELL": "CONFIRMED" },
    });

    const assessment = evaluateRoundTrip({
      ship: {
        originSymbol: "X1-TEST-ORIGIN",
        fuelCurrent: 10,
        fuelCapacity: 10,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      buyWaypoint: "X1-TEST-BUY",
      sellWaypoint: "X1-TEST-SELL",
      graph,
    });

    expect(assessment.viable).toBe(true);
    expect(assessment.usedDriftLegs).toBe(0);
  });

  it("reports usedDriftLegs > 0 when only DRIFT gets the ship somewhere", () => {
    // No fuel sources, insufficient fuel for CRUISE anywhere.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-ORIGIN", 0, 0),
        makeWaypoint("X1-TEST-BUY", 100, 0),
        makeWaypoint("X1-TEST-SELL", 200, 0),
      ],
    });

    const assessment = evaluateRoundTrip({
      ship: {
        originSymbol: "X1-TEST-ORIGIN",
        fuelCurrent: 10,
        fuelCapacity: 10,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      buyWaypoint: "X1-TEST-BUY",
      sellWaypoint: "X1-TEST-SELL",
      graph,
    });

    expect(assessment.usedDriftLegs).toBeGreaterThan(0);
  });
});

describe("refuelPlan", () => {
  beforeEach(() => __resetRouteCacheForTests());

  it("finds the closest fuel source when no target is specified", () => {
    // Two fuel sources: F_NEAR at distance 3, F_FAR at distance 10.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-SHIP", 0, 0),
        makeWaypoint("X1-TEST-F_NEAR", 3, 0),
        makeWaypoint("X1-TEST-F_FAR", 10, 0),
      ],
      fuelSourceTiers: {
        "X1-TEST-F_NEAR": "CONFIRMED",
        "X1-TEST-F_FAR": "CONFIRMED",
      },
    });

    const route = refuelPlan({
      ship: {
        originSymbol: "X1-TEST-SHIP",
        fuelCurrent: 15,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      graph,
    });

    expect(route.kind).toBe("ROUTE");
    if (route.kind !== "ROUTE") return;
    expect(route.legs[route.legs.length - 1].toSymbol).toBe("X1-TEST-F_NEAR");
  });

  it("targets the caller-specified fuel source when provided", () => {
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-SHIP", 0, 0),
        makeWaypoint("X1-TEST-F_NEAR", 3, 0),
        makeWaypoint("X1-TEST-F_FAR", 10, 0),
      ],
      fuelSourceTiers: {
        "X1-TEST-F_NEAR": "CONFIRMED",
        "X1-TEST-F_FAR": "CONFIRMED",
      },
    });

    const route = refuelPlan({
      ship: {
        originSymbol: "X1-TEST-SHIP",
        fuelCurrent: 15,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      graph,
      targetSymbol: "X1-TEST-F_FAR",
    });

    expect(route.kind).toBe("ROUTE");
    if (route.kind !== "ROUTE") return;
    expect(route.legs[route.legs.length - 1].toSymbol).toBe("X1-TEST-F_FAR");
  });

  it("returns BLOCKED when the system has no known fuel sources", () => {
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-SHIP", 0, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
    });

    const route = refuelPlan({
      ship: {
        originSymbol: "X1-TEST-SHIP",
        fuelCurrent: 15,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      graph,
    });

    expect(route.kind).toBe("BLOCKED");
  });
});
