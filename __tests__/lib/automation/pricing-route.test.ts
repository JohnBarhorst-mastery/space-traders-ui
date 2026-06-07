import { describe, expect, it } from "vitest";

import { __test_only } from "@/lib/automation/fleet-orchestrator";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];

function makeWaypoint(params: {
  symbol: string;
  x: number;
  y: number;
  traits: Array<"MARKETPLACE" | "SHIPYARD">;
}): Waypoint {
  return {
    symbol: params.symbol,
    type: "ORBITAL_STATION",
    systemSymbol: "X1-TEST",
    x: params.x,
    y: params.y,
    orbitals: [],
    traits: params.traits.map((symbol) => ({
      symbol,
      name: symbol,
      description: symbol,
    })),
    isUnderConstruction: false,
  };
}

describe("pricing route helpers", () => {
  it("builds one target for dual-trait waypoints", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-A", x: 0, y: 0, traits: ["MARKETPLACE"] }),
      makeWaypoint({ symbol: "X1-TEST-B", x: 2, y: 0, traits: ["SHIPYARD"] }),
      makeWaypoint({
        symbol: "X1-TEST-C",
        x: 4,
        y: 0,
        traits: ["MARKETPLACE", "SHIPYARD"],
      }),
    ];

    const targets = __test_only.buildPricingDataTargets(waypoints);

    expect(targets).toHaveLength(3);
    expect(targets.find((target) => target.waypointSymbol === "X1-TEST-C")).toEqual({
      waypointSymbol: "X1-TEST-C",
      hasMarket: true,
      hasShipyard: true,
    });
  });

  it("partitions route across multiple scouts without overlap", () => {
    const route = [
      { waypointSymbol: "A", hasMarket: true, hasShipyard: false },
      { waypointSymbol: "B", hasMarket: true, hasShipyard: false },
      { waypointSymbol: "C", hasMarket: false, hasShipyard: true },
      { waypointSymbol: "D", hasMarket: true, hasShipyard: true },
      { waypointSymbol: "E", hasMarket: true, hasShipyard: false },
    ];

    const partitions = __test_only.partitionPricingRoute(route, 2);

    expect(partitions).toHaveLength(2);
    const flattened = partitions.flat().map((target) => target.waypointSymbol);
    expect(new Set(flattened)).toEqual(new Set(["A", "B", "C", "D", "E"]));
    expect(flattened).toHaveLength(5);
  });

  it("caps partitions to route length", () => {
    const route = [
      { waypointSymbol: "A", hasMarket: true, hasShipyard: false },
      { waypointSymbol: "B", hasMarket: false, hasShipyard: true },
    ];

    const partitions = __test_only.partitionPricingRoute(route, 5);

    expect(partitions).toHaveLength(2);
    expect(partitions[0]).toHaveLength(1);
    expect(partitions[1]).toHaveLength(1);
  });
});
