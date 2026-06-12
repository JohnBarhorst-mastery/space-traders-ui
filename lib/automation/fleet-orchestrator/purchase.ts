import type { TickContext, ShipRole } from "@/lib/automation/types";
import {
  BOOTSTRAP_CREDIT_FLOOR,
  CREDIT_RESERVE,
  MAX_SIPHON_TEAMS_EARLY_PHASE,
  PRODUCERS_PER_TEAM_TARGET,
  PURCHASE_PRIORITY,
} from "@/lib/automation/fleet-config";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getNearestShipyard } from "@/lib/automation/market-intelligence";
import {
  evaluateTeamFillStatuses,
  rankMinerTeamBaseCandidates,
  rankSiphonTeamBaseCandidates,
  countMinerTeamBaseSlots,
} from "@/lib/automation/tasks/miner-team-policy";
import { createApiClient } from "@/lib/api/client";
import {
  getFleetTeamMembers,
  getFleetTeamsBySystem,
} from "@/lib/db/fleet-teams";
import {
  assignFleetTask,
  createFleetTask,
  failFleetTask,
  getFleetTask,
  getShipRoleRow,
  isShipTaskInBackoff,
  upsertShipRole,
} from "@/lib/db/fleet";
import { getLatestShipyardPricingSnapshotsForWaypoints } from "@/lib/db/shipyard";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import { buildPurchaseFailureKey } from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  GamePhase,
  Ship,
  Waypoint,
} from "@/lib/automation/fleet-orchestrator/types";
import type {
  AcquirePricingDataTaskMeta,
  PricingDataRouteTarget,
  PurchaseTaskMeta,
} from "@/lib/automation/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

const MINER_PRODUCER_SHIP_TYPE = "SHIP_MINING_DRONE";
const SIPHON_PRODUCER_SHIP_TYPE = "SHIP_SIPHON_DRONE";
const TEAM_HAULER_SHIP_TYPE = "SHIP_LIGHT_HAULER";

type TeamExpansionType = "MINER" | "SIPHON";

type TeamExpansionStatus = {
  teamType: TeamExpansionType;
  maxTeams: number;
  teamCount: number;
  fullTeamCount: number;
  unfilledTeamCount: number;
  missingProducers: number;
  missingHaulers: number;
  saturated: boolean;
};

interface TryPurchaseNextShipParams {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
  commandShip: Ship | null;
  phase: GamePhase;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
}

interface PurchasePriceResolution {
  shipType: string;
  purchasePrice: number;
}

interface PurchaseTargetResolution extends PurchasePriceResolution {
  targetShipyard: string;
}

function buildMissingShipyardIntelRoute(
  waypoints: Waypoint[],
  missingShipyardSymbols: Set<string>
): PricingDataRouteTarget[] {
  return waypoints
    .filter((wp) => missingShipyardSymbols.has(wp.symbol))
    .sort((a, b) => a.symbol.localeCompare(b.symbol))
    .map((wp) => ({
      waypointSymbol: wp.symbol,
      hasMarket: wp.traits.some((t) => t.symbol === "MARKETPLACE"),
      hasShipyard: true,
    }));
}

function buildShipyardIntelRoute(waypoints: Waypoint[]): PricingDataRouteTarget[] {
  return buildMissingShipyardIntelRoute(
    waypoints,
    new Set(waypoints.map((wp) => wp.symbol))
  );
}

function shouldAssignCommandShipyardIntel(
  missingShipyardSymbols: Set<string>
): boolean {
  return missingShipyardSymbols.size > 0;
}

function isPreemptableCommandTaskType(taskType: string): boolean {
  return (
    taskType === "HAUL" ||
    taskType === "ACQUIRE_PRICING_DATA" ||
    taskType === "SCAN_MARKET"
  );
}

