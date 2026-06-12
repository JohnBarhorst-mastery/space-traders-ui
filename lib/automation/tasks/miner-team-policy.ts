import type { components } from "@/lib/api/types";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { MINEABLE_GOODS } from "@/lib/mining-utils";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

export type TeamCargoDisposition = {
  deliverLocalSymbols: string[];
  refineThenSellSymbols: string[];
  refineSellSymbols: string[];
  sellRawSymbols: string[];
  jettisonSymbols: string[];
};

const EXTRACTABLE_TYPES = new Set<components["schemas"]["WaypointType"]>([
  "ASTEROID",
  "ASTEROID_FIELD",
  "ENGINEERED_ASTEROID",
  "DEBRIS_FIELD",
]);

const SIPHONABLE_TYPES = new Set<components["schemas"]["WaypointType"]>([
  "GAS_GIANT",
]);

const REFINED_FROM_ORE = new Set<string>([
  "IRON",
  "COPPER",
  "SILVER",
  "GOLD",
  "ALUMINUM",
  "PLATINUM",
  "URANITE",
  "MERITIUM",
]);

const ORE_TO_REFINED: Record<string, string> = {
  IRON_ORE: "IRON",
  COPPER_ORE: "COPPER",
  SILVER_ORE: "SILVER",
  GOLD_ORE: "GOLD",
  ALUMINUM_ORE: "ALUMINUM",
  PLATINUM_ORE: "PLATINUM",
  URANITE_ORE: "URANITE",
  MERITIUM_ORE: "MERITIUM",
  HYDROCARBON: "FUEL",
};

/**
 * Flat bonus added to a market's profit score for each distinct miner-produce
 * trade good type it will buy (IMPORT or EXCHANGE). Rewards breadth — a
 * market that buys 6 ore types beats one that buys 1 expensive ore, all else
 * being equal.
 */
const MINER_DIVERSITY_BONUS_PER_TYPE = 1_500;

export type MinerTeamBaseCandidate = {
  baseMarketWaypoint: string;
  baseContractWaypoint: string | null;
  primaryMiningWaypoint: string;
  profitScore: number;
};

export type MinerTeamCreationReason =
  | "market-saturation"
  | "post-saturation-profit";

export type MinerTeamCreationPlan = MinerTeamBaseCandidate & {
  reason: MinerTeamCreationReason;
};

type TeamLike = {
  id: number;
  baseMarketWaypoint: string;
  primaryMiningWaypoint: string;
};

type TeamMemberLike = {
  teamId: number;
  memberRole: string;
};

export type TeamFillStatus = {
  teamId: number;
  producerCount: number;
  haulerCount: number;
  missingProducers: number;
  missingHauler: boolean;
  isFull: boolean;
};

function hasMarketplace(waypoint: Waypoint): boolean {
  return waypoint.traits.some((trait) => trait.symbol === "MARKETPLACE");
}

/**
 * Assesses how valuable a market is as a MINER team base.
 *
 * Returns:
 *   goodsCount — total distinct miner-produce types the market will buy
 *                (IMPORT or EXCHANGE), uncapped. Used for exclusion (0 means
 *                no point basing here) and the diversity bonus.
 *   score      — price-weighted sum of the top-6 miner goods by sell price,
 *                plus a flat diversity bonus per type (goodsCount × 1 500).
 */
function getMinerMarketAssessment(
  marketWaypointSymbol: string,
  resetDate: Date
): { score: number; goodsCount: number } {
  const snapshot = getLatestMarketSnapshot(marketWaypointSymbol, resetDate);
  if (!snapshot?.tradeGoods) return { score: 0, goodsCount: 0 };

  const allMinerGoods = snapshot.tradeGoods
    .filter((good) => good.type === "IMPORT" || good.type === "EXCHANGE")
    .filter(
      (good) =>
        MINEABLE_GOODS.has(good.symbol) || REFINED_FROM_ORE.has(good.symbol)
    );

  const goodsCount = allMinerGoods.length;
  if (goodsCount === 0) return { score: 0, goodsCount: 0 };

  const topSix = allMinerGoods.sort((a, b) => b.sellPrice - a.sellPrice).slice(0, 6);

  const priceScore = topSix.reduce((sum, good, index) => {
    const weight = 1 - index * 0.12;
    return sum + Math.max(0, good.sellPrice) * Math.max(0.35, weight);
  }, 0);

  return { score: priceScore + goodsCount * MINER_DIVERSITY_BONUS_PER_TYPE, goodsCount };
}

