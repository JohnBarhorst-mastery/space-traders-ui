import "server-only";

import type {
  TickContext,
  ShipRole,
  MineTaskMeta,
  SiphonTaskMeta,
  HaulTaskMeta,
} from "@/lib/automation/types";
import {
  IDLE_ESCALATE_TICKS,
  IDLE_ESCALATE_TICKS_SPECIALIZED,
  DEDICATED_HAULER_MIN_CARGO_CAPACITY,
  DEDICATED_HAULER_MIN_FUEL_CAPACITY,
} from "@/lib/automation/fleet-config";
import {
  getBestReachableSellMarket,
  getKnownSellMarketsForSymbol,
  isWaypointReachableWithCurrentFuel,
} from "@/lib/automation/market-intelligence";
import {
  canHaulerOperateCruiseLoop,
  classifyMinerTeamCargo,
} from "@/lib/automation/tasks/miner-team-policy";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  createFleetTask,
  getFleetTask,
  getFleetTasksForShip,
  assignFleetTask,
  failFleetTask,
  getShipRoleRow,
  upsertShipRole,
  bumpShipIdleTracking,
  clearShipIdleTracking,
  getAutomatedShips,
  ensureShipRoleDefaults,
  isShipTaskInBackoff,
  updateFleetTaskMetadata,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getSurveysForWaypoint } from "@/lib/db/surveys";
import { findBestMiningWaypoint } from "@/lib/mining-utils";
import {
  hasGasProcessor,
  hasGasSiphon,
  hasMiningLaser,
  hasSurveyor,
  isTraderEligible,
  isProbe,
} from "@/lib/ship-capabilities";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";
import {
  getFleetTeamById,
  getFleetTeamMembers,
  getFleetTeamMembersByShips,
  getFleetTeamsByIds,
  updateFleetTeamStatus,
} from "@/lib/db/fleet-teams";
import {
  buildPricingDataTargets,
  partitionPricingRoute,
} from "@/lib/automation/fleet-orchestrator/pricing-route";
import {
  buildSellFailureKey,
  getSystemFromWaypointSymbol,
} from "@/lib/automation/fleet-orchestrator/helpers";
import { incrementEvalTickCounter } from "@/lib/automation/fleet-orchestrator/state";
import { detectPhase } from "@/lib/automation/fleet-orchestrator/phase";
import {
  syncMinerTeams,
  syncSiphonTeams,
} from "@/lib/automation/fleet-orchestrator/team-sync";
import {
  checkMaintenance as checkMaintenanceFlow,
} from "@/lib/automation/fleet-orchestrator/maintenance";
import {
  tickShips as tickShipsFlow,
} from "@/lib/automation/fleet-orchestrator/tick-ships";
import {
  evaluateContracts as evaluateContractsFlow,
  getContractsSnapshot as getContractsSnapshotFlow,
  getOutstandingContractTermsBySymbol as getOutstandingContractTermsBySymbolFlow,
} from "@/lib/automation/fleet-orchestrator/contracts";
import {
  prewarmWaypointCaches as prewarmWaypointCachesFlow,
} from "@/lib/automation/fleet-orchestrator/waypoint-cache";
import {
  assignScoutFallbackTask as assignScoutFallbackTaskFlow,
} from "@/lib/automation/fleet-orchestrator/scout-assignment";
import {
  tryPurchaseNextShip as tryPurchaseNextShipFlow,
} from "@/lib/automation/fleet-orchestrator/purchase";
import {
  deployProbesWithWaypoints,
  staggerReadyProbes,
} from "@/lib/automation/fleet-orchestrator/probe-deployment";
import {
  assignTradeRoutes,
} from "@/lib/automation/fleet-orchestrator/trader-assignment";
import {
  isExpansionReady,
  tryLaunchExpansion,
  getActiveSystems,
} from "@/lib/automation/fleet-orchestrator/expansion-trigger";
import { getEffectiveSettings } from "@/lib/settings";
import {
  createAndAssignDeliverContractTask as createAndAssignDeliverContractTaskFlow,
  createAndAssignJettisonTask as createAndAssignJettisonTaskFlow,
  createAndAssignMineTask as createAndAssignMineTaskFlow,
  createAndAssignMinerHoldForHaulerTask as createAndAssignMinerHoldForHaulerTaskFlow,
  createAndAssignSellTask as createAndAssignSellTaskFlow,
  createAndAssignSiphonTask as createAndAssignSiphonTaskFlow,
  createAndAssignSurveyTask as createAndAssignSurveyTaskFlow,
} from "@/lib/automation/fleet-orchestrator/task-assigners";
import type {
  ContractSnapshot,
  GamePhase,
  IdleReasonCode,
  MinerCargoDisposition,
  MinerTeamRoutingContext,
  OutstandingContractTerm,
  Ship,
  Waypoint,
} from "@/lib/automation/fleet-orchestrator/types";

export const __test_only = {
  buildPricingDataTargets,
  partitionPricingRoute,
};

const orchestratorLogger = createAutomationLogger("orchestrator");

// ─── Constants ────────────────────────────────────────────────────────────────

/** How many ticks between contract evaluations. Contracts change slowly. */
const CONTRACT_EVAL_INTERVAL = 20;


// ─── FleetOrchestrator ────────────────────────────────────────────────────────

/**
 * Orchestrates the entire automated fleet for one tick.
 *
 * Called once per automation loop iteration with the live snapshot of all ships.
 * Does NOT perform API calls itself — that is the ship state machine's job.
 * All decisions are stored in SQLite and executed by tickShip() on the next pass.
 *
 * Order of operations per tick:
 *   1. checkMaintenance  — preempt tasks if fuel/condition thresholds are breached
 *   2. tickShips         — advance each assigned ship task one step
 *   3. tryPurchaseNextShip — command priority for fleet expansion
 *   4. assignIdleShips   — hand out new tasks to ships with no current work
 *   5. evaluateContracts — periodically accept profitable offered contracts
 */
export class FleetOrchestrator {
  constructor(private ctx: TickContext) {}

  private getRoleForAssignment(
    shipSymbol: string,
    fallbackRole: ShipRole
  ): ShipRole {
    const currentRole = getShipRoleRow(shipSymbol)?.role;
    return currentRole === "COMMAND" ? "COMMAND" : fallbackRole;
  }

