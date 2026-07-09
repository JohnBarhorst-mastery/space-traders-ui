import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock the DB modules used by trade-route-policy so tests are hermetic.
vi.mock("@/lib/db/market", () => ({
  getLatestMarketSnapshot: vi.fn(),
  getMarketSnapshotAge: vi.fn(),
}));
vi.mock("@/lib/db/waypoints", () => ({
  getCachedSystemWaypoints: vi.fn(),
}));

import { rankTradeRoutes } from "@/lib/automation/tasks/trade-route-policy";
import { buildSystemGraph, __resetRouteCacheForTests } from "@/lib/automation/routing";
import type { Waypoint } from "@/lib/automation/routing";
import type { TradingSettings } from "@/lib/settings/sections/trading";
import type { RoutingSettings } from "@/lib/settings/sections/routing";
import { getLatestMarketSnapshot, getMarketSnapshotAge } from "@/lib/db/market";
import type { components } from "@/lib/api/types";

const mockedGetLatestMarketSnapshot = vi.mocked(getLatestMarketSnapshot);
const mockedGetMarketSnapshotAge = vi.mocked(getMarketSnapshotAge);

type Ship = components["schemas"]["Ship"];

const resetDate = new Date("2026-01-01T00:00:00.000Z");

const defaultTradingSettings: TradingSettings = {
  minProfitMarginPercent: 0,
  maxCapitalPerTrade: null,
  maxTraderShips: 10,
  supplementalCargoEnabled: false,
  maxDetourRatio: 0.25,
  probeScanIntervalMs: 120_000,
  circuitModeEnabled: false,
  circuitModeCargoThreshold: 60,
  maxCircuitStops: 4,
  minCircuitNetProfit: 5_000,
  burnModeEnabled: false,
  burnModeMaxFuelCostFraction: 0.15,
};

const routingSettings: RoutingSettings = {
  driftPenaltyMultiplier: 10,
  plausibleFuelCostMultiplier: 1.1,
  cacheMaxEntries: 512,
  maxReplanAttempts: 5,
};

function makeWaypoint(symbol: string, x: number, y: number, traits: string[] = ["MARKETPLACE"]): Waypoint {
  return {
    symbol,
    systemSymbol: "X1-TEST",
    type: "PLANET",
    x,
    y,
    orbitals: [],
    traits: traits.map((t) => ({ symbol: t, name: t, description: t })),
  } as unknown as Waypoint;
}

function makeShip(overrides: {
  waypointSymbol: string;
  x: number;
  y: number;
  fuelCurrent?: number;
  fuelCapacity?: number;
  engineSpeed?: number;
  flightMode?: components["schemas"]["ShipNavFlightMode"];
} = { waypointSymbol: "X1-A", x: 0, y: 0 }): Ship {
  return {
    symbol: "TEST-1",
    nav: {
      systemSymbol: "X1-TEST",
      waypointSymbol: overrides.waypointSymbol,
      status: "IN_ORBIT",
      flightMode: overrides.flightMode ?? "CRUISE",
      route: {
        origin: { symbol: overrides.waypointSymbol, x: overrides.x, y: overrides.y },
        destination: { symbol: overrides.waypointSymbol, x: overrides.x, y: overrides.y },
        arrival: new Date().toISOString(),
        departureTime: new Date().toISOString(),
      },
    },
    fuel: {
      current: overrides.fuelCurrent ?? 100,
      capacity: overrides.fuelCapacity ?? 100,
    },
    engine: {
      speed: overrides.engineSpeed ?? 30,
      name: "IMPULSE_DRIVE_I",
      symbol: "ENGINE_IMPULSE_DRIVE_I",
      condition: 1,
      description: "",
      requirements: {},
    },
    cargo: { capacity: 40, units: 0, inventory: [] },
    frame: { symbol: "FRAME_FRIGATE" },
  } as unknown as Ship;
}