function pickNearestWaypointBySymbolSet(params: {
  from: Waypoint;
  waypointsBySymbol: Map<string, Waypoint>;
  symbols: Set<string>;
}): string | null {
  const { from, waypointsBySymbol, symbols } = params;
  let best: { symbol: string; distance: number } | null = null;

  for (const symbol of symbols) {
    const waypoint = waypointsBySymbol.get(symbol);
    if (!waypoint) continue;

    const distance = calcDistance(from.x, from.y, waypoint.x, waypoint.y);
    if (!best || distance < best.distance) {
      best = { symbol, distance };
    }
  }

  return best?.symbol ?? null;
}

function pickNearestMiningWaypoint(baseMarket: Waypoint, waypoints: Waypoint[]): string | null {
  const extractables = waypoints.filter((waypoint) =>
    EXTRACTABLE_TYPES.has(waypoint.type)
  );
  if (extractables.length === 0) return null;

  const nearest = extractables
    .map((waypoint) => ({
      symbol: waypoint.symbol,
      distance: calcDistance(baseMarket.x, baseMarket.y, waypoint.x, waypoint.y),
    }))
    .sort((a, b) => a.distance - b.distance || a.symbol.localeCompare(b.symbol))[0];

  return nearest?.symbol ?? null;
}

function pickNearestSiphonWaypoint(baseMarket: Waypoint, waypoints: Waypoint[]): string | null {
  const siphonables = waypoints.filter((waypoint) =>
    SIPHONABLE_TYPES.has(waypoint.type)
  );
  if (siphonables.length === 0) return null;

  const nearest = siphonables
    .map((waypoint) => ({
      symbol: waypoint.symbol,
      distance: calcDistance(baseMarket.x, baseMarket.y, waypoint.x, waypoint.y),
    }))
    .sort((a, b) => a.distance - b.distance || a.symbol.localeCompare(b.symbol))[0];

  return nearest?.symbol ?? null;
}

/**
 * Returns the number of marketplace waypoints in the system that are paired
 * with at least one extractable waypoint — i.e. the maximum number of MINER
 * teams the system's geography can support.
 *
 * Intentionally does NOT require market snapshot data. Markets that have never
 * been visited still count as potential future base slots. Use this for
 * capacity planning in purchase decisions.
 *
 * Use rankMinerTeamBaseCandidates (which does require snapshot data) for
 * actual team creation ranking.
 */
export function countMinerTeamBaseSlots(waypoints: Waypoint[]): number {
  return waypoints
    .filter((waypoint) => hasMarketplace(waypoint))
    .filter((market) => pickNearestMiningWaypoint(market, waypoints) !== null)
    .length;
}

export function rankMinerTeamBaseCandidates(params: {
  waypoints: Waypoint[];
  resetDate: Date;
  contractDestinationWaypoints: Set<string>;
}): MinerTeamBaseCandidate[] {
  const { waypoints, resetDate, contractDestinationWaypoints } = params;
  const waypointBySymbol = new Map(waypoints.map((waypoint) => [waypoint.symbol, waypoint]));

  const markets = waypoints.filter((waypoint) => hasMarketplace(waypoint));

  return markets
    .map((market) => {
      const primaryMiningWaypoint = pickNearestMiningWaypoint(market, waypoints);
      if (!primaryMiningWaypoint) return null;

      const sameLocationContract = contractDestinationWaypoints.has(market.symbol)
        ? market.symbol
        : null;

      const nearbyContract = sameLocationContract
        ? sameLocationContract
        : pickNearestWaypointBySymbolSet({
            from: market,
            waypointsBySymbol: waypointBySymbol,
            symbols: contractDestinationWaypoints,
          });

      const { score: marketProfitScore, goodsCount: miningGoodsCount } =
        getMinerMarketAssessment(market.symbol, resetDate);

      // Exclude markets that buy none of the cargo MINER ships produce.
      if (miningGoodsCount === 0) return null;

      const contractBonus = sameLocationContract ? 25_000 : nearbyContract ? 5_000 : 0;

      return {
        baseMarketWaypoint: market.symbol,
        baseContractWaypoint: nearbyContract,
        primaryMiningWaypoint,
        profitScore: marketProfitScore + contractBonus,
      } satisfies MinerTeamBaseCandidate;
    })
    .filter((candidate): candidate is MinerTeamBaseCandidate => candidate !== null)
    .sort(
      (a, b) =>
        b.profitScore - a.profitScore ||
        a.baseMarketWaypoint.localeCompare(b.baseMarketWaypoint)
    );
}