function preemptCommandTask(params: {
  taskId: number;
  shipSymbol: string;
  taskType: string;
}): void {
  const { taskId, shipSymbol, taskType } = params;
  failFleetTask(taskId);
  orchestratorLogger.info("Preempted COMMAND task for fleet expansion", {
    shipSymbol,
    taskId,
    taskType,
  });
}

function isShipyardOnlyIntelRoute(route: PricingDataRouteTarget[]): boolean {
  return route.length > 0 && route.every((target) => target.hasShipyard);
}

function isCommandShipyardIntelTask(task: ReturnType<typeof getFleetTask> | null): boolean {
  if (!task || task.type !== "ACQUIRE_PRICING_DATA") return false;

  try {
    const meta = JSON.parse(task.metadata) as AcquirePricingDataTaskMeta;
    if (!Array.isArray(meta.route) || meta.singlePass === true) return false;
    return isShipyardOnlyIntelRoute(meta.route);
  } catch {
    return false;
  }
}

function summarizeTeamExpansionStatus(params: {
  teamType: TeamExpansionType;
  maxTeams: number;
  fillStatuses: ReturnType<typeof evaluateTeamFillStatuses>;
}): TeamExpansionStatus {
  const { teamType, maxTeams, fillStatuses } = params;

  const teamCount = fillStatuses.length;
  const fullTeamCount = fillStatuses.filter((status) => status.isFull).length;
  const unfilledTeamCount = Math.max(0, teamCount - fullTeamCount);
  const missingProducers = fillStatuses.reduce(
    (sum, status) => sum + status.missingProducers,
    0
  );
  const missingHaulers = fillStatuses.reduce(
    (sum, status) => sum + (status.missingHauler ? 1 : 0),
    0
  );

  return {
    teamType,
    maxTeams,
    teamCount,
    fullTeamCount,
    unfilledTeamCount,
    missingProducers,
    missingHaulers,
    saturated: maxTeams > 0 ? teamCount >= maxTeams : true,
  };
}

function isExpansionActionable(status: TeamExpansionStatus): boolean {
  if (status.maxTeams <= 0) return false;
  return status.unfilledTeamCount > 0 || !status.saturated;
}

function chooseNextExpansionTeamType(params: {
  miner: TeamExpansionStatus;
  siphon: TeamExpansionStatus;
}): TeamExpansionType | null {
  const { miner, siphon } = params;

  const minerActionable = isExpansionActionable(miner);
  const siphonActionable = isExpansionActionable(siphon);

  if (!minerActionable && !siphonActionable) return null;
  if (minerActionable && !siphonActionable) return "MINER";
  if (!minerActionable && siphonActionable) return "SIPHON";

  return miner.fullTeamCount <= siphon.fullTeamCount ? "MINER" : "SIPHON";
}

function buildPreferredShipTypesForExpansion(params: {
  status: TeamExpansionStatus;
  fallbackShipType: string;
}): string[] {
  const { status, fallbackShipType } = params;
  const producerShipType =
    status.teamType === "MINER"
      ? MINER_PRODUCER_SHIP_TYPE
      : SIPHON_PRODUCER_SHIP_TYPE;

  const preferred: string[] = [];

  if (status.unfilledTeamCount > 0) {
    if (status.missingProducers > 0) {
      preferred.push(producerShipType);
    }
    if (status.missingHaulers > 0) {
      preferred.push(TEAM_HAULER_SHIP_TYPE);
    }
  } else if (!status.saturated) {
    preferred.push(producerShipType);
  }

  preferred.push(fallbackShipType);
  return [...new Set(preferred)];
}

function resolveFallbackShipType(automatedShipCount: number): string {
  const indexed = PURCHASE_PRIORITY[automatedShipCount - 1];
  if (indexed) return indexed;

  return (
    PURCHASE_PRIORITY[PURCHASE_PRIORITY.length - 1] ?? MINER_PRODUCER_SHIP_TYPE
  );
}

