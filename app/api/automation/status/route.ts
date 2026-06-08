import { NextResponse } from "next/server";

import { getDaemonState } from "@/lib/automation/daemon-state";
import { getAutomatedShips, getFleetTasksForShip, getShipRoleRow } from "@/lib/db/fleet";
import type { ShipRole, FleetTask } from "@/lib/automation/types";
import { ensureAutomationLoopRunning, isAutomationLoopRunning } from "@/lib/automation/automation-loop";
import {
  getFleetTeamMembersByShips,
  getFleetTeamsByIds,
} from "@/lib/db/fleet-teams";
import { PRODUCERS_PER_TEAM_TARGET } from "@/lib/automation/fleet-config";
import { evaluateTeamFillStatuses } from "@/lib/automation/tasks/miner-team-policy";

export async function GET() {
  try {
    const canAutoStart =
      process.env.NEXT_RUNTIME === "nodejs" &&
      process.env.AUTOMATION_ENABLED === "true" &&
      Boolean(process.env.SPACETRADERS_TOKEN);

    if (canAutoStart && !isAutomationLoopRunning()) {
      ensureAutomationLoopRunning();
    }

    const daemon = getDaemonState();
    const automatedShips = getAutomatedShips();

    const memberships = getFleetTeamMembersByShips(automatedShips);
    const teamIds = [...new Set(memberships.map((m) => m.teamId))];
    const teams = getFleetTeamsByIds(teamIds);
    const teamById = new Map(teams.map((team) => [team.id, team]));
    const memberByShip = new Map(memberships.map((member) => [member.shipSymbol, member]));
    const teamFillStatuses = evaluateTeamFillStatuses({
      teams,
      members: memberships,
      producersPerTeamTarget: PRODUCERS_PER_TEAM_TARGET,
    });
    const teamFillById = new Map(teamFillStatuses.map((status) => [status.teamId, status]));

    const ships = automatedShips.map((shipSymbol) => {
      const roleRow = getShipRoleRow(shipSymbol);
      const tasks = getFleetTasksForShip(shipSymbol);
      const currentTask: FleetTask | null =
        tasks.find((t) => t.status === "IN_PROGRESS") ??
        tasks.find((t) => t.status === "ASSIGNED") ??
        null;
      const membership = memberByShip.get(shipSymbol);
      const team = membership ? teamById.get(membership.teamId) : null;

      return {
        shipSymbol,
        automationEnabled: roleRow?.automationEnabled ?? false,
        role: (roleRow?.role ?? "IDLE") as ShipRole,
        currentTask,
        teamId: team?.id ?? null,
        teamName: team?.name ?? null,
        teamType: team?.type ?? null,
        teamStatus: team?.status ?? null,
        teamMemberRole: membership?.memberRole ?? null,
        teamBaseMarketWaypoint: team?.baseMarketWaypoint ?? null,
        teamBaseContractWaypoint: team?.baseContractWaypoint ?? null,
        teamPrimaryMiningWaypoint: team?.primaryMiningWaypoint ?? null,
        teamIsFull: team ? (teamFillById.get(team.id)?.isFull ?? false) : null,
        idleTicks: roleRow?.idleTicks ?? 0,
        idleReasonCode: roleRow?.idleReason ?? null,
        lastFailureMessage: roleRow?.lastFailureMessage ?? null,
        failureCount: roleRow?.failureCount ?? 0,
        failureBackoffUntil: roleRow?.failureBackoffUntil ?? null,
      };
    });

    const teamSummaries = teams
      .map((team) => {
        const fill = teamFillById.get(team.id);
        return {
          teamId: team.id,
          teamName: team.name,
          teamType: team.type,
          teamStatus: team.status,
          systemSymbol: team.systemSymbol,
          teamBaseMarketWaypoint: team.baseMarketWaypoint,
          teamPrimaryMiningWaypoint: team.primaryMiningWaypoint,
          producersPerTeamTarget: PRODUCERS_PER_TEAM_TARGET,
          producerCount: fill?.producerCount ?? 0,
          haulerCount: fill?.haulerCount ?? 0,
          missingProducers:
            fill?.missingProducers ?? PRODUCERS_PER_TEAM_TARGET,
          missingHauler: fill?.missingHauler ?? true,
          isFull: fill?.isFull ?? false,
        };
      })
      .sort((a, b) => a.teamName.localeCompare(b.teamName));

    const fullTeams = teamSummaries.filter((team) => team.isFull).length;
    const teamCapacity = {
      totalTeams: teamSummaries.length,
      fullTeams,
      fillingTeams: Math.max(0, teamSummaries.length - fullTeams),
    };

    return NextResponse.json({ daemon, ships, teamSummaries, teamCapacity });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
