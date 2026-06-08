import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/market", () => ({
  getLatestMarketSnapshot: vi.fn(),
}));

import {
  buildNextMinerTeamName,
  buildNextSiphonTeamName,
  canHaulerOperateCruiseLoop,
  classifyMinerTeamCargo,
  evaluateTeamFillStatuses,
  evaluateMinerTeamStatus,
  evaluateSiphonTeamStatus,
  planMinerTeamCreations,
  rankMinerTeamBaseCandidates,
  rankSiphonTeamBaseCandidates,
} from "@/lib/automation/tasks/miner-team-policy";
import { getLatestMarketSnapshot } from "@/lib/db/market";

const mockedGetLatestMarketSnapshot = vi.mocked(getLatestMarketSnapshot);

function makeWaypoint(params: {
  symbol: string;
  x: number;
  y: number;
  type?: "ORBITAL_STATION" | "ASTEROID" | "ASTEROID_FIELD" | "GAS_GIANT";
  marketplace?: boolean;
}) {
  return {
    symbol: params.symbol,
    type: params.type ?? "ORBITAL_STATION",
    systemSymbol: "X1-TEST",
    x: params.x,
    y: params.y,
    orbitals: [],
    traits: params.marketplace
      ? [{ symbol: "MARKETPLACE", name: "Market", description: "" }]
      : [],
    isUnderConstruction: false,
  } as const;
}

function makeShip(params: {
  symbol: string;
  waypointSymbol: string;
  status?: "IN_ORBIT" | "DOCKED" | "IN_TRANSIT";
  fuelCapacity?: number;
}) {
  return {
    symbol: params.symbol,
    nav: {
      status: params.status ?? "IN_ORBIT",
      waypointSymbol: params.waypointSymbol,
      flightMode: "CRUISE",
    },
    fuel: {
      capacity: params.fuelCapacity ?? 30,
    },
  } as never;
}