function resolvePurchaseTargetWithPrice(params: {
  preferredShipTypes: string[];
  liveListings?: ReadonlyArray<{ type: string; purchasePrice: number }>;
  getLastKnownPrice: (shipType: string) => number | null;
}): PurchasePriceResolution | null {
  const { preferredShipTypes, liveListings, getLastKnownPrice } = params;
  if (preferredShipTypes.length === 0) return null;

  if (Array.isArray(liveListings) && liveListings.length > 0) {
    const listingByShipType = new Map<string, { purchasePrice: number }>(
      liveListings.map((listing) => [String(listing.type), listing])
    );

    for (const shipType of preferredShipTypes) {
      const listing = listingByShipType.get(shipType);
      if (!listing) continue;
      return {
        shipType,
        purchasePrice: listing.purchasePrice,
      };
    }

    return null;
  }

  const goalShipType = preferredShipTypes[0];
  const knownPrice = getLastKnownPrice(goalShipType);
  if (knownPrice == null) return null;

  return {
    shipType: goalShipType,
    purchasePrice: knownPrice,
  };
}

function resolvePurchaseTargetFromKnownShipyards(params: {
  preferredShipTypes: string[];
  shipyardWaypoints: Waypoint[];
  listingsByWaypoint: Map<
    string,
    ReadonlyArray<{ type: string; purchasePrice: number }>
  >;
  shipX: number;
  shipY: number;
}): PurchaseTargetResolution | null {
  const {
    preferredShipTypes,
    shipyardWaypoints,
    listingsByWaypoint,
    shipX,
    shipY,
  } = params;

  for (const shipType of preferredShipTypes) {
    const candidates = shipyardWaypoints
      .map((waypoint) => {
        const listings = listingsByWaypoint.get(waypoint.symbol) ?? [];
        const listing = listings.find((item) => item.type === shipType);
        if (!listing) return null;

        const purchasePrice = Number(listing.purchasePrice);
        if (!Number.isFinite(purchasePrice) || purchasePrice <= 0) return null;

        return {
          waypoint,
          purchasePrice,
        };
      })
      .filter((candidate): candidate is { waypoint: Waypoint; purchasePrice: number } =>
        candidate !== null
      );

    if (candidates.length === 0) continue;

    const nearest = getNearestShipyard(
      candidates.map((candidate) => candidate.waypoint),
      shipX,
      shipY
    );
    if (!nearest) continue;

    const selected = candidates.find(
      (candidate) => candidate.waypoint.symbol === nearest.symbol
    );
    if (!selected) continue;

    return {
      shipType,
      purchasePrice: selected.purchasePrice,
      targetShipyard: nearest.symbol,
    };
  }

  return null;
}

function assignCommandShipyardIntelTask(params: {
  commandShip: Ship;
  currentTask: ReturnType<typeof getFleetTask> | null;
  route: PricingDataRouteTarget[];
  fallbackRole: ShipRole;
  getRoleForAssignment: (shipSymbol: string, fallbackRole: ShipRole) => ShipRole;
}): void {
  const { commandShip, currentTask, route, fallbackRole, getRoleForAssignment } =
    params;
  if (route.length === 0) return;
  if (isCommandShipyardIntelTask(currentTask)) return;

  if (currentTask && isPreemptableCommandTaskType(currentTask.type)) {
    preemptCommandTask({
      taskId: currentTask.id,
      shipSymbol: commandShip.symbol,
      taskType: currentTask.type,
    });
  }

  const intelMeta: AcquirePricingDataTaskMeta = {
    route,
    routeIndex: 0,
  };
  const intelTask = createFleetTask({
    type: "ACQUIRE_PRICING_DATA",
    metadata: intelMeta,
  });
  assignFleetTask(intelTask.id, commandShip.symbol);
  upsertShipRole(commandShip.symbol, {
    role: getRoleForAssignment(commandShip.symbol, fallbackRole),
    currentTaskId: intelTask.id,
  });

  orchestratorLogger.info("Assigned COMMAND shipyard intel task", {
    shipSymbol: commandShip.symbol,
    taskId: intelTask.id,
    taskType: "ACQUIRE_PRICING_DATA",
    routeWaypoints: route.length,
  });
}

