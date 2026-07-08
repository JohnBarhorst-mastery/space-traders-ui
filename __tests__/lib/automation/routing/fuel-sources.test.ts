import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/market", () => ({
  getLatestMarketSnapshot: vi.fn(),
}));

import { classifyFuelSources, buildSystemGraph } from "@/lib/automation/routing";
import type { Waypoint } from "@/lib/automation/routing";
import { getLatestMarketSnapshot } from "@/lib/db/market";

const mockedGetLatestMarketSnapshot = vi.mocked(getLatestMarketSnapshot);

const resetDate = new Date("2026-01-01T00:00:00.000Z");

function makeWaypoint(symbol: string, opts: {
  type?: string;
  traits?: string[];
} = {}): Waypoint {
  return {
    symbol,
    systemSymbol: "X1-TEST",
    type: opts.type ?? "PLANET",
    x: 0,
    y: 0,
    orbitals: [],
    traits: (opts.traits ?? []).map((t) => ({
      symbol: t,
      name: t,
      description: t,
    })),
  } as unknown as Waypoint;
}

describe("classifyFuelSources", () => {
  beforeEach(() => {
    mockedGetLatestMarketSnapshot.mockReset();
  });

  it("classifies FUEL_STATION as CONFIRMED regardless of snapshot data", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue(null);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-A", { type: "FUEL_STATION" })],
      resetDate
    );

    expect(tiers.get("X1-A")).toBe("CONFIRMED");
  });

  it("classifies MARKETPLACE with a FUEL EXPORT snapshot as CONFIRMED", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue({
      symbol: "X1-B",
      tradeGoods: [
        { symbol: "FUEL", type: "EXPORT", tradeVolume: 10, supply: "ABUNDANT", purchasePrice: 100, sellPrice: 90 },
      ],
    } as never);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-B", { traits: ["MARKETPLACE"] })],
      resetDate
    );

    expect(tiers.get("X1-B")).toBe("CONFIRMED");
  });

  it("classifies MARKETPLACE with a FUEL EXCHANGE snapshot as CONFIRMED", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue({
      symbol: "X1-C",
      tradeGoods: [
        { symbol: "FUEL", type: "EXCHANGE", tradeVolume: 5, supply: "MODERATE", purchasePrice: 120, sellPrice: 100 },
      ],
    } as never);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-C", { traits: ["MARKETPLACE"] })],
      resetDate
    );

    expect(tiers.get("X1-C")).toBe("CONFIRMED");
  });

  it("classifies MARKETPLACE with no snapshot as PLAUSIBLE (usable at reduced trust)", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue(null);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-D", { traits: ["MARKETPLACE"] })],
      resetDate
    );

    expect(tiers.get("X1-D")).toBe("PLAUSIBLE");
  });

  it("classifies MARKETPLACE with a snapshot that does not sell FUEL as PLAUSIBLE", () => {
    // Marketplace confirmed to exist post-reset but its trade goods don't
    // include FUEL. Treated as PLAUSIBLE since we can't rule out fuel being
    // offered at other market cycles.
    mockedGetLatestMarketSnapshot.mockReturnValue({
      symbol: "X1-E",
      tradeGoods: [
        { symbol: "IRON_ORE", type: "EXPORT", tradeVolume: 10, supply: "ABUNDANT", purchasePrice: 100, sellPrice: 90 },
      ],
    } as never);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-E", { traits: ["MARKETPLACE"] })],
      resetDate
    );

    expect(tiers.get("X1-E")).toBe("PLAUSIBLE");
  });

  it("classifies waypoints without MARKETPLACE trait as UNKNOWN", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue(null);

    const tiers = classifyFuelSources(
      [makeWaypoint("X1-F", { type: "MOON" })],
      resetDate
    );

    expect(tiers.get("X1-F")).toBe("UNKNOWN");
  });
});

describe("buildSystemGraph", () => {
  beforeEach(() => {
    mockedGetLatestMarketSnapshot.mockReset();
  });

  it("produces a stable hash across identical inputs", () => {
    mockedGetLatestMarketSnapshot.mockReturnValue(null);

    const waypoints = [
      makeWaypoint("X1-A", { type: "FUEL_STATION" }),
      makeWaypoint("X1-B", { traits: ["MARKETPLACE"] }),
    ];

    const graph1 = buildSystemGraph({ systemSymbol: "X1-TEST", waypoints, resetDate });
    const graph2 = buildSystemGraph({ systemSymbol: "X1-TEST", waypoints, resetDate });

    expect(graph1.hash).toBe(graph2.hash);
  });

  it("produces a different hash when a PLAUSIBLE waypoint upgrades to CONFIRMED", () => {
    const waypoints = [makeWaypoint("X1-B", { traits: ["MARKETPLACE"] })];

    mockedGetLatestMarketSnapshot.mockReturnValue(null);
    const before = buildSystemGraph({ systemSymbol: "X1-TEST", waypoints, resetDate });

    mockedGetLatestMarketSnapshot.mockReturnValue({
      symbol: "X1-B",
      tradeGoods: [
        { symbol: "FUEL", type: "EXPORT", tradeVolume: 10, supply: "ABUNDANT", purchasePrice: 100, sellPrice: 90 },
      ],
    } as never);
    const after = buildSystemGraph({ systemSymbol: "X1-TEST", waypoints, resetDate });

    expect(before.hash).not.toBe(after.hash);
    expect(before.fuelSources.get("X1-B")).toBe("PLAUSIBLE");
    expect(after.fuelSources.get("X1-B")).toBe("CONFIRMED");
  });
});
