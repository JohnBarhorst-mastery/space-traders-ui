import type { TickContext } from "@/lib/automation/types";
import {
  DEDICATED_HAULER_MIN_CARGO_CAPACITY,
  DEDICATED_HAULER_MIN_FUEL_CAPACITY,
} from "@/lib/automation/fleet-config";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  buildNextMinerTeamName,
  buildNextSiphonTeamName,
  evaluateMinerTeamStatus,
  evaluateSiphonTeamStatus,
  planMinerTeamCreations,
  rankMinerTeamBaseCandidates,
  rankSiphonTeamBaseCandidates,
} from "@/lib/automation/tasks/miner-team-policy";
import {
  getShipRoleRow,
} from "@/lib/db/fleet";
import {
  createFleetTeam,
  getAllFleetTeamNames,
  getFleetTeamMembers,
  getFleetTeamMembersByShips,
  getFleetTeamsBySystem,
  updateFleetTeamRouting,
  updateFleetTeamStatus,
  upsertFleetTeamMember,
} from "@/lib/db/fleet-teams";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { calcDistance } from "@/lib/nav-estimates";
import {
  hasGasProcessor,
  hasGasSiphon,
  hasMiningLaser,
} from "@/lib/ship-capabilities";

import { getSystemFromWaypointSymbol } from "@/lib/automation/fleet-orchestrator/helpers";
import type {
  ContractSnapshot,
  Ship,
} from "@/lib/automation/fleet-orchestrator/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

function hasSiphonCapabilities(ship: Ship): boolean {
  return hasGasSiphon(ship) && hasGasProcessor(ship);
}

function isDedicatedHaulerShip(
  ship: Ship,
  roleHint: string | undefined,
  minCargoCapacity: number,
  minFuelCapacity: number
): boolean {
  if (roleHint === "HAULER") return true;
  if (hasMiningLaser(ship) || hasGasSiphon(ship)) return false;
  return (
    ship.cargo.capacity >= minCargoCapacity &&
    ship.fuel.capacity >= minFuelCapacity
  );
}

function buildContractDestinationsBySystem(
  contracts: ContractSnapshot
): Map<string, Set<string>> {
  const bySystem = new Map<string, Set<string>>();

  for (const contract of contracts) {
    if (!contract.accepted || contract.fulfilled) continue;
    for (const term of contract.terms.deliver ?? []) {
      const systemSymbol = getSystemFromWaypointSymbol(term.destinationSymbol);
      if (!systemSymbol) continue;
      const set = bySystem.get(systemSymbol) ?? new Set<string>();
      set.add(term.destinationSymbol);
      bySystem.set(systemSymbol, set);
    }
  }

  return bySystem;
}

function groupShipsBySystem(ships: Ship[]): Map<string, Ship[]> {
  const shipsBySystem = new Map<string, Ship[]>();
  for (const ship of ships) {
    const list = shipsBySystem.get(ship.nav.systemSymbol) ?? [];
    list.push(ship);
    shipsBySystem.set(ship.nav.systemSymbol, list);
  }
  return shipsBySystem;
}

interface SyncTeamParams {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
  commandShipSymbol: string | null;
  getContractsSnapshot: () => Promise<ContractSnapshot>;
}