function canAffordShipPurchase(params: {
  phase: GamePhase;
  credits: number;
  purchasePrice: number;
}): boolean {
  const { phase, credits, purchasePrice } = params;
  return phase === "BOOTSTRAP"
    ? credits - purchasePrice >= BOOTSTRAP_CREDIT_FLOOR
    : credits - purchasePrice >= CREDIT_RESERVE;
}

export async function tryPurchaseNextShip({
  ctx,
  ships,
  automatedSymbols,
  commandShip,
  phase,
  getRoleForAssignment,
}: TryPurchaseNextShipParams): Promise<void> {
  const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
  if (automatedShips.length === 0) return;

  const commandFrigate =
    commandShip && automatedSymbols.has(commandShip.symbol)
      ? commandShip
      : automatedShips.reduce((a, b) => (a.symbol < b.symbol ? a : b));

  const fallbackShipType = resolveFallbackShipType(automatedShips.length);

  const roleRow = getShipRoleRow(commandFrigate.symbol);
  const currentTask =
    roleRow?.currentTaskId != null ? getFleetTask(roleRow.currentTaskId) : null;
  if (currentTask && !isPreemptableCommandTaskType(currentTask.type)) return;

  const waypoints =
    getCachedSystemWaypoints(commandFrigate.nav.systemSymbol, ctx.resetDate) ?? [];
  const shipyardWaypoints = waypoints.filter((wp) =>
    wp.traits.some((trait) => trait.symbol === "SHIPYARD")
  );

  if (shipyardWaypoints.length === 0) return;

  const shipyardIntelRoute = buildShipyardIntelRoute(shipyardWaypoints);

  const minerTeams = getFleetTeamsBySystem(commandFrigate.nav.systemSymbol, "MINER");
  const siphonTeams = getFleetTeamsBySystem(commandFrigate.nav.systemSymbol, "SIPHON");

  const minerTeamMembers = minerTeams.flatMap((team) => getFleetTeamMembers(team.id));
  const siphonTeamMembers = siphonTeams.flatMap((team) => getFleetTeamMembers(team.id));

  const minerFillStatuses = evaluateTeamFillStatuses({
    teams: minerTeams,
    members: minerTeamMembers,
    producersPerTeamTarget: PRODUCERS_PER_TEAM_TARGET,
  });
  const siphonFillStatuses = evaluateTeamFillStatuses({
    teams: siphonTeams,
    members: siphonTeamMembers,
    producersPerTeamTarget: PRODUCERS_PER_TEAM_TARGET,
  });

  const maxMinerTeams = countMinerTeamBaseSlots(waypoints);
  const geographicSiphonMax = rankSiphonTeamBaseCandidates({
    waypoints,
    resetDate: ctx.resetDate,
    contractDestinationWaypoints: new Set<string>(),
  }).length;
  const maxSiphonTeams =
    phase === "MATURE"
      ? geographicSiphonMax
      : Math.min(MAX_SIPHON_TEAMS_EARLY_PHASE, geographicSiphonMax);

  const minerExpansionStatus = summarizeTeamExpansionStatus({
    teamType: "MINER",
    maxTeams: maxMinerTeams,
    fillStatuses: minerFillStatuses,
  });
  const siphonExpansionStatus = summarizeTeamExpansionStatus({
    teamType: "SIPHON",
    maxTeams: maxSiphonTeams,
    fillStatuses: siphonFillStatuses,
  });

  const nextExpansionType = chooseNextExpansionTeamType({
    miner: minerExpansionStatus,
    siphon: siphonExpansionStatus,
  });
  const targetedExpansionStatus =
    nextExpansionType === "MINER"
      ? minerExpansionStatus
      : nextExpansionType === "SIPHON"
      ? siphonExpansionStatus
      : null;
  const preferredShipTypes = targetedExpansionStatus
    ? buildPreferredShipTypesForExpansion({
        status: targetedExpansionStatus,
        fallbackShipType,
      })
    : [fallbackShipType];

  const client = createApiClient(ctx.token);
  const { data: agentData, error: agentErr } = await client.GET("/my/agent");
  if (agentErr || !agentData) return;

  const credits = agentData.data.credits;

  const shipyardPricingSnapshots = getLatestShipyardPricingSnapshotsForWaypoints(
    shipyardWaypoints.map((waypoint) => waypoint.symbol),
    ctx.resetDate
  );
  const listingsByWaypoint = new Map<
    string,
    ReadonlyArray<{ type: string; purchasePrice: number }>
  >();
  for (const [waypointSymbol, snapshot] of shipyardPricingSnapshots.entries()) {
    const listings = (snapshot.shipyard.ships ?? [])
      .map((listing) => ({
        type: String(listing.type),
        purchasePrice: Number(listing.purchasePrice),
      }))
      .filter(
        (listing) =>
          listing.type.length > 0 &&
          Number.isFinite(listing.purchasePrice) &&
          listing.purchasePrice > 0
      );

    if (listings.length > 0) {
      listingsByWaypoint.set(waypointSymbol, listings);
    }
  }

  const resolvedPurchase = resolvePurchaseTargetFromKnownShipyards({
    preferredShipTypes,
    shipyardWaypoints,
    listingsByWaypoint,
    shipX: commandFrigate.nav.route.destination.x,
    shipY: commandFrigate.nav.route.destination.y,
  });
  if (!resolvedPurchase) {
    assignCommandShipyardIntelTask({
      commandShip: commandFrigate,
      currentTask,
      route: shipyardIntelRoute,
      fallbackRole: roleRow?.role ?? "IDLE",
      getRoleForAssignment,
    });
    return;
  }

  if (
    !canAffordShipPurchase({
      phase,
      credits,
      purchasePrice: resolvedPurchase.purchasePrice,
    })
  ) {
    return;
  }

  const meta: PurchaseTaskMeta = {
    targetShipyard: resolvedPurchase.targetShipyard,
    shipType: resolvedPurchase.shipType,
  };
  const purchaseFailureKey = buildPurchaseFailureKey(
    meta.targetShipyard,
    meta.shipType
  );
  if (isShipTaskInBackoff(commandFrigate.symbol, purchaseFailureKey)) return;

  if (currentTask && isPreemptableCommandTaskType(currentTask.type)) {
    preemptCommandTask({
      taskId: currentTask.id,
      shipSymbol: commandFrigate.symbol,
      taskType: currentTask.type,
    });
  }

  const task = createFleetTask({ type: "PURCHASE", metadata: meta, priority: 8 });
  assignFleetTask(task.id, commandFrigate.symbol);
  upsertShipRole(commandFrigate.symbol, {
    role: getRoleForAssignment(commandFrigate.symbol, roleRow?.role ?? "IDLE"),
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned PURCHASE task", {
    shipSymbol: commandFrigate.symbol,
    taskId: task.id,
    taskType: "PURCHASE",
    shipType: resolvedPurchase.shipType,
    targetWaypoint: resolvedPurchase.targetShipyard,
    expansionTarget: nextExpansionType ?? "FALLBACK_PRIORITY",
    preferredShipTypes,
    purchasePrice: resolvedPurchase.purchasePrice,
  });
}

export const __test_only = {
  buildMissingShipyardIntelRoute,
  buildShipyardIntelRoute,
  shouldAssignCommandShipyardIntel,
  isCommandShipyardIntelTask,
  summarizeTeamExpansionStatus,
  chooseNextExpansionTeamType,
  buildPreferredShipTypesForExpansion,
  resolveFallbackShipType,
  resolvePurchaseTargetWithPrice,
  resolvePurchaseTargetFromKnownShipyards,
  canAffordShipPurchase,
};