export function rankSiphonTeamBaseCandidates(params: {
  waypoints: Waypoint[];
  resetDate: Date;
  contractDestinationWaypoints: Set<string>;
}): MinerTeamBaseCandidate[] {
  const { waypoints, resetDate, contractDestinationWaypoints } = params;
  const waypointBySymbol = new Map(waypoints.map((waypoint) => [waypoint.symbol, waypoint]));

  const markets = waypoints.filter((waypoint) => hasMarketplace(waypoint));

  return markets
    .map((market) => {
      const primarySiphonWaypoint = pickNearestSiphonWaypoint(market, waypoints);
      if (!primarySiphonWaypoint) return null;

      const sameLocationContract = contractDestinationWaypoints.has(market.symbol)
        ? market.symbol
        : null;

      const nearbyContract = sameLocationContract
        ? sameLocationContract
        : pickNearestWaypointBySymbolSet({
            from: market,
            waypointsBySymbol: waypointBySymbol,
            symbols: contractDestinationWaypoints,
          });

      const { score: marketProfitScore } = getMinerMarketAssessment(market.symbol, resetDate);
      const contractBonus = sameLocationContract ? 25_000 : nearbyContract ? 5_000 : 0;

      return {
        baseMarketWaypoint: market.symbol,
        baseContractWaypoint: nearbyContract,
        primaryMiningWaypoint: primarySiphonWaypoint,
        profitScore: marketProfitScore + contractBonus,
      } satisfies MinerTeamBaseCandidate;
    })
    .filter((candidate): candidate is MinerTeamBaseCandidate => candidate !== null)
    .sort(
      (a, b) =>
        b.profitScore - a.profitScore ||
        a.baseMarketWaypoint.localeCompare(b.baseMarketWaypoint)
    );
}

export function planMinerTeamCreations(params: {
  candidates: MinerTeamBaseCandidate[];
  existingBaseMarketWaypoints: string[];
  existingTeams: TeamLike[];
  members: TeamMemberLike[];
  producersPerTeamTarget: number;
  totalProducerShips: number;
}): MinerTeamCreationPlan[] {
  const {
    candidates,
    existingBaseMarketWaypoints,
    existingTeams,
    members,
    producersPerTeamTarget,
    totalProducerShips,
  } = params;

  const statuses = evaluateTeamFillStatuses({
    teams: existingTeams,
    members,
    producersPerTeamTarget,
  });

  const allExistingTeamsAreFull = statuses.every((status) => status.isFull);
  const requiredTeamsFromProducers = Math.max(
    1,
    Math.ceil(totalProducerShips / producersPerTeamTarget)
  );
  const desiredTeamCount =
    existingTeams.length === 0
      ? requiredTeamsFromProducers
      : allExistingTeamsAreFull
      ? Math.max(existingTeams.length, requiredTeamsFromProducers)
      : existingTeams.length;

  let teamsToCreate = Math.max(0, desiredTeamCount - existingTeams.length);
  if (teamsToCreate <= 0) return [];

  const marketsWithTeam = new Set(existingBaseMarketWaypoints);
  const plans: MinerTeamCreationPlan[] = [];

  for (const candidate of candidates) {
    if (teamsToCreate <= 0) break;
    if (marketsWithTeam.has(candidate.baseMarketWaypoint)) continue;

    plans.push({
      ...candidate,
      reason: "market-saturation",
    });
    marketsWithTeam.add(candidate.baseMarketWaypoint);
    teamsToCreate -= 1;
  }

  for (const candidate of candidates) {
    if (teamsToCreate <= 0) break;

    plans.push({
      ...candidate,
      reason: "post-saturation-profit",
    });
    teamsToCreate -= 1;
  }

  return plans;
}

