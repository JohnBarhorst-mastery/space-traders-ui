import { describe, expect, it, beforeEach } from "vitest";

import { __resetRouteCacheForTests, planRoute } from "@/lib/automation/routing";
import type { FuelSourceTier, SystemGraph, Waypoint } from "@/lib/automation/routing";

// ─── Test helpers ────────────────────────────────────────────────────────────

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
  hash?: string;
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
    hash: params.hash ?? "test-hash-" + params.waypoints.map((w) => w.symbol).join(","),
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("planRoute — unified planner", () => {
  beforeEach(() => __resetRouteCacheForTests());

  it("returns an empty route when origin === destination", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0)],
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 100,
        fuelCapacity: 100,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-A",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toEqual([]);
    expect(result.totalFuel).toBe(0);
  });

  it("plans a direct CRUISE leg when destination is reachable with current fuel", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 10, 0)],
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 20,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].flightMode).toBe("CRUISE");
    expect(result.legs[0].legType).toBe("NAVIGATE");
    expect(result.usedDriftLegs).toBe(0);
    expect(result.dominantMode).toBe("CRUISE");
  });

  it("inserts a refuel stop when direct CRUISE is out of range but a fuel source bridges the gap", () => {
    // A(0,0) --3--> FUEL(3,0) --7--> B(10,0). Capacity is 8 so full tank
    // covers either leg. Direct CRUISE from A would need 10 fuel, out of range.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-FUEL", 3, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceTiers: { "X1-TEST-FUEL": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 8,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(2);
    expect(result.legs[0]).toMatchObject({
      toSymbol: "X1-TEST-FUEL",
      legType: "REFUEL_STOP",
      flightMode: "CRUISE",
      fuelSourceTier: "CONFIRMED",
    });
    expect(result.legs[1]).toMatchObject({
      toSymbol: "X1-TEST-B",
      legType: "NAVIGATE",
      flightMode: "CRUISE",
    });
    expect(result.usedDriftLegs).toBe(0);
  });

  it("chains multiple fuel stops (3-hop) when neither can bridge the gap alone", () => {
    // A(0,0) --3--> F1(3,0) --5--> F2(8,0) --4--> B(12,0)
    // Capacity 6 → direct A→B would need 12 fuel, single-hop from F1 or F2
    // to B needs 9 or 4. Full tank at F1 can reach F2 (5 fuel < 6). Full
    // tank at F2 can reach B (4 fuel < 6). Route: A→F1→F2→B.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-F1", 3, 0),
        makeWaypoint("X1-TEST-F2", 8, 0),
        makeWaypoint("X1-TEST-B", 12, 0),
      ],
      fuelSourceTiers: {
        "X1-TEST-F1": "CONFIRMED",
        "X1-TEST-F2": "CONFIRMED",
      },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 6,
        fuelCapacity: 6,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs.map((l) => l.toSymbol)).toEqual([
      "X1-TEST-F1",
      "X1-TEST-F2",
      "X1-TEST-B",
    ]);
    expect(result.legs[0].legType).toBe("REFUEL_STOP");
    expect(result.legs[1].legType).toBe("REFUEL_STOP");
    expect(result.legs[2].legType).toBe("NAVIGATE");
    // Every leg was CRUISE, no DRIFT anywhere.
    expect(result.usedDriftLegs).toBe(0);
  });

  it("prefers CRUISE via a fuel stop over direct DRIFT (drift penalty active)", () => {
    // Direct A→B is 10 fuel, ship has 5 → direct CRUISE impossible; DRIFT
    // possible (1 fuel). But FUEL(2,0) is CONFIRMED and reachable in CRUISE
    // (2 fuel), then FUEL→B is 8 fuel < capacity 10 → CRUISE all the way.
    // Planner should pick the refuel-chain, not DRIFT.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-FUEL", 2, 0),
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceTiers: { "X1-TEST-FUEL": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 10,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
      driftPenaltyMultiplier: 10,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.usedDriftLegs).toBe(0);
    expect(result.legs.every((l) => l.flightMode === "CRUISE")).toBe(true);
  });

  it("falls back to DRIFT only when no refuel chain exists", () => {
    // A→B direct = 10 fuel, ship has 1. No fuel sources. Only DRIFT works.
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 10, 0)],
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 1,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].flightMode).toBe("DRIFT");
    expect(result.usedDriftLegs).toBe(1);
  });

  it("prefers CONFIRMED refuel stops over PLAUSIBLE when both bridge the gap", () => {
    // Two paths: A→F_CONF→B and A→F_PLAUS→B, same total travel distance
    // but PLAUSIBLE incurs the plausibleFuelCostMultiplier penalty.
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-CONF", 3, 0),
        makeWaypoint("X1-TEST-PLAUS", 3, 1), // distance is basically the same
        makeWaypoint("X1-TEST-B", 10, 0),
      ],
      fuelSourceTiers: {
        "X1-TEST-CONF": "CONFIRMED",
        "X1-TEST-PLAUS": "PLAUSIBLE",
      },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 8,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
      plausibleFuelCostMultiplier: 1.5, // exaggerate to make preference obvious
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs[0].toSymbol).toBe("X1-TEST-CONF");
    expect(result.legs[0].fuelSourceTier).toBe("CONFIRMED");
  });

  it("returns BLOCKED when destination is not in the system graph", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0)],
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 20,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-NOWHERE",
      graph,
    });

    expect(result.kind).toBe("BLOCKED");
  });

  it("caches results by request shape (second call for same request is identical)", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 10, 0)],
    });

    const req = {
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 20,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE" as const, "DRIFT" as const],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    };

    const first = planRoute(req);
    const second = planRoute(req);

    // Same object reference proves cache hit (map stores the original result).
    expect(second).toBe(first);
  });

  it("allows probe (fuelCapacity === 0) to DRIFT for free", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 42, 0)],
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 0,
        fuelCapacity: 0,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].flightMode).toBe("DRIFT");
    expect(result.legs[0].fuelCost).toBe(1); // returned; consumption is 0
    expect(result.totalFuel).toBe(0);
  });
});

