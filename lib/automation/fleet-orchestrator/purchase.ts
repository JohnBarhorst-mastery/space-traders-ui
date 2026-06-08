import type { TickContext, ShipRole } from "@/lib/automation/types";
import {
  BOOTSTRAP_CREDIT_FLOOR,
  CREDIT_RESERVE,
  PRODUCERS_PER_TEAM_TARGET,
  PURCHASE_PRIORITY,
} from "@/lib/automation/fleet-config";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getNearestShipyard } from "@/lib/automation/market-intelligence";
import {
  evaluateTeamFillStatuses,
  rankMinerTeamBaseCandidates,
  rankSiphonTeamBaseCandidates,
} from "@/lib/automation/tasks/miner-team-policy";
import { createApiClient } from "@/lib/api/client";
import { getLiveShipyard } from "@/lib/api/queries/shipyard";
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
import { getLatestShipyardSnapshotsForWaypoints } from "@/lib/db/shipyard";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import { buildPurchaseFailureKey } from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  GamePhase,
  Ship,
  Waypoint,
} from "@/lib/automation/fleet-orchestrator/types";
import type {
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

function shouldAssignCommandShipyardIntel(
  missingShipyardSymbols: Set<string>
): boolean {
  return missingShipyardSymbols.size > 0;
}

function preemptCommandHaulTask(taskId: number, shipSymbol: string): void {
  failFleetTask(taskId);
  orchestratorLogger.info("Preempted COMMAND HAUL task for fleet expansion", {
    shipSymbol,
    taskId,
    taskType: "HAUL",
  });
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
  const commandHaulTaskId = currentTask?.type === "HAUL" ? currentTask.id : null;
  if (currentTask && currentTask.type !== "HAUL") return;

  const waypoints =
    getCachedSystemWaypoints(commandFrigate.nav.systemSymbol, ctx.resetDate) ?? [];
  const shipyardWaypoints = waypoints.filter((wp) =>
    wp.traits.some((trait) => trait.symbol === "SHIPYARD")
  );

  if (shipyardWaypoints.length === 0) return;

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

  const maxMinerTeams = rankMinerTeamBaseCandidates({
    waypoints,
    resetDate: ctx.resetDate,
    contractDestinationWaypoints: new Set<string>(),
  }).length;
  const maxSiphonTeams = rankSiphonTeamBaseCandidates({
    waypoints,
    resetDate: ctx.resetDate,
    contractDestinationWaypoints: new Set<string>(),
  }).length;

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
  let selectedShipType = preferredShipTypes[0] ?? fallbackShipType;

  const shipyardSnapshots = getLatestShipyardSnapshotsForWaypoints(
    shipyardWaypoints.map((wp) => wp.symbol),
    ctx.resetDate
  );
  const missingShipyardSymbols = new Set(
    shipyardWaypoints
      .filter((wp) => !shipyardSnapshots.has(wp.symbol))
      .map((wp) => wp.symbol)
  );

  if (shouldAssignCommandShipyardIntel(missingShipyardSymbols)) {
    const route = buildMissingShipyardIntelRoute(
      shipyardWaypoints,
      missingShipyardSymbols
    );

    if (route.length > 0) {
      if (commandHaulTaskId != null) {
        preemptCommandHaulTask(commandHaulTaskId, commandFrigate.symbol);
      }

      const intelTask = createFleetTask({
        type: "ACQUIRE_PRICING_DATA",
        metadata: {
          route,
          routeIndex: 0,
          singlePass: true,
        },
        priority: 9,
      });

      assignFleetTask(intelTask.id, commandFrigate.symbol);
      upsertShipRole(commandFrigate.symbol, {
        role: getRoleForAssignment(commandFrigate.symbol, roleRow?.role ?? "COMMAND"),
        currentTaskId: intelTask.id,
      });

      orchestratorLogger.info("Assigned COMMAND shipyard intel task", {
        shipSymbol: commandFrigate.symbol,
        taskId: intelTask.id,
        taskType: "ACQUIRE_PRICING_DATA",
        targetWaypoints: route.map((target) => target.waypointSymbol),
        reason: "MISSING_SHIPYARD_INTEL",
      });
      return;
    }
  }

  const shipyard = getNearestShipyard(
    shipyardWaypoints,
    commandFrigate.nav.route.destination.x,
    commandFrigate.nav.route.destination.y
  );
  if (!shipyard) return;

  const client = createApiClient(ctx.token);
  const { data: agentData, error: agentErr } = await client.GET("/my/agent");
  if (agentErr || !agentData) return;

  const credits = agentData.data.credits;

  let affordable =
    phase === "BOOTSTRAP"
      ? credits >= BOOTSTRAP_CREDIT_FLOOR * 2
      : credits >= CREDIT_RESERVE * 2;

  let shipyardData: Awaited<ReturnType<typeof getLiveShipyard>> | null = null;
  try {
    shipyardData = await getLiveShipyard(
      ctx.token,
      commandFrigate.nav.systemSymbol,
      shipyard.symbol
    );
  } catch {
    shipyardData = null;
  }

  if (shipyardData?.ships) {
    const listingByShipType = new Map<string, (typeof shipyardData.ships)[number]>(
      shipyardData.ships.map((listing) => [String(listing.type), listing])
    );
    const availableShipType = preferredShipTypes.find((shipType) =>
      listingByShipType.has(shipType)
    );
    if (!availableShipType) return;

    selectedShipType = availableShipType;
    const listing = listingByShipType.get(availableShipType);
    if (!listing) return;

    affordable =
      phase === "BOOTSTRAP"
        ? credits - listing.purchasePrice >= BOOTSTRAP_CREDIT_FLOOR
        : credits - listing.purchasePrice >= CREDIT_RESERVE;
  }

  if (!affordable) return;

  const meta: PurchaseTaskMeta = {
    targetShipyard: shipyard.symbol,
    shipType: selectedShipType,
  };
  const purchaseFailureKey = buildPurchaseFailureKey(
    meta.targetShipyard,
    meta.shipType
  );
  if (isShipTaskInBackoff(commandFrigate.symbol, purchaseFailureKey)) return;

  if (commandHaulTaskId != null) {
    preemptCommandHaulTask(commandHaulTaskId, commandFrigate.symbol);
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
    shipType: selectedShipType,
    targetWaypoint: shipyard.symbol,
    expansionTarget: nextExpansionType ?? "FALLBACK_PRIORITY",
    preferredShipTypes,
  });
}

export const __test_only = {
  buildMissingShipyardIntelRoute,
  shouldAssignCommandShipyardIntel,
  summarizeTeamExpansionStatus,
  chooseNextExpansionTeamType,
  buildPreferredShipTypesForExpansion,
  resolveFallbackShipType,
};