export function evaluateTeamFillStatuses(params: {
  teams: TeamLike[];
  members: TeamMemberLike[];
  producersPerTeamTarget: number;
}): TeamFillStatus[] {
  const { teams, members, producersPerTeamTarget } = params;

  const membersByTeam = new Map<number, TeamMemberLike[]>();
  for (const member of members) {
    const list = membersByTeam.get(member.teamId) ?? [];
    list.push(member);
    membersByTeam.set(member.teamId, list);
  }

  return teams.map((team) => {
    const teamMembers = membersByTeam.get(team.id) ?? [];
    const producerCount = teamMembers.filter(
      (member) =>
        member.memberRole === "MINER" || member.memberRole === "SIPHONER"
    ).length;
    const haulerCount = teamMembers.filter((member) => member.memberRole === "HAULER").length;
    const missingProducers = Math.max(0, producersPerTeamTarget - producerCount);
    const missingHauler = haulerCount < 1;

    return {
      teamId: team.id,
      producerCount,
      haulerCount,
      missingProducers,
      missingHauler,
      isFull: missingProducers === 0 && !missingHauler,
    };
  });
}

export function canHaulerOperateCruiseLoop(params: {
  hauler: Ship;
  waypoints: Waypoint[];
  baseMarketWaypoint: string;
  miningWaypoint: string;
}): boolean {
  const { hauler, waypoints, baseMarketWaypoint, miningWaypoint } = params;
  const waypointBySymbol = new Map(waypoints.map((waypoint) => [waypoint.symbol, waypoint]));
  const baseMarket = waypointBySymbol.get(baseMarketWaypoint);
  const mining = waypointBySymbol.get(miningWaypoint);
  if (!baseMarket || !mining) return false;

  const toMiningDistance = calcDistance(baseMarket.x, baseMarket.y, mining.x, mining.y);
  const toBaseDistance = calcDistance(mining.x, mining.y, baseMarket.x, baseMarket.y);

  const toMiningFuel = calcFuelCost(toMiningDistance, "CRUISE");
  const toBaseFuel = calcFuelCost(toBaseDistance, "CRUISE");

  return toMiningFuel <= hauler.fuel.capacity && toBaseFuel <= hauler.fuel.capacity;
}

export function evaluateMinerTeamStatus(params: {
  team: {
    baseMarketWaypoint: string;
    primaryMiningWaypoint: string;
  };
  members: Array<{
    shipSymbol: string;
    memberRole: string;
  }>;
  shipBySymbol: Map<string, Ship>;
  waypoints: Waypoint[];
}): "SETUP" | "ACTIVE" {
  const { team, members, shipBySymbol, waypoints } = params;

  const minerMembers = members.filter((member) => member.memberRole === "MINER");
  if (minerMembers.length === 0) return "SETUP";

  const minersInPosition = minerMembers.every((member) => {
    const ship = shipBySymbol.get(member.shipSymbol);
    if (!ship) return false;

    return (
      ship.nav.status === "IN_TRANSIT" ||
      ship.nav.waypointSymbol === team.primaryMiningWaypoint
    );
  });

  if (!minersInPosition) return "SETUP";

  const activeHauler = members
    .filter((member) => member.memberRole === "HAULER")
    .some((member) => {
      const ship = shipBySymbol.get(member.shipSymbol);
      if (!ship) return false;

      return canHaulerOperateCruiseLoop({
        hauler: ship,
        waypoints,
        baseMarketWaypoint: team.baseMarketWaypoint,
        miningWaypoint: team.primaryMiningWaypoint,
      });
    });

  return activeHauler ? "ACTIVE" : "SETUP";
}