  private electCommandShip(
    ships: Ship[],
    automatedSymbols: Set<string>
  ): Ship | null {
    const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
    if (automatedShips.length === 0) return null;

    const existingCommand = automatedShips
      .filter((ship) => getShipRoleRow(ship.symbol)?.role === "COMMAND")
      .sort((a, b) => a.symbol.localeCompare(b.symbol))[0];

    const selected =
      existingCommand ??
      automatedShips.reduce((a, b) => (a.symbol < b.symbol ? a : b));

    upsertShipRole(selected.symbol, { role: "COMMAND" });
    return selected;
  }

  private async getContractsSnapshot(): Promise<ContractSnapshot> {
    return getContractsSnapshotFlow(this.ctx);
  }

  private createTaskAssignerContext() {
    return {
      ctx: this.ctx,
      getRoleForAssignment: this.getRoleForAssignment.bind(this),
    };
  }

  private estimateFuelToWaypoint(ship: Ship, waypoint: Waypoint): number {
    if (ship.nav.waypointSymbol === waypoint.symbol) return 0;
    const shipX = ship.nav.route.destination.x;
    const shipY = ship.nav.route.destination.y;
    const dist = calcDistance(shipX, shipY, waypoint.x, waypoint.y);
    return calcFuelCost(dist, ship.nav.flightMode);
  }

  private canShipReachWaypointWithFuelCapacity(
    ship: Ship,
    waypoint: Waypoint,
    fuelCapacity: number
  ): boolean {
    return this.estimateFuelToWaypoint(ship, waypoint) <= fuelCapacity;
  }

  private isDedicatedHaulerShip(ship: Ship, roleHint?: string): boolean {
    if (roleHint === "HAULER") return true;
    if (hasMiningLaser(ship) || hasGasSiphon(ship)) return false;
    return (
      ship.cargo.capacity >= DEDICATED_HAULER_MIN_CARGO_CAPACITY &&
      ship.fuel.capacity >= DEDICATED_HAULER_MIN_FUEL_CAPACITY
    );
  }

  private hasSiphonCapabilities(ship: Ship): boolean {
    return hasGasSiphon(ship) && hasGasProcessor(ship);
  }

  private canShipReachAnyMarketFromWaypoint(
    ship: Ship,
    fromWaypointSymbol: string,
    marketWaypointSymbols: string[]
  ): boolean {
    const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, this.ctx.resetDate);
    if (!waypoints) return false;

    const fromWp = waypoints.find((wp) => wp.symbol === fromWaypointSymbol);
    if (!fromWp) return false;

    for (const marketSymbol of marketWaypointSymbols) {
      const marketWp = waypoints.find((wp) => wp.symbol === marketSymbol);
      if (!marketWp) continue;
      if (fromWp.symbol === marketWp.symbol) return true;

      const dist = calcDistance(fromWp.x, fromWp.y, marketWp.x, marketWp.y);
      const fuelRequired = calcFuelCost(dist, ship.nav.flightMode);
      if (fuelRequired <= ship.fuel.capacity) return true;
    }

