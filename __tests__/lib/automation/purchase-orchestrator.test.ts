import { describe, expect, it } from "vitest";

import { __test_only } from "@/lib/automation/fleet-orchestrator/purchase";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];

function makeWaypoint(params: {
  symbol: string;
  traits: Array<"MARKETPLACE" | "SHIPYARD">;
}): Waypoint {
  return {
    symbol: params.symbol,
    type: "ORBITAL_STATION",
    systemSymbol: "X1-TEST",
    x: 0,
    y: 0,
    orbitals: [],
    traits: params.traits.map((symbol) => ({
      symbol,
      name: symbol,
      description: symbol,
    })),
    isUnderConstruction: false,
  };
}

describe("purchase orchestrator helpers", () => {
  it("assigns command intel whenever shipyard intel is missing", () => {
    expect(__test_only.shouldAssignCommandShipyardIntel(new Set())).toBe(false);
    expect(__test_only.shouldAssignCommandShipyardIntel(new Set(["X1-TEST-A"]))).toBe(
      true
    );
  });

  it("builds deterministic command intel route for missing shipyards", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-C", traits: ["SHIPYARD"] }),
      makeWaypoint({ symbol: "X1-TEST-A", traits: ["SHIPYARD", "MARKETPLACE"] }),
      makeWaypoint({ symbol: "X1-TEST-B", traits: ["SHIPYARD"] }),
    ];

    const route = __test_only.buildMissingShipyardIntelRoute(
      waypoints,
      new Set(["X1-TEST-B", "X1-TEST-A"])
    );

    expect(route).toEqual([
      { waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true },
      { waypointSymbol: "X1-TEST-B", hasMarket: false, hasShipyard: true },
    ]);
  });

  it("builds full deterministic shipyard intel route", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-C", traits: ["SHIPYARD"] }),
      makeWaypoint({ symbol: "X1-TEST-A", traits: ["SHIPYARD", "MARKETPLACE"] }),
      makeWaypoint({ symbol: "X1-TEST-B", traits: ["SHIPYARD"] }),
    ];

    const route = __test_only.buildShipyardIntelRoute(waypoints);

    expect(route).toEqual([
      { waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true },
      { waypointSymbol: "X1-TEST-B", hasMarket: false, hasShipyard: true },
      { waypointSymbol: "X1-TEST-C", hasMarket: false, hasShipyard: true },
    ]);
  });

  it("identifies long-running command shipyard intel tasks", () => {
    expect(
      __test_only.isCommandShipyardIntelTask({
        id: 1,
        type: "ACQUIRE_PRICING_DATA",
        metadata: JSON.stringify({
          route: [{ waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true }],
          routeIndex: 0,
        }),
      } as never)
    ).toBe(true);

    expect(
      __test_only.isCommandShipyardIntelTask({
        id: 2,
        type: "ACQUIRE_PRICING_DATA",
        metadata: JSON.stringify({
          route: [{ waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: false }],
          routeIndex: 0,
        }),
      } as never)
    ).toBe(false);

    expect(
      __test_only.isCommandShipyardIntelTask({
        id: 3,
        type: "ACQUIRE_PRICING_DATA",
        metadata: JSON.stringify({
          route: [{ waypointSymbol: "X1-TEST-A", hasMarket: true, hasShipyard: true }],
          routeIndex: 0,
          singlePass: true,
        }),
      } as never)
    ).toBe(false);
  });

  it("balances expansion target between miner and siphon progress", () => {
    const miner = __test_only.summarizeTeamExpansionStatus({
      teamType: "MINER",
      maxTeams: 3,
      fillStatuses: [
        {
          teamId: 1,
          producerCount: 2,
          haulerCount: 1,
          missingProducers: 0,
          missingHauler: false,
          isFull: true,
        },
      ],
    });

    const siphon = __test_only.summarizeTeamExpansionStatus({
      teamType: "SIPHON",
      maxTeams: 3,
      fillStatuses: [
        {
          teamId: 2,
          producerCount: 1,
          haulerCount: 1,
          missingProducers: 1,
          missingHauler: false,
          isFull: false,
        },
      ],
    });

    expect(
      __test_only.chooseNextExpansionTeamType({ miner, siphon })
    ).toBe("SIPHON");
  });

  it("prioritizes hauler purchases while unfilled teams are missing haulers", () => {
    const status = __test_only.summarizeTeamExpansionStatus({
      teamType: "MINER",
      maxTeams: 2,
      fillStatuses: [
        {
          teamId: 1,
          producerCount: 2,
          haulerCount: 0,
          missingProducers: 0,
          missingHauler: true,
          isFull: false,
        },
      ],
    });

    expect(
      __test_only.buildPreferredShipTypesForExpansion({
        status,
        fallbackShipType: "SHIP_MINING_DRONE",
      })
    ).toEqual(["SHIP_LIGHT_HAULER", "SHIP_MINING_DRONE"]);
  });

  it("falls back to final purchase priority when fleet outgrows list", () => {
    expect(__test_only.resolveFallbackShipType(999)).toBe("SHIP_SIPHON_DRONE");
  });

  it("uses live listing price for the first available preferred ship", () => {
    const resolved = __test_only.resolvePurchaseTargetWithPrice({
      preferredShipTypes: ["SHIP_LIGHT_HAULER", "SHIP_MINING_DRONE"],
      liveListings: [
        { type: "SHIP_MINING_DRONE", purchasePrice: 42_000 },
        { type: "SHIP_SURVEYOR", purchasePrice: 55_000 },
      ],
      getLastKnownPrice: () => null,
    });

    expect(resolved).toEqual({
      shipType: "SHIP_MINING_DRONE",
      purchasePrice: 42_000,
    });
  });

  it("uses last-known goal ship price when live listings are unavailable", () => {
    const resolved = __test_only.resolvePurchaseTargetWithPrice({
      preferredShipTypes: ["SHIP_LIGHT_HAULER", "SHIP_MINING_DRONE"],
      getLastKnownPrice: (shipType) =>
        shipType === "SHIP_LIGHT_HAULER" ? 155_000 : null,
    });

    expect(resolved).toEqual({
      shipType: "SHIP_LIGHT_HAULER",
      purchasePrice: 155_000,
    });
  });

  it("resolves purchase target from known shipyard snapshots", () => {
    const resolved = __test_only.resolvePurchaseTargetFromKnownShipyards({
      preferredShipTypes: ["SHIP_LIGHT_HAULER", "SHIP_MINING_DRONE"],
      shipyardWaypoints: [
        { ...makeWaypoint({ symbol: "X1-TEST-A", traits: ["SHIPYARD"] }), x: 10, y: 0 },
        { ...makeWaypoint({ symbol: "X1-TEST-B", traits: ["SHIPYARD"] }), x: 2, y: 0 },
      ],
      listingsByWaypoint: new Map([
        [
          "X1-TEST-A",
          [
            { type: "SHIP_LIGHT_HAULER", purchasePrice: 110_000 },
            { type: "SHIP_MINING_DRONE", purchasePrice: 45_000 },
          ],
        ],
        ["X1-TEST-B", [{ type: "SHIP_MINING_DRONE", purchasePrice: 44_000 }]],
      ]),
      shipX: 0,
      shipY: 0,
    });

    expect(resolved).toEqual({
      shipType: "SHIP_LIGHT_HAULER",
      purchasePrice: 110_000,
      targetShipyard: "X1-TEST-A",
    });
  });

  it("returns null when preferred ships are unknown across shipyards", () => {
    const resolved = __test_only.resolvePurchaseTargetFromKnownShipyards({
      preferredShipTypes: ["SHIP_LIGHT_HAULER"],
      shipyardWaypoints: [
        { ...makeWaypoint({ symbol: "X1-TEST-A", traits: ["SHIPYARD"] }), x: 1, y: 1 },
      ],
      listingsByWaypoint: new Map([
        ["X1-TEST-A", [{ type: "SHIP_MINING_DRONE", purchasePrice: 44_000 }]],
      ]),
      shipX: 0,
      shipY: 0,
    });

    expect(resolved).toBeNull();
  });

  it("returns null when no price is known for the goal ship", () => {
    const resolved = __test_only.resolvePurchaseTargetWithPrice({
      preferredShipTypes: ["SHIP_LIGHT_HAULER", "SHIP_MINING_DRONE"],
      getLastKnownPrice: () => null,
    });

    expect(resolved).toBeNull();
  });

  it("enforces a single credit floor for ship purchases", () => {
    // Affordable: remaining credits meet the default 100k floor
    expect(
      __test_only.canAffordShipPurchase({
        credits: 200_000,
        purchasePrice: 80_000,
      })
    ).toBe(true);

    // Not affordable: remaining credits fall below the default 100k floor
    expect(
      __test_only.canAffordShipPurchase({
        credits: 180_000,
        purchasePrice: 90_000,
      })
    ).toBe(false);

    // Affordable with a custom floor
    expect(
      __test_only.canAffordShipPurchase({
        credits: 60_000,
        purchasePrice: 40_000,
        shipPurchaseCreditFloor: 10_000,
      })
    ).toBe(true);

    // Not affordable with a custom floor
    expect(
      __test_only.canAffordShipPurchase({
        credits: 49_999,
        purchasePrice: 40_000,
        shipPurchaseCreditFloor: 10_000,
      })
    ).toBe(false);
  });
});
