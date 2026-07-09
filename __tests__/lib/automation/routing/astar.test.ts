import { describe, expect, it } from "vitest";

import { planAstar, minTravelMultiplier } from "@/lib/automation/routing/astar";
import { planDijkstra } from "@/lib/automation/routing/dijkstra";
import type { FuelSourceTier, SystemGraph, Waypoint } from "@/lib/automation/routing";

// ─── Test helpers (mirrors planner.test.ts) ──────────────────────────────────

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
    hash:
      params.hash ??
      "test-hash-" + params.waypoints.map((w) => w.symbol).join(","),
  };
}

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ─── minTravelMultiplier ─────────────────────────────────────────────────────

describe("minTravelMultiplier", () => {
  it("returns CRUISE's coefficient (25) when only CRUISE is allowed", () => {
    expect(minTravelMultiplier(["CRUISE"])).toBe(25);
  });

  it("returns BURN's coefficient (12.5) when BURN is available", () => {
    expect(minTravelMultiplier(["CRUISE", "BURN", "DRIFT"])).toBe(12.5);
  });

  it("returns DRIFT's coefficient (250) when it's the only mode", () => {
    // Solar probes with capacity 0 can only DRIFT.
    expect(minTravelMultiplier(["DRIFT"])).toBe(250);
  });

  it("prefers the smallest coefficient across modes", () => {
    expect(minTravelMultiplier(["CRUISE", "DRIFT"])).toBe(25);
  });
});

// ─── planAstar — same test surface as planDijkstra ───────────────────────────