// ─── Honest fuel: refuel-at-origin becomes an explicit action ────────────────
//
// The planner MUST NOT assume the tank tops up before departure. When the
// ship is at a fuel source with less than a full tank, the planner emits a
// self-referential REFUEL_STOP leg the executor can act on (dock → refuel →
// orbit). See .opencode/plans/honest-fuel-planner.md.

describe("planRoute — honest origin fuel", () => {
  beforeEach(() => __resetRouteCacheForTests());

  it("emits a leading REFUEL_STOP at origin when starting on a CONFIRMED fuel source with a partial tank", () => {
    // A is a CONFIRMED fuel source. Ship at A with 5/8 fuel needs to reach
    // B at distance 6 (needs 6 fuel in CRUISE — unaffordable without a
    // top-up). Planner should refuel at A first, then CRUISE to B.
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 6, 0)],
      fuelSourceTiers: { "X1-TEST-A": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 8,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(2);
    expect(result.legs[0]).toMatchObject({
      fromSymbol: "X1-TEST-A",
      toSymbol: "X1-TEST-A",
      legType: "REFUEL_STOP",
      fuelCost: 0,
      fuelSourceTier: "CONFIRMED",
    });
    expect(result.legs[1]).toMatchObject({
      fromSymbol: "X1-TEST-A",
      toSymbol: "X1-TEST-B",
      legType: "NAVIGATE",
      flightMode: "CRUISE",
    });
  });

  it("emits a leading REFUEL_STOP tagged PLAUSIBLE when origin's fuel source tier is PLAUSIBLE", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 6, 0)],
      fuelSourceTiers: { "X1-TEST-A": "PLAUSIBLE" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 8,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs[0]).toMatchObject({
      fromSymbol: "X1-TEST-A",
      toSymbol: "X1-TEST-A",
      legType: "REFUEL_STOP",
      fuelSourceTier: "PLAUSIBLE",
    });
  });

  it("does NOT prepend a REFUEL_STOP when the ship is already at full capacity", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 6, 0)],
      fuelSourceTiers: { "X1-TEST-A": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 8,
        fuelCapacity: 8,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0]).toMatchObject({
      fromSymbol: "X1-TEST-A",
      toSymbol: "X1-TEST-B",
      legType: "NAVIGATE",
    });
  });

  it("does NOT prepend a REFUEL_STOP when the origin waypoint is not a fuel source", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 6, 0)],
      // A is UNKNOWN by default — no MARKETPLACE trait, no FUEL_STATION type.
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 6,
        fuelCapacity: 20,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0]).toMatchObject({
      fromSymbol: "X1-TEST-A",
      toSymbol: "X1-TEST-B",
      legType: "NAVIGATE",
    });
  });

  it("does NOT prepend a REFUEL_STOP for a solar probe (fuelCapacity === 0)", () => {
    // Probe on a fuel source: nothing to fill, so no synthetic refuel leg.
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 42, 0)],
      fuelSourceTiers: { "X1-TEST-A": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 0,
        fuelCapacity: 0,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toHaveLength(1);
    expect(result.legs[0].flightMode).toBe("DRIFT");
    expect(result.legs[0].legType).toBe("NAVIGATE");
  });

  it("still returns empty legs when origin === destination even if fuel source and under capacity", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0)],
      fuelSourceTiers: { "X1-TEST-A": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 3,
        fuelCapacity: 10,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-A",
      graph,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.legs).toEqual([]);
  });

  it("chooses refuel-first when it unlocks an otherwise-infeasible CRUISE plan (regression: JBARHORST-2E)", () => {
    // Reproduces the K88 stall. Origin sells fuel; ship at 5/10 fuel;
    // destination B is 8 units away — needs 8 fuel in CRUISE, unaffordable
    // without a top-up. Without honest-fuel handling the planner would either
    // BLOCK or fall back to DRIFT. With honest-fuel, it prepends REFUEL_STOP
    // at origin and CRUISES to B.
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0), makeWaypoint("X1-TEST-B", 8, 0)],
      fuelSourceTiers: { "X1-TEST-A": "CONFIRMED" },
    });

    const result = planRoute({
      ship: {
        originSymbol: "X1-TEST-A",
        fuelCurrent: 5,
        fuelCapacity: 10,
        engineSpeed: 30,
        allowedModes: ["CRUISE", "DRIFT"],
      },
      destinationSymbol: "X1-TEST-B",
      graph,
      driftPenaltyMultiplier: 10,
    });

    expect(result.kind).toBe("ROUTE");
    if (result.kind !== "ROUTE") return;
    expect(result.usedDriftLegs).toBe(0);
    expect(result.legs.map((l) => l.legType)).toEqual(["REFUEL_STOP", "NAVIGATE"]);
    expect(result.legs[1].flightMode).toBe("CRUISE");
  });
});