    return false;
  }

  private hasAssignedOrAssignableDedicatedHaulerForSymbol(
    miner: Ship,
    knownMarketWaypoints: string[],
    ships: Ship[],
    automatedSymbols: Set<string>
  ): boolean {
    for (const candidate of ships) {
      if (candidate.symbol === miner.symbol) continue;
      if (!automatedSymbols.has(candidate.symbol)) continue;
      if (candidate.nav.systemSymbol !== miner.nav.systemSymbol) continue;

      const roleRow = getShipRoleRow(candidate.symbol);
      if (!roleRow) continue;
      if (!this.isDedicatedHaulerShip(candidate, roleRow.role)) continue;

      const canSell = this.canShipReachAnyMarketFromWaypoint(
        candidate,
        miner.nav.waypointSymbol,
        knownMarketWaypoints
      );
      if (!canSell) continue;

      if (roleRow.currentTaskId == null) return true;

      const task = getFleetTask(roleRow.currentTaskId);
      if (!task || task.type !== "HAUL") continue;

      const meta = JSON.parse(task.metadata) as HaulTaskMeta;
      if (meta.miningWaypoint === miner.nav.waypointSymbol) return true;
    }

    return false;
  }

  private decideMinerCargoDisposition(
    miner: Ship,
    symbols: string[],
    ships: Ship[],
    automatedSymbols: Set<string>,
    localContractTermsBySymbol: Map<string, OutstandingContractTerm[]>,
    teamContext?: MinerTeamRoutingContext
  ): MinerCargoDisposition {
    if (teamContext?.baseMarketWaypoint) {
      const policy = classifyMinerTeamCargo({
        tradeSymbols: symbols,
        baseMarketWaypoint: teamContext.baseMarketWaypoint,
        localDeliverableTermsBySymbol: localContractTermsBySymbol,
        resetDate: this.ctx.resetDate,
      });

      const selfSellSymbols = [
        ...policy.refineSellSymbols,
        ...policy.refineThenSellSymbols,
        ...policy.sellRawSymbols,
      ];

      const keepForHaulerSymbols: string[] = [];
      const holdForHauler = [
        ...policy.deliverLocalSymbols,
        ...policy.refineSellSymbols,
        ...policy.refineThenSellSymbols,
        ...policy.sellRawSymbols,
      ];

      for (const symbol of holdForHauler) {
        const teamMarketWaypoints = [teamContext.baseMarketWaypoint];
        const knownMarkets = getKnownSellMarketsForSymbol(
          symbol,
          miner,
          this.ctx.resetDate
        );

        const hasHaulerPath = this.hasAssignedOrAssignableDedicatedHaulerForSymbol(
          miner,
          knownMarkets.length > 0
            ? knownMarkets.map((m) => m.waypointSymbol)
            : teamMarketWaypoints,
          ships,
          automatedSymbols
        );

        if (hasHaulerPath && !keepForHaulerSymbols.includes(symbol)) {
          keepForHaulerSymbols.push(symbol);
        }
      }

      const filteredSelfSell = selfSellSymbols.filter(
        (symbol) => !keepForHaulerSymbols.includes(symbol)
      );

      return {
        selfSellSymbols: filteredSelfSell,
        keepForHaulerSymbols,
        jettisonSymbols: policy.jettisonSymbols,
      };
    }

    const selfSellSymbols: string[] = [];
    const keepForHaulerSymbols: string[] = [];
    const jettisonSymbols: string[] = [];

    for (const symbol of [...new Set(symbols)]) {
      const knownMarkets = getKnownSellMarketsForSymbol(
        symbol,
        miner,
        this.ctx.resetDate
      );

      if (knownMarkets.length === 0) {
        jettisonSymbols.push(symbol);
        continue;
      }

      const reachableNow = knownMarkets.some(
        (m) => m.fuelRequired <= miner.fuel.current
      );
      if (reachableNow) {
        selfSellSymbols.push(symbol);
        continue;
      }

      const hasHaulerPath = this.hasAssignedOrAssignableDedicatedHaulerForSymbol(
        miner,
        knownMarkets.map((m) => m.waypointSymbol),
        ships,
        automatedSymbols
      );

      if (hasHaulerPath) {
        keepForHaulerSymbols.push(symbol);
      } else {
        jettisonSymbols.push(symbol);
      }
    }

    return {
      selfSellSymbols,
      keepForHaulerSymbols,
      jettisonSymbols,
    };
  }

  private createAndAssignMinerHoldForHaulerTask(
    ship: Ship,
    team?: MinerTeamRoutingContext
  ): void {
    createAndAssignMinerHoldForHaulerTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      team
    );
  }

  /**
   * Ensure waypoint cache is present for each automated ship system.
   *
   * Most orchestrator decisions are cache-backed and will skip assignment when
   * waypoints are missing. This prewarm avoids long-lived IDLE ships after
   * startup or reset by fetching each missing system once.
   */
  private async prewarmWaypointCaches(
    ships: Ship[],
    automatedSymbols: Set<string>
  ): Promise<void> {
    await prewarmWaypointCachesFlow(this.ctx, ships, automatedSymbols);
  }

  private getMinerTeamContextByShip(
    shipSymbols: string[]
  ): Map<string, MinerTeamRoutingContext> {
    const memberships = getFleetTeamMembersByShips(shipSymbols);
    const teamIds = [...new Set(memberships.map((m) => m.teamId))];
    const teams = getFleetTeamsByIds(teamIds).filter(
      (t) => t.type === "MINER" || t.type === "SIPHON"
    );
    const teamById = new Map(teams.map((t) => [t.id, t]));

    const byShip = new Map<string, MinerTeamRoutingContext>();
    for (const member of memberships) {
      const team = teamById.get(member.teamId);
      if (!team) continue;

      byShip.set(member.shipSymbol, {
        teamId: team.id,
        teamName: team.name,
        teamType: team.type,
        teamStatus: team.status,
        baseMarketWaypoint: team.baseMarketWaypoint,
        baseContractWaypoint: team.baseContractWaypoint,
        primaryMiningWaypoint: team.primaryMiningWaypoint,
      });
    }

    return byShip;
  }

  private isTermDeliverableForShip(
    term: OutstandingContractTerm,
    ship: Ship,
    team: MinerTeamRoutingContext | undefined
  ): boolean {
    if (team?.baseContractWaypoint) {
      return term.destinationWaypoint === team.baseContractWaypoint;
    }

    const destinationSystem = getSystemFromWaypointSymbol(term.destinationWaypoint);
    return destinationSystem === ship.nav.systemSymbol;
  }

  private buildLocalContractTermsForShip(
    ship: Ship,
    team: MinerTeamRoutingContext | undefined,
    allTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Map<string, OutstandingContractTerm[]> {
    const local = new Map<string, OutstandingContractTerm[]>();

    for (const [symbol, terms] of allTermsBySymbol.entries()) {
      const deliverable = terms.filter((term) =>
        this.isTermDeliverableForShip(term, ship, team)
      );
      if (deliverable.length > 0) {
        local.set(symbol, deliverable);
      }
    }

    return local;
  }

  /**
   * Default hauler eligibility:
   * - automated
   * - no current task
   * - no mining laser
   * - cargo capacity > 0
   */
  private isIdleHaulerCandidate(ship: Ship): boolean {
    if (hasMiningLaser(ship) || this.hasSiphonCapabilities(ship)) return false;
    return this.isDedicatedHaulerShip(ship);
  }

  async tick(ships: Ship[]): Promise<void> {
    ensureShipRoleDefaults(ships.map((ship) => ship.symbol));
    const automatedSymbols = new Set(getAutomatedShips());
    await this.prewarmWaypointCaches(ships, automatedSymbols);

    const commandShip = this.electCommandShip(ships, automatedSymbols);

    await syncMinerTeams({
      ctx: this.ctx,
      ships,
      automatedSymbols,
      commandShipSymbol: commandShip?.symbol ?? null,
      getContractsSnapshot: this.getContractsSnapshot.bind(this),
    });
    await syncSiphonTeams({
      ctx: this.ctx,
      ships,
      automatedSymbols,
      commandShipSymbol: commandShip?.symbol ?? null,
      getContractsSnapshot: this.getContractsSnapshot.bind(this),
    });

    const phase = detectPhase(
      ships,
      automatedSymbols,
      commandShip?.symbol ?? null,
      this.ctx
    );

    if (phase === "BOOTSTRAP") {
      await this.bootstrapTick(ships, automatedSymbols, commandShip);
      return;
    }

    await this.growthTick(ships, automatedSymbols, commandShip);
  }

  private async growthTick(
    ships: Ship[],
    automatedSymbols: Set<string>,
    commandShip: Ship | null
  ): Promise<void> {
    await this.checkMaintenance(ships);
    await this.tickShips(ships);
    await this.tryPurchaseNextShip(
      ships,
      automatedSymbols,
      commandShip,
      "GROWTH"
    );

    // Deploy probes to uncovered markets.
    this.deployProbes(ships);

    await this.assignIdleShips(ships);
    await this.coordinateHaulers(ships);

    // Assign trade routes to idle TRADER-eligible ships.
    this.assignTradeRoutes(ships, automatedSymbols);

    // Check expansion trigger: if enough SHUTTLEs are trading and expansion is
    // enabled, launch COMMAND on an ESTABLISH_SYSTEM mission.
    if (commandShip && isExpansionReady(this.ctx, ships, automatedSymbols)) {
      await tryLaunchExpansion({
        ctx: this.ctx,
        ships,
        automatedSymbols,
        commandShip,
      });
    }

    const evalTickCounter = incrementEvalTickCounter();
    if (evalTickCounter % CONTRACT_EVAL_INTERVAL === 0) {
      await this.evaluateContracts(ships);
    }
  }

  /**
   * Group miners by waypoint and assign one HAUL task per group when possible.
   * Also annotates miner MINE task metadata with the assigned hauler symbol.
   */
  private async coordinateHaulers(ships: Ship[]): Promise<void> {
    const automatedSymbols = new Set(getAutomatedShips());
    const shipBySymbol = new Map(ships.map((s) => [s.symbol, s]));

    type ProducerEntry = {
      ship: Ship;
      taskId: number;
      meta: MineTaskMeta | SiphonTaskMeta;
    };
    const producersByWaypoint = new Map<string, ProducerEntry[]>();

    // Collect active MINE/SIPHON tasks by target waypoint.
    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (
        (roleRow?.role !== "MINER" && roleRow?.role !== "SIPHONER") ||
        roleRow.currentTaskId == null
      ) {
        continue;
      }

      const task = getFleetTask(roleRow.currentTaskId);
      if (!task || (task.type !== "MINE" && task.type !== "SIPHON")) continue;

      const meta = JSON.parse(task.metadata) as MineTaskMeta | SiphonTaskMeta;
      const list = producersByWaypoint.get(meta.targetWaypoint) ?? [];
      list.push({ ship, taskId: task.id, meta });
      producersByWaypoint.set(meta.targetWaypoint, list);
    }

    if (producersByWaypoint.size === 0) return;

    // Track haulers already on HAUL tasks by mining waypoint.
    const haulingByWaypoint = new Map<string, string>();
    const idleHaulers: Ship[] = [];

    const popIdleHauler = (
      predicate?: (ship: Ship) => boolean
    ): Ship | undefined => {
      if (idleHaulers.length === 0) return undefined;
      const index = predicate
        ? idleHaulers.findIndex((candidate) => predicate(candidate))
        : 0;
      if (index < 0) return undefined;
      const [selected] = idleHaulers.splice(index, 1);
      return selected;
    };

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (!roleRow) continue;

      if (roleRow.currentTaskId == null) {
        if (
          roleRow.role === "COMMAND" ||
          roleRow.role === "HAULER" ||
          this.isIdleHaulerCandidate(ship)
        ) {
          idleHaulers.push(ship);
        }
        continue;
      }

      if (roleRow.role !== "HAULER" && roleRow.role !== "COMMAND") continue;

      const task = getFleetTask(roleRow.currentTaskId);
      if (!task || task.type !== "HAUL") continue;

      const meta = JSON.parse(task.metadata) as HaulTaskMeta;
      haulingByWaypoint.set(meta.miningWaypoint, ship.symbol);
    }

    for (const [miningWaypoint, producers] of producersByWaypoint.entries()) {
      let assignedHauler = haulingByWaypoint.get(miningWaypoint);
      const producerType =
        producers.find((entry) => hasGasSiphon(entry.ship)) !== undefined
          ? "SIPHON"
          : "MINE";

      const teamForWaypoint = producers
        .map((entry) => entry.meta.teamId)
        .find((teamId): teamId is number => typeof teamId === "number");
      const team =
        teamForWaypoint !== undefined ? getFleetTeamById(teamForWaypoint) : null;
      const teamHaulerSymbols = new Set(
        team
          ? getFleetTeamMembers(team.id)
              .filter((member) => member.memberRole === "HAULER")
              .map((member) => member.shipSymbol)
          : []
      );
      const teamHasPermanentHauler = teamHaulerSymbols.size > 0;

      if (assignedHauler && teamHasPermanentHauler) {
        const assignedRole = getShipRoleRow(assignedHauler)?.role;
        if (assignedRole === "COMMAND") {
          const commandRole = getShipRoleRow(assignedHauler);
          const commandTask =
            commandRole?.currentTaskId != null
              ? getFleetTask(commandRole.currentTaskId)
              : undefined;

          if (commandTask?.type === "HAUL") {
            const commandMeta = JSON.parse(commandTask.metadata) as HaulTaskMeta;
            if (commandMeta.miningWaypoint === miningWaypoint) {
              const releasedCommandShip = assignedHauler;
              failFleetTask(commandTask.id);
              upsertShipRole(assignedHauler, { currentTaskId: null });
              haulingByWaypoint.delete(miningWaypoint);
              assignedHauler = undefined;

              orchestratorLogger.info("Released COMMAND haul for team-owned hauler", {
                shipSymbol: releasedCommandShip,
                taskId: commandTask.id,
                taskType: commandTask.type,
                teamId: team?.id,
                waypointSymbol: miningWaypoint,
              });
            }
          }
        }
      }

      if (!assignedHauler) {
        const hauler = teamHasPermanentHauler
          ? popIdleHauler((candidate) => teamHaulerSymbols.has(candidate.symbol))
          : popIdleHauler(
              (candidate) => getShipRoleRow(candidate.symbol)?.role !== "COMMAND"
            ) ?? (producerType !== "SIPHON" ? popIdleHauler() : undefined);

        if (hauler) {
          const waypoints =
            getCachedSystemWaypoints(hauler.nav.systemSymbol, this.ctx.resetDate) ?? [];

          const preferredDeposit = producers.find((m) => m.meta.depositSymbol)?.meta
            .depositSymbol;
          const bestMarket = preferredDeposit
            ? getBestReachableSellMarket(preferredDeposit, hauler, this.ctx.resetDate)
            : null;

          const fallbackMarket = waypoints.find(
            (wp) =>
              wp.traits.some((t) => t.symbol === "MARKETPLACE") &&
              isWaypointReachableWithCurrentFuel(hauler, wp)
          );

          if (team) {
            const teamHasCruiseLoop = canHaulerOperateCruiseLoop({
              hauler,
              waypoints,
              baseMarketWaypoint: team.baseMarketWaypoint,
              miningWaypoint,
            });

            if (team.status === "ACTIVE" && !teamHasCruiseLoop) {
              updateFleetTeamStatus(team.id, "SETUP");
              continue;
            }
          }

          const sellMarket =
            (team?.baseMarketWaypoint ?? null) ??
            bestMarket?.waypointSymbol ??
            fallbackMarket?.symbol;

          if (sellMarket) {
            const haulerCanCruiseLoop = canHaulerOperateCruiseLoop({
              hauler,
              waypoints,
              baseMarketWaypoint: sellMarket,
              miningWaypoint,
            });

            if (!haulerCanCruiseLoop && team?.status === "ACTIVE") {
              continue;
            }

            const isCommandShip = getShipRoleRow(hauler.symbol)?.role === "COMMAND";
            const haulMeta: HaulTaskMeta = {
              miningWaypoint,
              sellMarket,
              teamId: team?.id,
              teamBaseMarket: sellMarket,
              teamBaseContractWaypoint: team?.baseContractWaypoint ?? undefined,
              singleRun: isCommandShip,
            };
            const haulTask = createFleetTask({
              type: "HAUL",
              metadata: haulMeta,
            });
            assignFleetTask(haulTask.id, hauler.symbol);
            upsertShipRole(hauler.symbol, {
              role: this.getRoleForAssignment(hauler.symbol, "HAULER"),
              currentTaskId: haulTask.id,
            });

            assignedHauler = hauler.symbol;
            haulingByWaypoint.set(miningWaypoint, assignedHauler);

            orchestratorLogger.info("Assigned HAUL task", {
              shipSymbol: hauler.symbol,
              taskId: haulTask.id,
              taskType: "HAUL",
              producerType,
              waypointSymbol: miningWaypoint,
              targetMarket: sellMarket,
            });
          }
        } else if (teamHasPermanentHauler) {
          continue;
        }
      }

      if (!assignedHauler) continue;

      // Annotate producers with assigned hauler for handoff mode.
      for (const producer of producers) {
        if (producer.meta.haulerSymbol === assignedHauler) continue;

        updateFleetTaskMetadata(producer.taskId, {
          ...producer.meta,
          haulerSymbol: assignedHauler,
          waitingForHauler: producer.meta.waitingForHauler ?? false,
        });

        const producerShip = shipBySymbol.get(producer.ship.symbol);
        if (producerShip) {
          orchestratorLogger.info("Linked producer to hauler", {
            shipSymbol: producerShip.symbol,
            haulerSymbol: assignedHauler,
            producerType,
            waypointSymbol: miningWaypoint,
          });
        }
      }
    }
  }

  private async bootstrapTick(
    ships: Ship[],
    automatedSymbols: Set<string>,
    commandShip: Ship | null
  ): Promise<void> {
    // Bootstrap aggressively evaluates contracts each tick.
    await this.evaluateContracts(ships);

    // Deploy probes to uncovered markets/shipyards as permanent sentinels.
    this.deployProbes(ships);

    // Normal maintenance + task progression.
    await this.checkMaintenance(ships);
    await this.tickShips(ships);

    // Use the command frigate to expand the fleet whenever affordable.
    await this.tryPurchaseNextShip(
      ships,
      automatedSymbols,
      commandShip,
      "BOOTSTRAP"
    );

    await this.assignIdleShips(ships);
    await this.coordinateHaulers(ships);

    // Assign trade routes to idle TRADER-eligible ships.
    this.assignTradeRoutes(ships, automatedSymbols);
  }

  private async tryPurchaseNextShip(
    ships: Ship[],
    automatedSymbols: Set<string>,
    commandShip: Ship | null,
    phase: GamePhase
  ): Promise<void> {
    await tryPurchaseNextShipFlow({
      ctx: this.ctx,
      ships,
      automatedSymbols,
      commandShip,
      phase,
      getRoleForAssignment: this.getRoleForAssignment.bind(this),
    });
  }

  // ─── deployProbes ──────────────────────────────────────────────────────────

  /**
   * Assign undeployed SHIP_PROBE ships to uncovered marketplace waypoints.
   * Runs for the home system (COMMAND's system) AND all established secondary systems.
   */
  private deployProbes(ships: Ship[]): void {
    if (!this.ctx.settings.fleet.traderTeamsEnabled) return;

    const commandShip = ships.find((s) => {
      const r = getShipRoleRow(s.symbol);
      return r?.role === "COMMAND";
    });
    const homeSystem =
      commandShip?.nav.systemSymbol ??
      ships[0]?.nav.systemSymbol;
    if (!homeSystem) return;

    // Run probe deployment for home system + all established secondary systems
    const activeSystems = getActiveSystems(homeSystem);

    for (const systemSymbol of activeSystems) {
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);
      if (!waypoints) continue;

      deployProbesWithWaypoints({
        ctx: this.ctx,
        ships,
        waypoints,
        systemSymbol,
      });

      // Spread any probes that became simultaneously ready
      staggerReadyProbes({
        systemSymbol,
        scanIntervalMs: this.ctx.settings.trading.probeScanIntervalMs,
      });
    }
  }

  // ─── assignTradeRoutes ────────────────────────────────────────────────────

  /**
   * Assign TRADE tasks to idle TRADER-eligible ships.
   * Runs for the home system AND all established secondary systems.
   *
   * COMMAND ship priority order (each tier preempts the next):
   *   1. PURCHASE — buying ships, via tryPurchaseNextShip (preempts HAUL,
   *      ACQUIRE_PRICING_DATA, SCAN_MARKET; see isPreemptableCommandTaskType).
   *      Once probes are stationed at shipyards, PURCHASE is delegated to them
   *      so COMMAND is never interrupted.
   *   2. ACQUIRE_PRICING_DATA — shipyard intel tour (only when no probe covers
   *      a shipyard and resolvePurchaseTargetFromKnownShipyards returns null).
   *   3. TRADE — fallback assigned here; loops indefinitely.
   *
   * To add a new COMMAND priority above TRADE in the future:
   *   - Add its task type to isPreemptableCommandTaskType in purchase.ts so
   *     tryPurchaseNextShip can preempt TRADE if needed, or
   *   - Insert a new assignment step before this method in the tick order.
   */
  private assignTradeRoutes(ships: Ship[], automatedSymbols: Set<string>): void {
    if (!this.ctx.settings.fleet.traderTeamsEnabled) return;
    if (this.ctx.settings.trading.maxTraderShips <= 0) return;

    const commandShip = ships.find((s) => {
      const r = getShipRoleRow(s.symbol);
      return r?.role === "COMMAND";
    });
    const homeSystem =
      commandShip?.nav.systemSymbol ??
      ships.find((s) => automatedSymbols.has(s.symbol))?.nav.systemSymbol;
    if (!homeSystem) return;

    // Collect active TRADE task metadata once — used for exclusivity across all systems
    const activeTradeTasks: Array<{ metadata: string }> = [];
    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;
      const roleRow = getShipRoleRow(ship.symbol);
      if (!roleRow?.currentTaskId) continue;
      const task = getFleetTask(roleRow.currentTaskId);
      if (task?.type === "TRADE") {
        activeTradeTasks.push({ metadata: task.metadata });
      }
    }

    // Run trade assignment for home system + all established secondary systems
    const activeSystems = getActiveSystems(homeSystem);

    for (const systemSymbol of activeSystems) {
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);
      if (!waypoints) continue;

      // Resolve per-system cap (uses system override if set, falls back to global)
      const effectiveSettings = getEffectiveSettings(this.ctx.settings, systemSymbol);
      const maxTraders = effectiveSettings.trading.maxTraderShips;

      // Count traders already actively running TRADE tasks in this system
      const activeTraderCountInSystem = ships.filter((ship) => {
        if (!automatedSymbols.has(ship.symbol)) return false;
        if (ship.nav.systemSymbol !== systemSymbol) return false;
        const roleRow = getShipRoleRow(ship.symbol);
        if (!roleRow?.currentTaskId) return false;
        const task = getFleetTask(roleRow.currentTaskId);
        return task?.type === "TRADE";
      }).length;

      // Skip entirely if already at or above cap
      const slotsRemaining = maxTraders - activeTraderCountInSystem;
      if (slotsRemaining <= 0) continue;

      // Find idle traders in this specific system
      const allIdleTraderShips = ships.filter((ship) => {
        if (!automatedSymbols.has(ship.symbol)) return false;
        if (isProbe(ship)) return false;
        if (ship.nav.systemSymbol !== systemSymbol) return false;
        const roleRow = getShipRoleRow(ship.symbol);
        const isCommandShipForTrading = roleRow?.role === "COMMAND";
        if (!isTraderEligible(ship, { ignoreWeaponry: isCommandShipForTrading })) return false;
        return roleRow?.currentTaskId == null;
      });

      if (allIdleTraderShips.length === 0) continue;

      // Respect per-system cap: only assign up to slotsRemaining ships
      const idleTraderShips = allIdleTraderShips.slice(0, slotsRemaining);

      assignTradeRoutes({
        ctx: { ...this.ctx, settings: effectiveSettings },
        ships,
        waypoints,
        systemSymbol,
        idleTraderShips,
        activeTradeTasks,
      });
    }
  }

  // ─── tickShips ─────────────────────────────────────────────────────────────

  /**
   * Advance each automated ship's active task by one step.
   *
   * 'complete' → mark task COMPLETE, clear ship's currentTaskId
   * 'failed'   → mark task FAILED, clear ship's currentTaskId (assignIdleShips
   *               will reassign next tick after seeing the ship is idle)
   * 'continue' → transition ASSIGNED → IN_PROGRESS on first tick; otherwise no-op
   */
  private async tickShips(ships: Ship[]): Promise<void> {
    await tickShipsFlow(this.ctx, ships);
  }

  // ─── assignIdleShips ───────────────────────────────────────────────────────

  /**
   * Assign new tasks to automated ships that currently have no active task.
   *
   * Assignment priority:
   *   1. If ship has contract cargo with outstanding terms → DELIVER_CONTRACT
   *   2. If ship has other cargo → SELL task (fallback to JETTISON when no market)
   *   3. If ship has empty cargo + mining laser → MINE task (MINER role)
   *   4. Otherwise → IDLE (no assignment)
   */
  private async assignIdleShips(ships: Ship[]): Promise<void> {
    const automatedSymbols = new Set(getAutomatedShips());
    const contractTermsBySymbol = await this.getOutstandingContractTermsBySymbol();
    const teamContextByShip = this.getMinerTeamContextByShip(
      ships.map((ship) => ship.symbol)
    );

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      // Use loose inequality so both null and undefined are treated as "no task".
      if (roleRow?.currentTaskId != null) continue;

      const teamContext = teamContextByShip.get(ship.symbol);
      const scopedTeamContext =
        teamContext?.teamType === "MINER" || teamContext?.teamType === "SIPHON"
          ? teamContext
          : undefined;

      const localContractTermsBySymbol = this.buildLocalContractTermsForShip(
        ship,
        scopedTeamContext,
        contractTermsBySymbol
      );

      if (ship.nav.status === "IN_TRANSIT") continue;

      const prevIdleTicks = roleRow?.idleTicks ?? 0;
      const isCommandShip = roleRow?.role === "COMMAND";

      const systemSymbol = ship.nav.systemSymbol;
      const shipX = ship.nav.route.destination.x;
      const shipY = ship.nav.route.destination.y;
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);

      const nonFuelCargo = ship.cargo.inventory.filter(
        (item) => item.symbol !== "FUEL"
      );

      const cargoSymbols = nonFuelCargo
        .filter((item) => item.units > 0)
        .map((item) => item.symbol);
      const protectedCargoSymbols = cargoSymbols.filter((symbol) =>
        localContractTermsBySymbol.has(symbol)
      );

      if (protectedCargoSymbols.length > 0) {
        const assignedDeliver = await this.createAndAssignDeliverContractTask(
          ship,
          protectedCargoSymbols,
          localContractTermsBySymbol
        );

        if (!assignedDeliver) {
          const assignedSell = await this.createAndAssignSellTask(
            ship,
            cargoSymbols,
            localContractTermsBySymbol
          );

          if (!assignedSell) {
            await this.createAndAssignJettisonTask(
              ship,
              cargoSymbols,
              new Map<string, OutstandingContractTerm[]>()
            );
          }

          orchestratorLogger.warn(
            "Contract cargo not locally deliverable; using sell/jettison fallback",
            {
              shipSymbol: ship.symbol,
              tradeSymbols: protectedCargoSymbols,
            }
          );
        }

        const nowHasTask = getShipRoleRow(ship.symbol)?.currentTaskId != null;
        if (nowHasTask) {
          clearShipIdleTracking(ship.symbol);
        } else {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
        }

        continue;
      }

      if (nonFuelCargo.length > 0) {
        const isMiner = hasMiningLaser(ship);
        const isSiphoner = this.hasSiphonCapabilities(ship);
        if ((isMiner || isSiphoner) && ship.cargo.units >= ship.cargo.capacity) {
          const disposition = this.decideMinerCargoDisposition(
            ship,
            cargoSymbols,
            ships,
            automatedSymbols,
            localContractTermsBySymbol,
            scopedTeamContext
          );

          if (disposition.jettisonSymbols.length > 0) {
            await this.createAndAssignJettisonTask(
              ship,
              disposition.jettisonSymbols,
              localContractTermsBySymbol
            );
            clearShipIdleTracking(ship.symbol);
            continue;
          }

          if (disposition.selfSellSymbols.length > 0) {
            const assignmentKey = buildSellFailureKey(disposition.selfSellSymbols);
            if (isShipTaskInBackoff(ship.symbol, assignmentKey)) {
              await this.handleIdleShip(ship, prevIdleTicks, "TASK_BACKOFF");
              continue;
            }

            const assignedSell = await this.createAndAssignSellTask(
              ship,
              disposition.selfSellSymbols,
              localContractTermsBySymbol
            );
            const nowHasTask =
              assignedSell && getShipRoleRow(ship.symbol)?.currentTaskId != null;
            if (nowHasTask) {
              clearShipIdleTracking(ship.symbol);
            } else {
              await this.handleIdleShip(ship, prevIdleTicks, "TASK_BACKOFF");
            }
            continue;
          }

          if (disposition.keepForHaulerSymbols.length > 0) {
            this.createAndAssignMinerHoldForHaulerTask(ship, scopedTeamContext);
            clearShipIdleTracking(ship.symbol);
            continue;
          }
        }

        const assignmentKey = buildSellFailureKey(cargoSymbols);
        if (isShipTaskInBackoff(ship.symbol, assignmentKey)) {
          await this.handleIdleShip(ship, prevIdleTicks, "TASK_BACKOFF");
          continue;
        }

        // Cargo on board — sell it before doing anything else.
        const assignedSell = await this.createAndAssignSellTask(
          ship,
          cargoSymbols,
          localContractTermsBySymbol
        );
        const nowHasTask =
          assignedSell && getShipRoleRow(ship.symbol)?.currentTaskId != null;
        if (nowHasTask) {
          clearShipIdleTracking(ship.symbol);
        } else {
          await this.handleIdleShip(ship, prevIdleTicks, "TASK_BACKOFF");
        }
      } else if (hasMiningLaser(ship)) {
        if (isCommandShip) {
          // COMMAND is trader-eligible despite the mining laser (weaponry is
          // ignored for COMMAND). If we reach here it means assignTradeRoutes
          // ran upstream this tick but found no viable routes yet (probe
          // coverage is still warming up). Stay idle; routes will appear once
          // probes have collected fresh snapshots.
          const reason = this.ctx.settings.fleet.traderTeamsEnabled
            ? "WAITING_FOR_TRADE_ROUTES"
            : "NO_ASSIGNMENT";
          await this.handleIdleShip(ship, prevIdleTicks, reason);
          continue;
        }

        // Empty hold with a mining laser — go mine (or survey first if needed).
        if (waypoints) {
          if (hasSurveyor(ship)) {
            // If this ship can also survey, check whether the best mining
            // waypoint has enough live surveys before assigning MINE.
            const targetWp = findBestMiningWaypoint(waypoints, "", shipX, shipY);
            if (targetWp) {
              const liveSurveys = getSurveysForWaypoint(targetWp.symbol);
              if (liveSurveys.length < 2) {
                // Fewer than 2 live surveys — do a SURVEY pass first.
                await this.createAndAssignSurveyTask(ship, targetWp.symbol);
                clearShipIdleTracking(ship.symbol);
              } else {
                  const assigned = await this.createAndAssignMineTask(
                    ship,
                    waypoints,
                    shipX,
                    shipY,
                    scopedTeamContext?.teamType === "MINER"
                      ? scopedTeamContext
                      : undefined
                  );
                if (assigned) {
                  clearShipIdleTracking(ship.symbol);
                } else {
                  await this.handleIdleShip(ship, prevIdleTicks, "NO_MINABLE_WAYPOINT");
                }
              }
            } else {
              // No extractable waypoint at all — fall through to MINE (will IDLE).
              const assigned = await this.createAndAssignMineTask(
                ship,
                waypoints,
                shipX,
                shipY,
                scopedTeamContext?.teamType === "MINER"
                  ? scopedTeamContext
                  : undefined
              );
              if (assigned) {
                clearShipIdleTracking(ship.symbol);
              } else {
                await this.handleIdleShip(ship, prevIdleTicks, "NO_MINABLE_WAYPOINT");
              }
            }
          } else {
            const assigned = await this.createAndAssignMineTask(
              ship,
              waypoints,
              shipX,
              shipY,
              scopedTeamContext?.teamType === "MINER"
                ? scopedTeamContext
                : undefined
            );
            if (assigned) {
              clearShipIdleTracking(ship.symbol);
            } else {
              await this.handleIdleShip(ship, prevIdleTicks, "NO_MINABLE_WAYPOINT");
            }
          }
        } else {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_WAYPOINT_CACHE");
        }
      } else if (this.hasSiphonCapabilities(ship)) {
        if (isCommandShip) {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
          continue;
        }

        if (waypoints) {
          const assigned = await this.createAndAssignSiphonTask(
            ship,
            waypoints,
            shipX,
            shipY,
            scopedTeamContext?.teamType === "SIPHON"
              ? scopedTeamContext
              : undefined
          );
          if (assigned) {
            clearShipIdleTracking(ship.symbol);
          } else {
            await this.handleIdleShip(ship, prevIdleTicks, "NO_MINABLE_WAYPOINT");
          }
        } else {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_WAYPOINT_CACHE");
        }
      } else {
        if (isCommandShip) {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
          continue;
        }

        if (roleRow?.role === "SCOUT") {
          const assigned = await this.assignScoutFallbackTask(ship, roleRow.role);
          if (assigned) {
            clearShipIdleTracking(ship.symbol);
          } else {
            await this.handleIdleShip(ship, prevIdleTicks, "SCOUT_SLEEP");
          }
          continue;
        }

        if (ship.cargo.capacity <= 0) {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_CARGO_CAPACITY");
          continue;
        }

        const isHaulerContext =
          roleRow?.role === "HAULER" || this.isDedicatedHaulerShip(ship, roleRow?.role);
        if (isHaulerContext) {
          await this.handleIdleShip(ship, prevIdleTicks, "HAULER_WAITING_PICKUP");
          continue;
        }

        const assigned = await this.assignScoutFallbackTask(ship, roleRow?.role);
        if (assigned) {
          clearShipIdleTracking(ship.symbol);
        } else {
          await this.handleIdleShip(
            ship,
            prevIdleTicks,
            isHaulerContext ? "HAULER_WAITING_PICKUP" : "NO_ASSIGNMENT"
          );
        }
      }
    }
  }

  private async handleIdleShip(
    ship: Ship,
    prevIdleTicks: number,
    reason: IdleReasonCode
  ): Promise<void> {
    const currentRole = getShipRoleRow(ship.symbol)?.role ?? "IDLE";
    const isSpecialized =
      reason === "SCOUT_SLEEP" ||
      reason === "HAULER_WAITING_PICKUP" ||
      reason === "TASK_BACKOFF";
    const threshold = isSpecialized
      ? IDLE_ESCALATE_TICKS_SPECIALIZED
      : IDLE_ESCALATE_TICKS;
    const nextIdleTicks = prevIdleTicks + 1;
    const isHaulerContext =
      currentRole === "HAULER" || this.isDedicatedHaulerShip(ship, currentRole);

    if (!isHaulerContext && currentRole !== "COMMAND" && nextIdleTicks >= threshold) {
      const assigned = await this.assignScoutFallbackTask(ship, currentRole);
      if (assigned) {
        clearShipIdleTracking(ship.symbol);
        return;
      }
    }

    upsertShipRole(ship.symbol, {
      role: currentRole === "COMMAND" ? "COMMAND" : "IDLE",
    });
    bumpShipIdleTracking(ship.symbol, reason);
  }

  private async assignScoutFallbackTask(
    ship: Ship,
    roleHint?: string
  ): Promise<boolean> {
    return assignScoutFallbackTaskFlow({
      ctx: this.ctx,
      ship,
      roleHint,
    });
  }

  private async getOutstandingContractTermsBySymbol(): Promise<
    Map<string, OutstandingContractTerm[]>
  > {
    return getOutstandingContractTermsBySymbolFlow(this.ctx);
  }

  private async createAndAssignDeliverContractTask(
    ship: Ship,
    cargoSymbols: string[],
    contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Promise<boolean> {
    return createAndAssignDeliverContractTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      cargoSymbols,
      contractTermsBySymbol
    );
  }

  // ─── Task creation helpers ─────────────────────────────────────────────────

  /**
   * Create and assign a MINE task for the most valuable known deposit.
   * Falls back to any asteroid if no market data is available yet.
   */
  private async createAndAssignMineTask(
    ship: Ship,
    waypoints: Waypoint[],
    shipX: number,
    shipY: number,
    team?: MinerTeamRoutingContext
  ): Promise<boolean> {
    return createAndAssignMineTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      waypoints,
      shipX,
      shipY,
      team
    );
  }

  private async createAndAssignSiphonTask(
    ship: Ship,
    waypoints: Waypoint[],
    shipX: number,
    shipY: number,
    team?: MinerTeamRoutingContext
  ): Promise<boolean> {
    return createAndAssignSiphonTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      waypoints,
      shipX,
      shipY,
      team
    );
  }

  /**
   * Create and assign a SURVEY task at the given waypoint.
   * After the survey completes the state machine transitions back to MINE.
   */
  private async createAndAssignSurveyTask(
    ship: Ship,
    targetWaypoint: string
  ): Promise<void> {
    await createAndAssignSurveyTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      targetWaypoint
    );
  }

  /**
   * Create and assign a SELL task for the given trade symbols.
   * Finds the best known market for the first item with a known sell price.
   */
  private async createAndAssignSellTask(
    ship: Ship,
    tradeSymbols: string[],
    contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Promise<boolean> {
    return createAndAssignSellTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      tradeSymbols,
      contractTermsBySymbol
    );
  }

  private async createAndAssignJettisonTask(
    ship: Ship,
    tradeSymbols: string[],
    contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Promise<void> {
    await createAndAssignJettisonTaskFlow(
      this.createTaskAssignerContext(),
      ship,
      tradeSymbols,
      contractTermsBySymbol
    );
  }

  // ─── checkMaintenance ──────────────────────────────────────────────────────

  /**
   * Inspect every automated ship for maintenance thresholds.
   *
   * Fuel below 20%:     create high-priority REFUEL task, preempt current task.
   * Condition below 50%: create REPAIR task, preempt current task.
   *
   * Already-running maintenance tasks of the same type are never interrupted.
   */
  private async checkMaintenance(ships: Ship[]): Promise<void> {
    await checkMaintenanceFlow(this.ctx, ships);
  }

  // ─── evaluateContracts ─────────────────────────────────────────────────────

  /**
   * Fetch offered contracts and accept any that are more profitable than
   * free-market selling of the required goods.
   *
   * V1 behaviour: accepts profitable contracts only.
   * Contract-targeted MINE tasks are a v2 concern.
   *
   * Runs once every CONTRACT_EVAL_INTERVAL ticks.
   */
  private async evaluateContracts(ships: Ship[]): Promise<void> {
    await evaluateContractsFlow(this.ctx, ships);
  }
}