export async function syncMinerTeams({
  ctx,
  ships,
  automatedSymbols,
  commandShipSymbol,
  getContractsSnapshot,
}: SyncTeamParams): Promise<void> {
  // Respect strategy toggle — skip entirely when miner teams are disabled.
  if (!ctx.settings.fleet.minerTeamsEnabled) return;

  const automatedShips = ships.filter((ship) => automatedSymbols.has(ship.symbol));
  if (automatedShips.length === 0) return;

  let contracts: ContractSnapshot = [];
  try {
    contracts = await getContractsSnapshot();
  } catch {
    contracts = [];
  }

  const contractDestinationsBySystem = buildContractDestinationsBySystem(contracts);
  const shipsBySystem = groupShipsBySystem(automatedShips);

  // Collect ALL existing MINER team names globally before the per-system loop.
  // fleet_teams.name has a global UNIQUE constraint (not scoped per-system), so
  // name generation must be aware of every name in the DB — not just the names
  // in the current system — to avoid constraint violations when ships exist in
  // multiple systems simultaneously.
  const globalMinerTeamNames = getAllFleetTeamNames("MINER");

  for (const [systemSymbol, systemShips] of shipsBySystem.entries()) {
    const waypoints = getCachedSystemWaypoints(systemSymbol, ctx.resetDate);
    if (!waypoints) continue;

    const candidates = rankMinerTeamBaseCandidates({
      waypoints,
      resetDate: ctx.resetDate,
      contractDestinationWaypoints:
        contractDestinationsBySystem.get(systemSymbol) ?? new Set<string>(),
    });
    if (candidates.length === 0) continue;

    const minerShips = systemShips
      .filter((ship) => ship.symbol !== commandShipSymbol)
      .filter((ship) => hasMiningLaser(ship))
      .filter((ship) => !hasSiphonCapabilities(ship))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));

    if (minerShips.length === 0) continue;

    const existingTeams = getFleetTeamsBySystem(systemSymbol, "MINER");
    // Seed from global names so generated names never collide with teams in
    // other systems. The push() inside the creation loop handles in-tick dedup.
    const existingNames = [...globalMinerTeamNames];
    const existingMembers = getFleetTeamMembersByShips(
      systemShips
        .filter((ship) => ship.symbol !== commandShipSymbol)
        .map((ship) => ship.symbol)
    );

    const creationPlans = planMinerTeamCreations({
      candidates,
      existingBaseMarketWaypoints: existingTeams.map(
        (team) => team.baseMarketWaypoint
      ),
      existingTeams,
      members: existingMembers,
      producersPerTeamTarget: ctx.settings.fleet.producersPerTeamTarget,
      totalProducerShips: minerShips.length,
    });

    for (const plan of creationPlans) {
      const teamName = buildNextMinerTeamName(existingNames);
      existingNames.push(teamName);

      createFleetTeam({
        name: teamName,
        type: "MINER",
        status: "SETUP",
        systemSymbol,
        baseMarketWaypoint: plan.baseMarketWaypoint,
        baseContractWaypoint: plan.baseContractWaypoint,
        primaryMiningWaypoint: plan.primaryMiningWaypoint,
      });

      orchestratorLogger.info("Created MINER team", {
        systemSymbol,
        teamName,
        baseMarketWaypoint: plan.baseMarketWaypoint,
        primaryMiningWaypoint: plan.primaryMiningWaypoint,
        reason: plan.reason,
      });
    }

    const teams = getFleetTeamsBySystem(systemSymbol, "MINER");
    if (teams.length === 0) continue;

    const teamById = new Map(teams.map((team) => [team.id, team]));
    const memberRows = getFleetTeamMembersByShips(minerShips.map((ship) => ship.symbol));
    const existingTeamForMiner = new Map(
      memberRows.map((row) => [row.shipSymbol, row.teamId])
    );
    const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));

    // Lookup profit score for each team from the ranked candidates list.
    const candidateByMarket = new Map(
      candidates.map((candidate) => [candidate.baseMarketWaypoint, candidate])
    );

    // Track running producer count per team so full teams are skipped and
    // the highest-profit team saturates before lower-ranked teams receive members.
    const runningProducerCount = new Map<number, number>();
    for (const row of memberRows) {
      if (row.memberRole !== "MINER") continue;
      runningProducerCount.set(row.teamId, (runningProducerCount.get(row.teamId) ?? 0) + 1);
    }

    for (const miner of minerShips) {
      const existingTeamId = existingTeamForMiner.get(miner.symbol);
      if (existingTeamId && teamById.has(existingTeamId)) continue;

      const minerX = miner.nav.route.destination.x;
      const minerY = miner.nav.route.destination.y;

      const bestTeam = teams
        // Only consider teams that still have capacity.
        .filter((team) => (runningProducerCount.get(team.id) ?? 0) < ctx.settings.fleet.producersPerTeamTarget)
        .map((team) => {
          const miningWaypoint = waypointBySymbol.get(team.primaryMiningWaypoint);
          if (!miningWaypoint) return null;

          const candidate = candidateByMarket.get(team.baseMarketWaypoint);
          return {
            team,
            profitScore: candidate?.profitScore ?? 0,
            distance: calcDistance(minerX, minerY, miningWaypoint.x, miningWaypoint.y),
          };
        })
        .filter(
          (entry): entry is { team: (typeof teams)[number]; profitScore: number; distance: number } =>
            entry !== null
        )
        // Highest-profit team first; distance and name break ties.
        .sort(
          (a, b) =>
            b.profitScore - a.profitScore ||
            a.distance - b.distance ||
            a.team.name.localeCompare(b.team.name)
        )[0];

      if (!bestTeam) continue;

      upsertFleetTeamMember({
        teamId: bestTeam.team.id,
        shipSymbol: miner.symbol,
        memberRole: "MINER",
      });
      runningProducerCount.set(
        bestTeam.team.id,
        (runningProducerCount.get(bestTeam.team.id) ?? 0) + 1
      );
    }

    const haulerCandidates = systemShips
      .filter((ship) => ship.symbol !== commandShipSymbol)
      .filter((ship) => !hasMiningLaser(ship) && !hasSiphonCapabilities(ship))
      .filter((ship) =>
        isDedicatedHaulerShip(
          ship,
          getShipRoleRow(ship.symbol)?.role,
          DEDICATED_HAULER_MIN_CARGO_CAPACITY,
          DEDICATED_HAULER_MIN_FUEL_CAPACITY
        )
      )
      .sort((a, b) => a.symbol.localeCompare(b.symbol));

    const currentMemberships = getFleetTeamMembersByShips(
      [...minerShips.map((s) => s.symbol), ...haulerCandidates.map((s) => s.symbol)]
    );
    const existingHaulerByTeam = new Map<number, string>();
    const assignedHaulerShips = new Set<string>();
    for (const member of currentMemberships) {
      if (member.memberRole !== "HAULER") continue;
      existingHaulerByTeam.set(member.teamId, member.shipSymbol);
      assignedHaulerShips.add(member.shipSymbol);
    }

    for (const member of currentMemberships) {
      if (member.memberRole !== "MINER") continue;
      if (!teamById.has(member.teamId)) continue;

      const minerShip = systemShips.find((ship) => ship.symbol === member.shipSymbol);
      if (!minerShip) continue;

      const team = teamById.get(member.teamId);
      if (!team) continue;

      if (
        team.primaryMiningWaypoint !== minerShip.nav.waypointSymbol &&
        minerShip.nav.status !== "IN_TRANSIT"
      ) {
        updateFleetTeamStatus(team.id, "SETUP");
      }
    }

    for (const team of teams) {
      if (existingHaulerByTeam.has(team.id)) continue;

      const bestHauler = haulerCandidates
        .filter((ship) => !assignedHaulerShips.has(ship.symbol))
        .map((ship) => {
          const baseWp = waypointBySymbol.get(team.baseMarketWaypoint);
          if (!baseWp) return null;
          const shipX = ship.nav.route.destination.x;
          const shipY = ship.nav.route.destination.y;
          return {
            ship,
            distance: calcDistance(shipX, shipY, baseWp.x, baseWp.y),
          };
        })
        .filter((entry): entry is { ship: Ship; distance: number } => entry !== null)
        .sort((a, b) => a.distance - b.distance || a.ship.symbol.localeCompare(b.ship.symbol))[0];

      if (!bestHauler) continue;

      upsertFleetTeamMember({
        teamId: team.id,
        shipSymbol: bestHauler.ship.symbol,
        memberRole: "HAULER",
      });
      assignedHaulerShips.add(bestHauler.ship.symbol);
    }

    const systemShipBySymbol = new Map(systemShips.map((ship) => [ship.symbol, ship]));
    for (const team of teams) {
      const members = getFleetTeamMembers(team.id);
      if (team.baseContractWaypoint) {
        const hasLocalContractWaypoint = waypoints.some(
          (wp) => wp.symbol === team.baseContractWaypoint
        );
        if (!hasLocalContractWaypoint) {
          updateFleetTeamRouting(team.id, { baseContractWaypoint: null });
          team.baseContractWaypoint = null;
        }
      }
      const desiredStatus = evaluateMinerTeamStatus({
        team,
        members,
        shipBySymbol: systemShipBySymbol,
        waypoints,
      });
      if (team.status !== desiredStatus) {
        updateFleetTeamStatus(team.id, desiredStatus);
        orchestratorLogger.info("Updated MINER team status", {
          teamId: team.id,
          teamName: team.name,
          status: desiredStatus,
          systemSymbol,
        });
      }
    }
  }
}