describe("planAstar", () => {
  it("returns an empty route when origin === destination", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0)],
    });

    const result = planAstar({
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

    const result = planAstar({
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
  });

  it("returns BLOCKED when destination is not in the system graph", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-A", 0, 0)],
    });

    const result = planAstar({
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

  it("returns BLOCKED when the origin isn't in the graph", () => {
    const graph = makeGraph({
      waypoints: [makeWaypoint("X1-TEST-B", 10, 0)],
    });

    const result = planAstar({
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

    expect(result.kind).toBe("BLOCKED");
  });

  it("allows probe (fuelCapacity === 0) to DRIFT for free", () => {
    const graph = makeGraph({
      waypoints: [
        makeWaypoint("X1-TEST-A", 0, 0),
        makeWaypoint("X1-TEST-B", 42, 0),
      ],
    });

    const result = planAstar({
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
    expect(result.totalFuel).toBe(0);
  });
});

// ─── Parity: A* must return the same cost as Dijkstra on every scenario ─────

describe("planAstar vs planDijkstra parity", () => {
  const scenarios = [
    {
      name: "direct reachable CRUISE hop",
      graph: makeGraph({
        waypoints: [makeWaypoint("A", 0, 0), makeWaypoint("B", 10, 0)],
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "B",
        fuelCurrent: 20,
        fuelCapacity: 20,
      },
    },
    {
      name: "refuel-chain bridging out-of-range destination",
      graph: makeGraph({
        waypoints: [
          makeWaypoint("A", 0, 0),
          makeWaypoint("F", 3, 0),
          makeWaypoint("B", 10, 0),
        ],
        fuelSourceTiers: { F: "CONFIRMED" },
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "B",
        fuelCurrent: 5,
        fuelCapacity: 8,
      },
    },
    {
      name: "prefers CONFIRMED over PLAUSIBLE with multiplier",
      graph: makeGraph({
        waypoints: [
          makeWaypoint("A", 0, 0),
          makeWaypoint("CONF", 3, 0),
          makeWaypoint("PLAUS", 3, 1),
          makeWaypoint("B", 10, 0),
        ],
        fuelSourceTiers: { CONF: "CONFIRMED", PLAUS: "PLAUSIBLE" },
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "B",
        fuelCurrent: 5,
        fuelCapacity: 8,
      },
      plausibleFuelCostMultiplier: 1.5,
    },
    {
      name: "falls back to DRIFT when no refuel chain exists",
      graph: makeGraph({
        waypoints: [makeWaypoint("A", 0, 0), makeWaypoint("B", 10, 0)],
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "B",
        fuelCurrent: 1,
        fuelCapacity: 20,
      },
    },
    {
      name: "3-hop fuel chain",
      graph: makeGraph({
        waypoints: [
          makeWaypoint("A", 0, 0),
          makeWaypoint("F1", 3, 0),
          makeWaypoint("F2", 8, 0),
          makeWaypoint("B", 12, 0),
        ],
        fuelSourceTiers: { F1: "CONFIRMED", F2: "CONFIRMED" },
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "B",
        fuelCurrent: 6,
        fuelCapacity: 6,
      },
    },
    {
      name: "diagonal grid — non-collinear coordinates",
      graph: makeGraph({
        waypoints: [
          makeWaypoint("A", 0, 0),
          makeWaypoint("B", 5, 5),
          makeWaypoint("C", 10, 0),
          makeWaypoint("D", 5, -5),
          makeWaypoint("DEST", 15, 5),
        ],
        fuelSourceTiers: { B: "CONFIRMED", C: "CONFIRMED", D: "CONFIRMED" },
      }),
      req: {
        originSymbol: "A",
        destinationSymbol: "DEST",
        fuelCurrent: 10,
        fuelCapacity: 15,
      },
    },
  ] as const;

  for (const scenario of scenarios) {
    it(`matches Dijkstra: ${scenario.name}`, () => {
      const shared = {
        ship: {
          originSymbol: scenario.req.originSymbol,
          fuelCurrent: scenario.req.fuelCurrent,
          fuelCapacity: scenario.req.fuelCapacity,
          engineSpeed: 30,
          allowedModes: ["CRUISE" as const, "DRIFT" as const],
        },
        destinationSymbol: scenario.req.destinationSymbol,
        graph: scenario.graph,
        driftPenaltyMultiplier: 10,
        ...("plausibleFuelCostMultiplier" in scenario
          ? { plausibleFuelCostMultiplier: scenario.plausibleFuelCostMultiplier }
          : {}),
      };

      const dijkstraResult = planDijkstra(shared);
      const astarResult = planAstar(shared);

      expect(astarResult.kind).toBe(dijkstraResult.kind);
      if (astarResult.kind !== "ROUTE" || dijkstraResult.kind !== "ROUTE") return;

      // Optimal cost must match — Dijkstra is provably optimal, A* with an
      // admissible heuristic is too, so they'd better agree.
      expect(astarResult.totalSeconds).toBe(dijkstraResult.totalSeconds);
      expect(astarResult.totalFuel).toBe(dijkstraResult.totalFuel);
      expect(astarResult.usedDriftLegs).toBe(dijkstraResult.usedDriftLegs);
      // Same leg count. Sequence may differ IF there are ties in cost; we
      // don't assert exact leg-symbol equality for that reason.
      expect(astarResult.legs.length).toBe(dijkstraResult.legs.length);
    });
  }

  it("matches Dijkstra on a fuzz suite of random graphs (property test)", () => {
    const rng = seededRng(0xA5A5A5);
    for (let trial = 0; trial < 25; trial++) {
      const n = 6 + Math.floor(rng() * 6); // 6–11 waypoints
      const waypoints: Waypoint[] = [];
      for (let i = 0; i < n; i++) {
        waypoints.push(
          makeWaypoint(
            `W${i}`,
            Math.floor(rng() * 20),
            Math.floor(rng() * 20)
          )
        );
      }
      const fuelSourceTiers: Record<string, FuelSourceTier> = {};
      for (let i = 0; i < n; i++) {
        // ~50% of waypoints are CONFIRMED fuel sources so most graphs
        // have a viable CRUISE chain to the destination.
        if (rng() < 0.5) fuelSourceTiers[`W${i}`] = "CONFIRMED";
      }
      const graph = makeGraph({ waypoints, fuelSourceTiers });

      const origin = `W0`;
      const dest = `W${n - 1}`;
      if (origin === dest) continue;

      const shared = {
        ship: {
          originSymbol: origin,
          fuelCurrent: 8,
          fuelCapacity: 12,
          engineSpeed: 30,
          allowedModes: ["CRUISE" as const, "DRIFT" as const],
        },
        destinationSymbol: dest,
        graph,
      };

      const d = planDijkstra(shared);
      const a = planAstar(shared);

      expect(a.kind).toBe(d.kind);
      if (a.kind === "ROUTE" && d.kind === "ROUTE") {
        // Costs must agree exactly; both solvers are optimal.
        expect(a.totalSeconds).toBe(d.totalSeconds);
        expect(a.totalFuel).toBe(d.totalFuel);
      }
    }
  });
});
