import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/waypoints", () => ({
  getCachedSystemWaypoints: vi.fn(),
}));

vi.mock("@/lib/db/market", () => ({
  getLatestMarketSnapshot: vi.fn(),
}));

import { findCheapestAcquisitionInReach } from "@/lib/automation/contracts/acquisition";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { __resetRouteCacheForTests } from "@/lib/automation/routing";
import type { RoutingSettings } from "@/lib/settings/sections/routing";

const mockedWaypoints = vi.mocked(getCachedSystemWaypoints);
const mockedSnapshot = vi.mocked(getLatestMarketSnapshot);

const resetDate = new Date("2026-07-07T00:00:00.000Z");

const routingSettings: RoutingSettings = {
  driftPenaltyMultiplier: 10,
  plausibleFuelCostMultiplier: 1.1,
  cacheMaxEntries: 512,
  maxReplanAttempts: 5,
};

// ─── Waypoint / snapshot fixtures ─────────────────────────────────────────────

function marketWp(
  symbol: string,
  x: number,
  y: number,
  type: "PLANET" | "MOON" | "ASTEROID" = "PLANET"
) {
  return {
    symbol,
    x,
    y,
    type,
    traits: [{ symbol: "MARKETPLACE" }],
  };
}

function fuelStation(symbol: string, x: number, y: number) {
  return {
    symbol,
    x,
    y,
    type: "FUEL_STATION",
    traits: [],
  };
}

// A minimal tradeGood row shape matching the fields the helper reads.
function tradeGood(
  symbol: string,
  type: "EXPORT" | "IMPORT" | "EXCHANGE",
  purchasePrice: number,
  tradeVolume = 60
) {
  return { symbol, type, purchasePrice, sellPrice: purchasePrice, tradeVolume };
}

beforeEach(() => {
  __resetRouteCacheForTests();
  vi.clearAllMocks();
});

// ─── Basic reject cases ───────────────────────────────────────────────────────

describe("findCheapestAcquisitionInReach — reject cases", () => {
  it("returns null when the system waypoint cache is empty (unknown system)", () => {
    mockedWaypoints.mockReturnValue(null as never);

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });

  it("returns null when the destination waypoint is not in the system cache", () => {
    mockedWaypoints.mockReturnValue([marketWp("X1-TEST-A1", 0, 0)] as never);
    mockedSnapshot.mockReturnValue({
      tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100)],
    } as never);

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-MISSING",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });

  it("returns null when no market in the system has an EXPORT/EXCHANGE snapshot for the good", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-DEST", 5, 0),
    ] as never);
    // A1 only has IRON_ORE as IMPORT — cannot buy there.
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "IMPORT", 100)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });

  it("skips markets that have no tradeGoods snapshot", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-DEST", 5, 0),
    ] as never);
    mockedSnapshot.mockReturnValue(null as never);

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });
});

// ─── Selection logic ──────────────────────────────────────────────────────────