export async function syncSiphonTeams({
  ctx,
  ships,
  automatedSymbols,
  commandShipSymbol,
  getContractsSnapshot,
}: SyncTeamParams): Promise<void> {
  // Respect strategy toggle — skip entirely when siphon teams are disabled.
  if (!ctx.settings.fleet.siphonTeamsEnabled) return;

  const automatedShips = ships.filter((ship) => automatedSymbols.has(ship.symbol));
  if (automatedShips.length === 0) return;

  let contracts: ContractSnapshot = [];
  try {
    contracts = await getContractsSnapshot();
  } catch {
    contracts = [];
  }

  const contractDestinationsBySystem = buildContractDestinationsBySystem(contracts);
  const shipsBySystem = groupShipsBySystem(automatedShips);

  // Same global-names fix as syncMinerTeams — see comment there.
  const globalSiphonTeamNames = getAllFleetTeamNames("SIPHON");

  for (const [systemSymbol, systemShips] of shipsBySystem.entries()) {
    const waypoints = getCachedSystemWaypoints(systemSymbol, ctx.resetDate);
    if (!waypoints) continue;

    const candidates = rankSiphonTeamBaseCandidates({
      waypoints,
      resetDate: ctx.resetDate,
      contractDestinationWaypoints:
        contractDestinationsBySystem.get(systemSymbol) ?? new Set<string>(),
    });
    if (candidates.length === 0) continue;

    const siphonShips = systemShips
      .filter((ship) => ship.symbol !== commandShipSymbol)
      .filter((ship) => hasSiphonCapabilities(ship))
      .sort((a, b) => a.symbol.localeCompare(b.symbol));

    if (siphonShips.length === 0) continue;

    const existingTeams = getFleetTeamsBySystem(systemSymbol, "SIPHON");
    // Seed from global names — same cross-system collision fix as syncMinerTeams.
    const existingNames = [...globalSiphonTeamNames];
    const existingMembers = getFleetTeamMembersByShips(
      systemShips
        .filter((ship) => ship.symbol !== commandShipSymbol)
        .map((ship) => ship.symbol)
    );

    const creationPlans = planMinerTeamCreations({
      candidates,
      existingBaseMarketWaypoints: existingTeams.map(
        (team) => team.baseMarketWaypoint
      ),
      existingTeams,
      members: existingMembers,
      producersPerTeamTarget: ctx.settings.fleet.producersPerTeamTarget,
      totalProducerShips: siphonShips.length,
    });

    for (const plan of creationPlans) {
      const teamName = buildNextSiphonTeamName(existingNames);
      existingNames.push(teamName);

      createFleetTeam({
        name: teamName,
        type: "SIPHON",
        status: "SETUP",
        systemSymbol,
        baseMarketWaypoint: plan.baseMarketWaypoint,
        baseContractWaypoint: plan.baseContractWaypoint,
        primaryMiningWaypoint: plan.primaryMiningWaypoint,
      });

      orchestratorLogger.info("Created SIPHON team", {
        systemSymbol,
        teamName,
        baseMarketWaypoint: plan.baseMarketWaypoint,
        primaryMiningWaypoint: plan.primaryMiningWaypoint,
        reason: plan.reason,
      });
    }

    const teams = getFleetTeamsBySystem(systemSymbol, "SIPHON");
    if (teams.length === 0) continue;

    const teamById = new Map(teams.map((team) => [team.id, team]));
    const memberRows = getFleetTeamMembersByShips(siphonShips.map((ship) => ship.symbol));
    const existingTeamForSiphoner = new Map(
      memberRows.map((row) => [row.shipSymbol, row.teamId])
    );
    const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));

    for (const siphoner of siphonShips) {
      const existingTeamId = existingTeamForSiphoner.get(siphoner.symbol);
      if (existingTeamId && teamById.has(existingTeamId)) continue;

      const bestTeam = teams
        .map((team) => {
          const siphonWaypoint = waypointBySymbol.get(team.primaryMiningWaypoint);
          if (!siphonWaypoint) return null;

          const shipX = siphoner.nav.route.destination.x;
          const shipY = siphoner.nav.route.destination.y;
          return {
            team,
            distance: calcDistance(shipX, shipY, siphonWaypoint.x, siphonWaypoint.y),
          };
        })
        .filter(
          (entry): entry is { team: (typeof teams)[number]; distance: number } =>
            entry !== null
        )
        .sort((a, b) => a.distance - b.distance || a.team.name.localeCompare(b.team.name))[0];

      if (!bestTeam) continue;

      upsertFleetTeamMember({
        teamId: bestTeam.team.id,
        shipSymbol: siphoner.symbol,
        memberRole: "SIPHONER",
      });
    }

    const haulerCandidates = systemShips
      .filter((ship) => ship.symbol !== commandShipSymbol)
      .filter((ship) => !hasMiningLaser(ship) && !hasSiphonCapabilities(ship))
      .filter((ship) =>
        isDedicatedHaulerShip(
          ship,
          getShipRoleRow(ship.symbol)?.role,
          DEDICATED_HAULER_MIN_CARGO_CAPACITY,
          DEDICATED_HAULER_MIN_FUEL_CAPACITY
        )
      )
      .sort((a, b) => a.symbol.localeCompare(b.symbol));

    const currentMemberships = getFleetTeamMembersByShips(
      [...siphonShips.map((s) => s.symbol), ...haulerCandidates.map((s) => s.symbol)]
    );
    const existingHaulerByTeam = new Map<number, string>();
    const assignedHaulerShips = new Set<string>();
    for (const member of currentMemberships) {
      if (member.memberRole !== "HAULER") continue;
      existingHaulerByTeam.set(member.teamId, member.shipSymbol);
      assignedHaulerShips.add(member.shipSymbol);
    }

    for (const member of currentMemberships) {
      if (member.memberRole !== "SIPHONER") continue;
      if (!teamById.has(member.teamId)) continue;

      const siphonShip = systemShips.find((ship) => ship.symbol === member.shipSymbol);
      if (!siphonShip) continue;

      const team = teamById.get(member.teamId);
      if (!team) continue;

      if (
        team.primaryMiningWaypoint !== siphonShip.nav.waypointSymbol &&
        siphonShip.nav.status !== "IN_TRANSIT"
      ) {
        updateFleetTeamStatus(team.id, "SETUP");
      }
    }

    for (const team of teams) {
      if (existingHaulerByTeam.has(team.id)) continue;

      const bestHauler = haulerCandidates
        .filter((ship) => !assignedHaulerShips.has(ship.symbol))
        .map((ship) => {
          const baseWp = waypointBySymbol.get(team.baseMarketWaypoint);
          if (!baseWp) return null;
          const shipX = ship.nav.route.destination.x;
          const shipY = ship.nav.route.destination.y;
          return {
            ship,
            distance: calcDistance(shipX, shipY, baseWp.x, baseWp.y),
          };
        })
        .filter((entry): entry is { ship: Ship; distance: number } => entry !== null)
        .sort((a, b) => a.distance - b.distance || a.ship.symbol.localeCompare(b.ship.symbol))[0];

      if (!bestHauler) continue;

      upsertFleetTeamMember({
        teamId: team.id,
        shipSymbol: bestHauler.ship.symbol,
        memberRole: "HAULER",
      });
      assignedHaulerShips.add(bestHauler.ship.symbol);
    }

    const systemShipBySymbol = new Map(systemShips.map((ship) => [ship.symbol, ship]));
    for (const team of teams) {
      const members = getFleetTeamMembers(team.id);
      if (team.baseContractWaypoint) {
        const hasLocalContractWaypoint = waypoints.some(
          (wp) => wp.symbol === team.baseContractWaypoint
        );
        if (!hasLocalContractWaypoint) {
          updateFleetTeamRouting(team.id, { baseContractWaypoint: null });
          team.baseContractWaypoint = null;
        }
      }
      const desiredStatus = evaluateSiphonTeamStatus({
        team,
        members,
        shipBySymbol: systemShipBySymbol,
        waypoints,
      });
      if (team.status !== desiredStatus) {
        updateFleetTeamStatus(team.id, desiredStatus);
        orchestratorLogger.info("Updated SIPHON team status", {
          teamId: team.id,
          teamName: team.name,
          status: desiredStatus,
          systemSymbol,
        });
      }
    }
  }
}