describe("miner-team-policy", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockedGetLatestMarketSnapshot.mockImplementation((waypointSymbol) => {
      if (waypointSymbol === "X1-TEST-M1") {
        return {
          tradeGoods: [
            { symbol: "IRON_ORE", type: "IMPORT", sellPrice: 12 },
            { symbol: "IRON", type: "IMPORT", sellPrice: 22 },
          ],
        } as never;
      }
      if (waypointSymbol === "X1-TEST-M2") {
        return {
          tradeGoods: [
            { symbol: "IRON_ORE", type: "IMPORT", sellPrice: 15 },
            { symbol: "ALUMINUM", type: "IMPORT", sellPrice: 40 },
            { symbol: "FUEL", type: "IMPORT", sellPrice: 5 },
          ],
        } as never;
      }
      return null as never;
    });
  });

  it("builds next team name with incremental suffix", () => {
    const next = buildNextMinerTeamName(["MINER_TEAM_1", "MINER_TEAM_4"]);
    expect(next).toBe("MINER_TEAM_5");
  });

  it("builds next siphon team name with incremental suffix", () => {
    const next = buildNextSiphonTeamName(["SIPHON_TEAM_2", "SIPHON_TEAM_9"]);
    expect(next).toBe("SIPHON_TEAM_10");
  });

  it("classifies contract-local and refine/sell/jettison cargo", () => {
    const disposition = classifyMinerTeamCargo({
      tradeSymbols: ["IRON_ORE", "ALUMINUM_ORE", "URANITE_ORE"],
      baseMarketWaypoint: "X1-TEST-M2",
      localDeliverableTermsBySymbol: new Map([["URANITE_ORE", [{}]]]),
      resetDate: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(disposition.deliverLocalSymbols).toEqual(["URANITE_ORE"]);
    expect(disposition.refineThenSellSymbols).toEqual(["ALUMINUM_ORE"]);
    expect(disposition.refineSellSymbols).toEqual(["ALUMINUM"]);
    expect(disposition.sellRawSymbols).toEqual(["IRON_ORE"]);
    expect(disposition.jettisonSymbols).toEqual([]);
  });

  it("classifies hydrocarbon as refine-to-fuel when fuel is sellable", () => {
    const disposition = classifyMinerTeamCargo({
      tradeSymbols: ["HYDROCARBON"],
      baseMarketWaypoint: "X1-TEST-M2",
      localDeliverableTermsBySymbol: new Map(),
      resetDate: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(disposition.refineThenSellSymbols).toEqual(["HYDROCARBON"]);
    expect(disposition.refineSellSymbols).toEqual(["FUEL"]);
    expect(disposition.sellRawSymbols).toEqual([]);
  });

  it("ranks market bases by profit and local contract bonus", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-M1", x: 0, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-M2", x: 20, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-A1", x: 2, y: 1, type: "ASTEROID" }),
      makeWaypoint({ symbol: "X1-TEST-A2", x: 22, y: -1, type: "ASTEROID_FIELD" }),
    ] as never;

    const candidates = rankMinerTeamBaseCandidates({
      waypoints,
      resetDate: new Date("2026-01-01T00:00:00.000Z"),
      contractDestinationWaypoints: new Set(["X1-TEST-M2"]),
    });

    expect(candidates[0]?.baseMarketWaypoint).toBe("X1-TEST-M2");
    expect(candidates[0]?.baseContractWaypoint).toBe("X1-TEST-M2");
    expect(candidates[0]?.primaryMiningWaypoint).toBe("X1-TEST-A2");
  });

  it("ranks siphon market bases by nearest gas giant", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-M1", x: 0, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-M2", x: 30, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-G1", x: 2, y: 1, type: "GAS_GIANT" }),
      makeWaypoint({ symbol: "X1-TEST-G2", x: 29, y: -2, type: "GAS_GIANT" }),
    ] as never;

    const candidates = rankSiphonTeamBaseCandidates({
      waypoints,
      resetDate: new Date("2026-01-01T00:00:00.000Z"),
      contractDestinationWaypoints: new Set(["X1-TEST-M2"]),
    });

    expect(candidates[0]?.baseMarketWaypoint).toBe("X1-TEST-M2");
    expect(candidates[0]?.primaryMiningWaypoint).toBe("X1-TEST-G2");
  });

  it("requires hauler cruise viability for both loop legs", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-M1", x: 0, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-A1", x: 25, y: 0, type: "ASTEROID" }),
    ] as never;

    const viable = canHaulerOperateCruiseLoop({
      hauler: {
        nav: { flightMode: "CRUISE" },
        fuel: { capacity: 30 },
      } as never,
      waypoints,
      baseMarketWaypoint: "X1-TEST-M1",
      miningWaypoint: "X1-TEST-A1",
    });

    const notViable = canHaulerOperateCruiseLoop({
      hauler: {
        nav: { flightMode: "CRUISE" },
        fuel: { capacity: 10 },
      } as never,
      waypoints,
      baseMarketWaypoint: "X1-TEST-M1",
      miningWaypoint: "X1-TEST-A1",
    });

    expect(viable).toBe(true);
    expect(notViable).toBe(false);
  });

  it("plans team creation with market saturation first, then post-saturation extras", () => {
    const plans = planMinerTeamCreations({
      candidates: [
        {
          baseMarketWaypoint: "X1-TEST-M1",
          baseContractWaypoint: null,
          primaryMiningWaypoint: "X1-TEST-A1",
          profitScore: 100,
        },
        {
          baseMarketWaypoint: "X1-TEST-M2",
          baseContractWaypoint: null,
          primaryMiningWaypoint: "X1-TEST-A2",
          profitScore: 90,
        },
      ],
      existingBaseMarketWaypoints: [],
      existingTeams: [],
      members: [],
      producersPerTeamTarget: 2,
      totalProducerShips: 6,
    });

    expect(plans).toEqual([
      {
        baseMarketWaypoint: "X1-TEST-M1",
        baseContractWaypoint: null,
        primaryMiningWaypoint: "X1-TEST-A1",
        profitScore: 100,
        reason: "market-saturation",
      },
      {
        baseMarketWaypoint: "X1-TEST-M2",
        baseContractWaypoint: null,
        primaryMiningWaypoint: "X1-TEST-A2",
        profitScore: 90,
        reason: "market-saturation",
      },
      {
        baseMarketWaypoint: "X1-TEST-M1",
        baseContractWaypoint: null,
        primaryMiningWaypoint: "X1-TEST-A1",
        profitScore: 100,
        reason: "post-saturation-profit",
      },
    ]);
  });

  it("does not create new teams while existing teams are not full", () => {
    const plans = planMinerTeamCreations({
      candidates: [
        {
          baseMarketWaypoint: "X1-TEST-M1",
          baseContractWaypoint: null,
          primaryMiningWaypoint: "X1-TEST-A1",
          profitScore: 100,
        },
        {
          baseMarketWaypoint: "X1-TEST-M2",
          baseContractWaypoint: null,
          primaryMiningWaypoint: "X1-TEST-A2",
          profitScore: 90,
        },
      ],
      existingBaseMarketWaypoints: ["X1-TEST-M1"],
      existingTeams: [
        {
          id: 1,
          baseMarketWaypoint: "X1-TEST-M1",
          primaryMiningWaypoint: "X1-TEST-A1",
        },
      ],
      members: [{ teamId: 1, memberRole: "MINER" }],
      producersPerTeamTarget: 2,
      totalProducerShips: 4,
    });

    expect(plans).toEqual([]);
  });

  it("reports team fill status from member composition", () => {
    const statuses = evaluateTeamFillStatuses({
      teams: [
        {
          id: 1,
          baseMarketWaypoint: "X1-TEST-M1",
          primaryMiningWaypoint: "X1-TEST-A1",
        },
      ],
      members: [
        { teamId: 1, memberRole: "MINER" },
        { teamId: 1, memberRole: "MINER" },
        { teamId: 1, memberRole: "HAULER" },
      ],
      producersPerTeamTarget: 2,
    });

    expect(statuses).toEqual([
      {
        teamId: 1,
        producerCount: 2,
        haulerCount: 1,
        missingProducers: 0,
        missingHauler: false,
        isFull: true,
      },
    ]);
  });

  it("evaluates team status as ACTIVE only with miners in place and cruise-viable hauler", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-M1", x: 0, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-A1", x: 20, y: 0, type: "ASTEROID" }),
    ] as never;

    const shipBySymbol = new Map([
      ["M-1", makeShip({ symbol: "M-1", waypointSymbol: "X1-TEST-A1" })],
      [
        "H-1",
        makeShip({
          symbol: "H-1",
          waypointSymbol: "X1-TEST-M1",
          fuelCapacity: 25,
        }),
      ],
    ]);

    const active = evaluateMinerTeamStatus({
      team: {
        baseMarketWaypoint: "X1-TEST-M1",
        primaryMiningWaypoint: "X1-TEST-A1",
      },
      members: [
        { shipSymbol: "M-1", memberRole: "MINER" },
        { shipSymbol: "H-1", memberRole: "HAULER" },
      ],
      shipBySymbol,
      waypoints,
    });

    expect(active).toBe("ACTIVE");

    const setupMissingMinerPosition = evaluateMinerTeamStatus({
      team: {
        baseMarketWaypoint: "X1-TEST-M1",
        primaryMiningWaypoint: "X1-TEST-A1",
      },
      members: [
        {
          shipSymbol: "M-1",
          memberRole: "MINER",
        },
        {
          shipSymbol: "H-1",
          memberRole: "HAULER",
        },
      ],
      shipBySymbol: new Map([
        ["M-1", makeShip({ symbol: "M-1", waypointSymbol: "X1-TEST-M1" })],
        [
          "H-1",
          makeShip({
            symbol: "H-1",
            waypointSymbol: "X1-TEST-M1",
            fuelCapacity: 25,
          }),
        ],
      ]),
      waypoints,
    });

    expect(setupMissingMinerPosition).toBe("SETUP");

    const setupNoViableHauler = evaluateMinerTeamStatus({
      team: {
        baseMarketWaypoint: "X1-TEST-M1",
        primaryMiningWaypoint: "X1-TEST-A1",
      },
      members: [
        { shipSymbol: "M-1", memberRole: "MINER" },
        { shipSymbol: "H-1", memberRole: "HAULER" },
      ],
      shipBySymbol: new Map([
        ["M-1", makeShip({ symbol: "M-1", waypointSymbol: "X1-TEST-A1" })],
        [
          "H-1",
          makeShip({
            symbol: "H-1",
            waypointSymbol: "X1-TEST-M1",
            fuelCapacity: 5,
          }),
        ],
      ]),
      waypoints,
    });

    expect(setupNoViableHauler).toBe("SETUP");
  });

  it("evaluates siphon team status as ACTIVE only with siphoners in place and cruise-viable hauler", () => {
    const waypoints = [
      makeWaypoint({ symbol: "X1-TEST-M1", x: 0, y: 0, marketplace: true }),
      makeWaypoint({ symbol: "X1-TEST-G1", x: 20, y: 0, type: "GAS_GIANT" }),
    ] as never;

    const shipBySymbol = new Map([
      ["S-1", makeShip({ symbol: "S-1", waypointSymbol: "X1-TEST-G1" })],
      [
        "H-1",
        makeShip({
          symbol: "H-1",
          waypointSymbol: "X1-TEST-M1",
          fuelCapacity: 25,
        }),
      ],
    ]);

    const active = evaluateSiphonTeamStatus({
      team: {
        baseMarketWaypoint: "X1-TEST-M1",
        primaryMiningWaypoint: "X1-TEST-G1",
      },
      members: [
        { shipSymbol: "S-1", memberRole: "SIPHONER" },
        { shipSymbol: "H-1", memberRole: "HAULER" },
      ],
      shipBySymbol,
      waypoints,
    });

    expect(active).toBe("ACTIVE");
  });
});