function snapshotWithGoods(
  symbol: string,
  goods: Array<{
    symbol: string;
    type: "EXPORT" | "IMPORT" | "EXCHANGE";
    purchasePrice: number;
    sellPrice: number;
    tradeVolume: number;
  }>
) {
  return {
    symbol,
    tradeGoods: goods.map((g) => ({
      symbol: g.symbol,
      type: g.type,
      tradeVolume: g.tradeVolume,
      supply: "MODERATE",
      purchasePrice: g.purchasePrice,
      sellPrice: g.sellPrice,
    })),
  };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("rankTradeRoutes — unified planner", () => {
  beforeEach(() => {
    __resetRouteCacheForTests();
    mockedGetLatestMarketSnapshot.mockReset();
    mockedGetMarketSnapshotAge.mockReset();
  });

  it("accepts a route the ship can CRUISE end-to-end", () => {
    const waypoints = [makeWaypoint("X1-A", 0, 0), makeWaypoint("X1-B", 20, 0)];

    mockedGetLatestMarketSnapshot.mockImplementation((symbol: string) => {
      if (symbol === "X1-A") {
        return snapshotWithGoods("X1-A", [
          { symbol: "IRON_ORE", type: "EXPORT", purchasePrice: 50, sellPrice: 40, tradeVolume: 10 },
          // Also sell FUEL at buy market → CONFIRMED fuel source
          { symbol: "FUEL", type: "EXPORT", purchasePrice: 100, sellPrice: 90, tradeVolume: 10 },
        ]) as never;
      }
      if (symbol === "X1-B") {
        return snapshotWithGoods("X1-B", [
          { symbol: "IRON_ORE", type: "IMPORT", purchasePrice: 200, sellPrice: 150, tradeVolume: 10 },
        ]) as never;
      }
      return null;
    });
    mockedGetMarketSnapshotAge.mockReturnValue(0);

    const graph = buildSystemGraph({
      systemSymbol: "X1-TEST",
      waypoints,
      resetDate,
    });

    const routes = rankTradeRoutes({
      ship: makeShip({ waypointSymbol: "X1-A", x: 0, y: 0 }),
      waypoints,
      resetDate,
      settings: defaultTradingSettings,
      activeRouteKeys: new Set(),
      routingSettings,
      systemGraph: graph,
    });

    expect(routes).toHaveLength(1);
    expect(routes[0].buyWaypoint).toBe("X1-A");
    expect(routes[0].sellWaypoint).toBe("X1-B");
  });

  it("rejects a route that would need DRIFT to execute", () => {
    // Ship at A(0,0) with only 5 fuel, capacity 5. BUY at A, SELL at B(20,0).
    // CRUISE fuel A→B = 20 > 5 (capacity). Neither market sells fuel and no
    // intermediate fuel stop exists — the only way to reach B is DRIFT.
    const waypoints = [makeWaypoint("X1-A", 0, 0), makeWaypoint("X1-B", 20, 0)];

    mockedGetLatestMarketSnapshot.mockImplementation((symbol: string) => {
      if (symbol === "X1-A") {
        return snapshotWithGoods("X1-A", [
          { symbol: "IRON_ORE", type: "EXPORT", purchasePrice: 50, sellPrice: 40, tradeVolume: 10 },
        ]) as never;
      }
      if (symbol === "X1-B") {
        return snapshotWithGoods("X1-B", [
          { symbol: "IRON_ORE", type: "IMPORT", purchasePrice: 200, sellPrice: 150, tradeVolume: 10 },
        ]) as never;
      }
      return null;
    });
    mockedGetMarketSnapshotAge.mockReturnValue(0);

    const graph = buildSystemGraph({
      systemSymbol: "X1-TEST",
      waypoints,
      resetDate,
    });

    const routes = rankTradeRoutes({
      ship: makeShip({
        waypointSymbol: "X1-A",
        x: 0,
        y: 0,
        fuelCurrent: 5,
        fuelCapacity: 5,
      }),
      waypoints,
      resetDate,
      settings: defaultTradingSettings,
      activeRouteKeys: new Set(),
      routingSettings,
      systemGraph: graph,
    });

    expect(routes).toHaveLength(0);
  });

  it("rejects routes based on stale DRIFT flight mode even with fuel on board", () => {
    // KEY REGRESSION TEST for Phase 3 fix.
    //
    // Ship is currently in DRIFT flight mode (stuck from a prior task). Its
    // fuel is 5 units with tank capacity 10. The unified planner plans in
    // CRUISE mode (via allowedModes) and rejects: reaching B in CRUISE from
    // any state (including a full 10-fuel tank) is impossible — distance 20
    // > capacity 10. No CONFIRMED fuel source bridges the gap either.
    const waypoints = [makeWaypoint("X1-A", 0, 0), makeWaypoint("X1-B", 20, 0)];

    mockedGetLatestMarketSnapshot.mockImplementation((symbol: string) => {
      if (symbol === "X1-A") {
        return snapshotWithGoods("X1-A", [
          { symbol: "IRON_ORE", type: "EXPORT", purchasePrice: 50, sellPrice: 40, tradeVolume: 10 },
        ]) as never;
      }
      if (symbol === "X1-B") {
        return snapshotWithGoods("X1-B", [
          { symbol: "IRON_ORE", type: "IMPORT", purchasePrice: 200, sellPrice: 150, tradeVolume: 10 },
        ]) as never;
      }
      return null;
    });
    mockedGetMarketSnapshotAge.mockReturnValue(0);

    const ship = makeShip({
      waypointSymbol: "X1-A",
      x: 0,
      y: 0,
      fuelCurrent: 5,
      fuelCapacity: 10,
      flightMode: "DRIFT",
    });

    const graph = buildSystemGraph({
      systemSymbol: "X1-TEST",
      waypoints,
      resetDate,
    });
    const routes = rankTradeRoutes({
      ship,
      waypoints,
      resetDate,
      settings: defaultTradingSettings,
      activeRouteKeys: new Set(),
      routingSettings,
      systemGraph: graph,
    });
    expect(routes).toHaveLength(0);
  });

  it("uses assessment totals for fuel cost + travel time", () => {
    const waypoints = [makeWaypoint("X1-A", 0, 0), makeWaypoint("X1-B", 10, 0)];

    mockedGetLatestMarketSnapshot.mockImplementation((symbol: string) => {
      if (symbol === "X1-A") {
        return snapshotWithGoods("X1-A", [
          { symbol: "IRON_ORE", type: "EXPORT", purchasePrice: 50, sellPrice: 40, tradeVolume: 10 },
          { symbol: "FUEL", type: "EXPORT", purchasePrice: 100, sellPrice: 90, tradeVolume: 10 },
        ]) as never;
      }
      if (symbol === "X1-B") {
        return snapshotWithGoods("X1-B", [
          { symbol: "IRON_ORE", type: "IMPORT", purchasePrice: 200, sellPrice: 150, tradeVolume: 10 },
        ]) as never;
      }
      return null;
    });
    mockedGetMarketSnapshotAge.mockReturnValue(0);

    const graph = buildSystemGraph({
      systemSymbol: "X1-TEST",
      waypoints,
      resetDate,
    });

    const routes = rankTradeRoutes({
      ship: makeShip({ waypointSymbol: "X1-A", x: 0, y: 0 }),
      waypoints,
      resetDate,
      settings: defaultTradingSettings,
      activeRouteKeys: new Set(),
      routingSettings,
      systemGraph: graph,
    });

    expect(routes).toHaveLength(1);
    const route = routes[0];
    // estimatedRoundTripSeconds should be populated from the assessment,
    // and creditsPerSecond derived from netProfit / that value.
    expect(route.estimatedRoundTripSeconds).toBeGreaterThan(0);
    expect(route.creditsPerSecond).toBe(route.netProfit / route.estimatedRoundTripSeconds);
    // Round-trip fuel cost should be > 0 (CRUISE fuel costs).
    expect(route.roundTripFuelCostCredits).toBeGreaterThan(0);
  });
});