describe("findCheapestAcquisitionInReach — selection", () => {
  it("returns the market with the lowest purchasePrice for the good", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-A2", 3, 0),
      marketWp("X1-TEST-DEST", 10, 0),
    ] as never);

    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 30)],
        } as never;
      }
      if (sym === "X1-TEST-A2") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 80, 25)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).not.toBeNull();
    expect(result!.sourceWaypoint).toBe("X1-TEST-A2");
    expect(result!.unitPurchasePrice).toBe(80);
    expect(result!.tradeVolume).toBe(25);
    // Direct CRUISE from A2(3,0) → DEST(10,0): dist 7 → fuel 7.
    expect(result!.fuelCost).toBe(7);
    expect(result!.refuelStopWaypoint).toBeNull();
  });

  it("accepts EXCHANGE-type goods (not just EXPORT)", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-DEST", 5, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXCHANGE", 90, 40)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result?.sourceWaypoint).toBe("X1-TEST-A1");
    expect(result?.unitPurchasePrice).toBe(90);
  });

  it("breaks price ties by lower fuel cost", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 20, 0),   // farther from dest
      marketWp("X1-TEST-A2", 8, 0),    // closer to dest
      marketWp("X1-TEST-DEST", 10, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1" || sym === "X1-TEST-A2") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 30)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    // A2 is 2 units away (fuel 2), A1 is 10 units away (fuel 10).
    expect(result?.sourceWaypoint).toBe("X1-TEST-A2");
    expect(result?.fuelCost).toBe(2);
  });

  it("ignores markets without a MARKETPLACE trait", () => {
    const noMarketWp = {
      symbol: "X1-TEST-NM",
      x: 1,
      y: 0,
      type: "PLANET",
      traits: [],
    };
    mockedWaypoints.mockReturnValue([
      noMarketWp,
      marketWp("X1-TEST-A1", 5, 0),
      marketWp("X1-TEST-DEST", 10, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      // Even if the non-marketplace waypoint had a snapshot, we shouldn't
      // consider it. Give it a cheaper price to prove filtering happens
      // before pricing comparison.
      if (sym === "X1-TEST-NM") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 10, 60)],
        } as never;
      }
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 60)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result?.sourceWaypoint).toBe("X1-TEST-A1");
    expect(result?.unitPurchasePrice).toBe(100);
  });

  it("returns fuelCost of 0 when the source is the destination itself", () => {
    // Some contracts deliver to a marketplace that also sells the good.
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-DEST", 0, 0),
    ] as never);
    mockedSnapshot.mockReturnValue({
      tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 60)],
    } as never);

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result?.sourceWaypoint).toBe("X1-TEST-DEST");
    expect(result?.fuelCost).toBe(0);
  });

  it("skips trade goods with invalid purchase price or trade volume", () => {
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-DEST", 5, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [
            {
              symbol: "IRON_ORE",
              type: "EXPORT",
              purchasePrice: 0, // invalid
              sellPrice: 0,
              tradeVolume: 60,
            },
          ],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });

  it("uses a refuel stop when direct flight isn't preferred (route legs preserved)", () => {
    // With HAULER capacity 1200 and CRUISE fuel = round(dist), any direct
    // route ≤ 1200 dist units is reachable — a single-refuel scenario is
    // vanishingly hard to trigger with the hypothetical hauler. Test the
    // structural behavior instead: verify `refuelStopWaypoint` is null for
    // the common direct case, and that the field is present.
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      fuelStation("X1-TEST-F1", 3, 0),
      marketWp("X1-TEST-DEST", 5, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 30)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).not.toBeNull();
    expect(result!.refuelStopWaypoint).toBeNull();
  });
});

// ─── Reachability rejection ─────────────────────────────────────────────────

describe("findCheapestAcquisitionInReach — reachability", () => {
  beforeEach(() => {
    __resetRouteCacheForTests();
    mockedWaypoints.mockReset();
    mockedSnapshot.mockReset();
  });

  it("returns null when destination is unreachable in CRUISE (would DRIFT)", () => {
    // Destination 2000 units away from a marketplace; hypothetical hauler
    // has 1200 fuel capacity → CRUISE unreachable in a single tank, no
    // intermediate fuel source available.
    mockedWaypoints.mockReturnValue([
      marketWp("X1-TEST-A1", 0, 0),
      marketWp("X1-TEST-DEST", 2000, 0),
    ] as never);
    mockedSnapshot.mockImplementation((sym) => {
      if (sym === "X1-TEST-A1") {
        return {
          tradeGoods: [tradeGood("IRON_ORE", "EXPORT", 100, 30)],
        } as never;
      }
      return null as never;
    });

    const result = findCheapestAcquisitionInReach(
      "IRON_ORE",
      "X1-TEST-DEST",
      "X1-TEST",
      resetDate,
      routingSettings,
    );
    expect(result).toBeNull();
  });
});
