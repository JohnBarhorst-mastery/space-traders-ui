import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/waypoints", () => ({
  getCachedSystemWaypoints: vi.fn(),
}));

vi.mock("@/lib/db/market", () => ({
  getLatestMarketSnapshot: vi.fn(),
}));

import {
  getBestNetSellMarketForCargo,
  getBestReachableSellMarket,
  getKnownSellMarketsForSymbol,
  getNearestReachableFuelSource,
} from "@/lib/automation/market-intelligence";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { __resetRouteCacheForTests } from "@/lib/automation/routing";
import type { RoutingSettings } from "@/lib/settings/sections/routing";

const mockedGetCachedSystemWaypoints = vi.mocked(getCachedSystemWaypoints);
const mockedGetLatestMarketSnapshot = vi.mocked(getLatestMarketSnapshot);

const resetDate = new Date("2026-01-01T00:00:00.000Z");

const routingSettings: RoutingSettings = {
  driftPenaltyMultiplier: 10,
  plausibleFuelCostMultiplier: 1.1,
  cacheMaxEntries: 512,
  maxReplanAttempts: 5,
};

const systemWaypoints = [
  {
    symbol: "X1-TEST-A1",
    x: 0,
    y: 0,
    type: "PLANET",
    traits: [{ symbol: "MARKETPLACE" }],
  },
  {
    symbol: "X1-TEST-A2",
    x: 10,
    y: 0,
    type: "PLANET",
    traits: [{ symbol: "MARKETPLACE" }],
  },
  {
    symbol: "X1-TEST-A3",
    x: 50,
    y: 0,
    type: "PLANET",
    traits: [{ symbol: "MARKETPLACE" }],
  },
  {
    symbol: "X1-TEST-F1",
    x: 5,
    y: 0,
    type: "FUEL_STATION",
    traits: [],
  },
  {
    symbol: "X1-TEST-F2",
    x: 40,
    y: 0,
    type: "FUEL_STATION",
    traits: [],
  },
] as const;

function makeShip(overrides?: Partial<Record<string, unknown>>) {
  return {
    symbol: "SHIP-1",
    nav: {
      systemSymbol: "X1-TEST",
      waypointSymbol: "X1-TEST-A1",
      flightMode: "CRUISE",
      route: {
        destination: { x: 0, y: 0 },
      },
    },
    fuel: {
      current: 20,
      capacity: 80,
    },
    engine: {
      speed: 30,
    },
    ...overrides,
  } as never;
}

describe("market intelligence reachability", () => {
  beforeEach(() => {
    __resetRouteCacheForTests();
    vi.clearAllMocks();

    mockedGetCachedSystemWaypoints.mockReturnValue(systemWaypoints as never);

    mockedGetLatestMarketSnapshot.mockImplementation((waypointSymbol) => {
      if (waypointSymbol === "X1-TEST-A1") {
        return {
          tradeGoods: [
            { symbol: "IRON_ORE", type: "IMPORT", sellPrice: 10 },
            { symbol: "FUEL", type: "EXPORT", sellPrice: 1, purchasePrice: 1 },
          ],
        } as never;
      }

      if (waypointSymbol === "X1-TEST-A2") {
        return {
          tradeGoods: [{ symbol: "IRON_ORE", type: "IMPORT", sellPrice: 15 }],
        } as never;
      }

      if (waypointSymbol === "X1-TEST-A3") {
        return {
          tradeGoods: [{ symbol: "IRON_ORE", type: "IMPORT", sellPrice: 30 }],
        } as never;
      }

      return null as never;
    });
  });

  it("picks the best reachable sell market by price", () => {
    const ship = makeShip();
    const best = getBestReachableSellMarket("IRON_ORE", ship, resetDate);

    expect(best?.waypointSymbol).toBe("X1-TEST-A2");
    expect(best?.sellPrice).toBe(15);
    expect(best?.fuelRequired).toBe(10);
  });

  it("includes unreachable known markets for full-tank decisioning", () => {
    const ship = makeShip({
      fuel: {
        current: 10,
        capacity: 40,
      },
    });

    const known = getKnownSellMarketsForSymbol("IRON_ORE", ship, resetDate);

    expect(known.map((m) => m.waypointSymbol)).toEqual([
      "X1-TEST-A3",
      "X1-TEST-A2",
      "X1-TEST-A1",
    ]);
    expect(known[0]?.fuelRequired).toBe(50);
  });

  it("returns nearest reachable fuel source with current fuel", () => {
    const ship = makeShip({
      fuel: {
        current: 6,
        capacity: 80,
      },
    });

    const nearestFuel = getNearestReachableFuelSource(
      ship,
      systemWaypoints as never,
      resetDate
    );

    expect(nearestFuel?.symbol).toBe("X1-TEST-A1");
  });

  it("picks market by best net revenue with loop fuel cost", () => {
    const ship = makeShip();

    const best = getBestNetSellMarketForCargo({
      ship,
      cargo: [{ symbol: "IRON_ORE", units: 80 }],
      resetDate,
      returnWaypointSymbol: "X1-TEST-A1",
      routingSettings,
    });

    expect(best?.waypointSymbol).toBe("X1-TEST-A3");
    expect(best?.grossRevenue).toBe(2400);
    expect(best?.fuelRequired).toBe(100);
    expect(best?.fuelUnitPrice).toBe(1);
    expect(best?.fuelCostCredits).toBe(1); // (100 ship-fuel-units / 100) * 1 credit/market-unit
    expect(best?.netRevenue).toBe(2399);
  });

  it("returns null when no sellable non-fuel cargo is provided", () => {
    const ship = makeShip();

    const best = getBestNetSellMarketForCargo({
      ship,
      cargo: [{ symbol: "FUEL", units: 20 }],
      resetDate,
      returnWaypointSymbol: "X1-TEST-A1",
      routingSettings,
    });

    expect(best).toBeNull();
  });
});