export function evaluateSiphonTeamStatus(params: {
  team: {
    baseMarketWaypoint: string;
    primaryMiningWaypoint: string;
  };
  members: Array<{
    shipSymbol: string;
    memberRole: string;
  }>;
  shipBySymbol: Map<string, Ship>;
  waypoints: Waypoint[];
}): "SETUP" | "ACTIVE" {
  const { team, members, shipBySymbol, waypoints } = params;

  const siphonerMembers = members.filter(
    (member) => member.memberRole === "SIPHONER"
  );
  if (siphonerMembers.length === 0) return "SETUP";

  const siphonersInPosition = siphonerMembers.every((member) => {
    const ship = shipBySymbol.get(member.shipSymbol);
    if (!ship) return false;

    return (
      ship.nav.status === "IN_TRANSIT" ||
      ship.nav.waypointSymbol === team.primaryMiningWaypoint
    );
  });

  if (!siphonersInPosition) return "SETUP";

  const activeHauler = members
    .filter((member) => member.memberRole === "HAULER")
    .some((member) => {
      const ship = shipBySymbol.get(member.shipSymbol);
      if (!ship) return false;

      return canHaulerOperateCruiseLoop({
        hauler: ship,
        waypoints,
        baseMarketWaypoint: team.baseMarketWaypoint,
        miningWaypoint: team.primaryMiningWaypoint,
      });
    });

  return activeHauler ? "ACTIVE" : "SETUP";
}

export function buildNextMinerTeamName(existingNames: string[]): string {
  const prefix = "MINER_TEAM_";
  let max = 0;

  for (const name of existingNames) {
    if (!name.startsWith(prefix)) continue;
    const n = Number.parseInt(name.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }

  return `${prefix}${max + 1}`;
}

export function buildNextSiphonTeamName(existingNames: string[]): string {
  const prefix = "SIPHON_TEAM_";
  let max = 0;

  for (const name of existingNames) {
    if (!name.startsWith(prefix)) continue;
    const n = Number.parseInt(name.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }

  return `${prefix}${max + 1}`;
}

function buildSellableAtMarketSet(
  baseMarketWaypoint: string,
  resetDate: Date
): Set<string> {
  const snapshot = getLatestMarketSnapshot(baseMarketWaypoint, resetDate);
  if (!snapshot?.tradeGoods) return new Set<string>();

  return new Set(
    snapshot.tradeGoods
      .filter((good) => good.type === "IMPORT" || good.type === "EXCHANGE")
      .map((good) => good.symbol)
  );
}

export function classifyMinerTeamCargo(params: {
  tradeSymbols: string[];
  baseMarketWaypoint: string;
  localDeliverableTermsBySymbol: Map<string, unknown[]>;
  resetDate: Date;
}): TeamCargoDisposition {
  const { tradeSymbols, baseMarketWaypoint, localDeliverableTermsBySymbol, resetDate } =
    params;

  const sellable = buildSellableAtMarketSet(baseMarketWaypoint, resetDate);

  const deliverLocalSymbols: string[] = [];
  const refineThenSellSymbols: string[] = [];
  const refineSellSymbols: string[] = [];
  const sellRawSymbols: string[] = [];
  const jettisonSymbols: string[] = [];

  for (const symbol of [...new Set(tradeSymbols)]) {
    if (localDeliverableTermsBySymbol.has(symbol)) {
      deliverLocalSymbols.push(symbol);
      continue;
    }

    const refined = ORE_TO_REFINED[symbol];
    if (refined && sellable.has(refined)) {
      refineThenSellSymbols.push(symbol);
      refineSellSymbols.push(refined);
      continue;
    }

    if (sellable.has(symbol)) {
      sellRawSymbols.push(symbol);
      continue;
    }

    jettisonSymbols.push(symbol);
  }

  return {
    deliverLocalSymbols,
    refineThenSellSymbols,
    refineSellSymbols,
    sellRawSymbols,
    jettisonSymbols,
  };
}
