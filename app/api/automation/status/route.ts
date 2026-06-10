import { NextResponse } from "next/server";

import { getDaemonState } from "@/lib/automation/daemon-state";
import { getAutomatedShips, getFleetTasksForShip, getShipRoleRow } from "@/lib/db/fleet";
import type { ShipRole, FleetTask } from "@/lib/automation/types";
import { ensureAutomationLoopRunning, isAutomationLoopRunning } from "@/lib/automation/automation-loop";
import {
  getFleetTeamMembersByTeamIds,
  getFleetTeamMembersByShips,
  getFleetTeamsByIds,
} from "@/lib/db/fleet-teams";
import { PRODUCERS_PER_TEAM_TARGET } from "@/lib/automation/fleet-config";
import { evaluateTeamFillStatuses } from "@/lib/automation/tasks/miner-team-policy";

function teamMemberRoleToShipRole(memberRole: string | null | undefined): ShipRole | null {
  switch (memberRole) {
    case "COMMAND":
    case "MINER":
    case "SIPHONER":
    case "HAULER":
    case "SCOUT":
      return memberRole;
    default:
      return null;
  }
}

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
    const automatedShipSet = new Set(automatedShips);

    const memberships = getFleetTeamMembersByShips(automatedShips);
    const teamIds = [...new Set(memberships.map((member) => member.teamId))];
    const teams = getFleetTeamsByIds(teamIds);
    const teamIdsForSummaries = [...new Set(teams.map((team) => team.id))];
    const teamSummaryMembers = getFleetTeamMembersByTeamIds(teamIdsForSummaries);
    const teamById = new Map(teams.map((team) => [team.id, team]));
    const memberByShip = new Map(
      teamSummaryMembers.map((member) => [member.shipSymbol, member])
    );
    const teamFillStatuses = evaluateTeamFillStatuses({
      teams,
      members: teamSummaryMembers,
      producersPerTeamTarget: PRODUCERS_PER_TEAM_TARGET,
    });
    const teamFillById = new Map(teamFillStatuses.map((status) => [status.teamId, status]));
    const teamMembersByTeamId = new Map<number, typeof teamSummaryMembers>();
    for (const member of teamSummaryMembers) {
      const list = teamMembersByTeamId.get(member.teamId) ?? [];
      list.push(member);
      teamMembersByTeamId.set(member.teamId, list);
    }
    const statusShipSymbols = [...new Set([
      ...automatedShips,
      ...teamSummaryMembers.map((member) => member.shipSymbol),
    ])].sort((a, b) => a.localeCompare(b));

    const ships = statusShipSymbols.map((shipSymbol) => {
      const roleRow = getShipRoleRow(shipSymbol);
      const tasks = getFleetTasksForShip(shipSymbol);
      const currentTask: FleetTask | null =
        tasks.find((t) => t.status === "IN_PROGRESS") ??
        tasks.find((t) => t.status === "ASSIGNED") ??
        null;
      const membership = memberByShip.get(shipSymbol);
      const team = membership ? teamById.get(membership.teamId) : null;
      const persistedRole = roleRow?.role ?? "IDLE";
      const memberRole = teamMemberRoleToShipRole(membership?.memberRole ?? null);
      const role =
        persistedRole !== "IDLE"
          ? persistedRole
          : memberRole ?? persistedRole;

      return {
        shipSymbol,
        automationEnabled: roleRow?.automationEnabled ?? false,
        role,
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
        const members = teamMembersByTeamId.get(team.id) ?? [];
        const automatedProducerCount = members.filter(
          (member) =>
            (member.memberRole === "MINER" || member.memberRole === "SIPHONER") &&
            automatedShipSet.has(member.shipSymbol)
        ).length;
        const automatedHaulerCount = members.filter(
          (member) =>
            member.memberRole === "HAULER" && automatedShipSet.has(member.shipSymbol)
        ).length;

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
          automatedProducerCount,
          haulerCount: fill?.haulerCount ?? 0,
          automatedHaulerCount,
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
