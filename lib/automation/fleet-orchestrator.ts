import "server-only";

import type { components } from "@/lib/api/types";
import type {
  TickContext,
  ShipRole,
  FleetTaskMeta,
  MineTaskMeta,
  HaulTaskMeta,
  SellTaskMeta,
  JettisonTaskMeta,
  DeliverContractMeta,
  SurveyTaskMeta,
  RefuelTaskMeta,
  RepairTaskMeta,
  AcquirePricingDataTaskMeta,
  PricingDataRouteTarget,
  PurchaseTaskMeta,
} from "@/lib/automation/types";
import {
  HAULER_TRANSITION_AT,
  MATURE_PHASE_AT,
  PURCHASE_PRIORITY,
  CREDIT_RESERVE,
  IDLE_ESCALATE_TICKS,
  IDLE_ESCALATE_TICKS_SPECIALIZED,
  DEDICATED_HAULER_MIN_CARGO_CAPACITY,
  DEDICATED_HAULER_MIN_FUEL_CAPACITY,
  CONTRACT_CACHE_TTL_MS,
} from "@/lib/automation/fleet-config";
import { tickShip } from "@/lib/automation/ship-state-machine";
import {
  getBestReachableSellMarket,
  getKnownSellMarketsForSymbol,
  getNearestReachableFuelSource,
  getNearestShipyard,
  isWaypointReachableWithCurrentFuel,
} from "@/lib/automation/market-intelligence";
import { getSystemWaypoints } from "@/lib/api/queries/systems";
import {
  rankMinableGoods,
  shouldAcceptContract,
} from "@/lib/automation/trade-valuation";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  createFleetTask,
  getFleetTask,
  assignFleetTask,
  updateFleetTaskStatus,
  completeFleetTask,
  failFleetTask,
  getShipRoleRow,
  upsertShipRole,
  bumpShipIdleTracking,
  clearShipIdleTracking,
  clearShipFailureTracking,
  getAutomatedShips,
  isShipTaskInBackoff,
  recordShipTaskFailure,
  updateFleetTaskMetadata,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getSurveysForWaypoint } from "@/lib/db/surveys";
import { findBestMiningWaypoint } from "@/lib/mining-utils";
import { hasMiningLaser, hasSurveyor } from "@/lib/ship-capabilities";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

type OutstandingContractTerm = {
  contractId: string;
  tradeSymbol: string;
  destinationWaypoint: string;
  unitsRemaining: number;
};

type ContractSnapshot = components["schemas"]["Contract"][];

type IdleReasonCode =
  | "SCOUT_SLEEP"
  | "HAULER_WAITING_PICKUP"
  | "NO_CARGO_CAPACITY"
  | "NO_MINABLE_WAYPOINT"
  | "NO_WAYPOINT_CACHE"
  | "TASK_BACKOFF"
  | "NO_ASSIGNMENT";

type MinerCargoDisposition = {
  selfSellSymbols: string[];
  keepForHaulerSymbols: string[];
  jettisonSymbols: string[];
};

function buildPricingDataTargets(waypoints: Waypoint[]): PricingDataRouteTarget[] {
  const targets = waypoints
    .map((wp) => {
      const hasMarket = wp.traits.some((t) => t.symbol === "MARKETPLACE");
      const hasShipyard = wp.traits.some((t) => t.symbol === "SHIPYARD");
      if (!hasMarket && !hasShipyard) return null;

      return {
        waypointSymbol: wp.symbol,
        hasMarket,
        hasShipyard,
      };
    })
    .filter((target): target is PricingDataRouteTarget => target !== null);

  if (targets.length <= 2) {
    return targets.sort((a, b) => a.waypointSymbol.localeCompare(b.waypointSymbol));
  }

  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  const unvisited = new Map(targets.map((target) => [target.waypointSymbol, target]));
  const start = [...targets]
    .sort((a, b) => a.waypointSymbol.localeCompare(b.waypointSymbol))[0];
  const route: PricingDataRouteTarget[] = [];
  let current: PricingDataRouteTarget | null = start;

  while (current) {
    route.push(current);
    unvisited.delete(current.waypointSymbol);
    if (unvisited.size === 0) break;

    const currentWp = waypointBySymbol.get(current.waypointSymbol);
    if (!currentWp) break;

    let next: PricingDataRouteTarget | null = null;
    let bestDist = Infinity;

    for (const candidate of unvisited.values()) {
      const candidateWp = waypointBySymbol.get(candidate.waypointSymbol);
      if (!candidateWp) continue;
      const dist = calcDistance(currentWp.x, currentWp.y, candidateWp.x, candidateWp.y);

      if (dist < bestDist) {
        bestDist = dist;
        next = candidate;
        continue;
      }

      if (dist === bestDist && next) {
        if (candidate.waypointSymbol.localeCompare(next.waypointSymbol) < 0) {
          next = candidate;
        }
      }
    }

    current = next;
  }

  for (const leftover of unvisited.values()) {
    route.push(leftover);
  }

  return route;
}

function partitionPricingRoute(
  route: PricingDataRouteTarget[],
  partitions: number
): PricingDataRouteTarget[][] {
  if (partitions <= 0 || route.length === 0) return [];

  const actualPartitions = Math.min(partitions, route.length);
  const baseSize = Math.floor(route.length / actualPartitions);
  const remainder = route.length % actualPartitions;
  const slices: PricingDataRouteTarget[][] = [];
  let cursor = 0;

  for (let i = 0; i < actualPartitions; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    slices.push(route.slice(cursor, cursor + size));
    cursor += size;
  }

  return slices;
}

export const __test_only = {
  buildPricingDataTargets,
  partitionPricingRoute,
};

function parseTaskFailureCodeHint(taskMessage: string): string | null {
  const match = taskMessage.match(/^([A-Z_]+)\s.*code=(\d+)/);
  if (!match) return null;
  const [, prefix, code] = match;
  return `${prefix}_${code}`;
}

function buildSellFailureKey(tradeSymbols: string[]): string {
  return `SELL:${normalizeTradeSymbols(tradeSymbols)}`;
}

function buildPurchaseFailureKey(targetShipyard: string, shipType: string): string {
  return `PURCHASE:${targetShipyard}:${shipType}`;
}

function getSystemFromWaypointSymbol(waypointSymbol: string): string | null {
  const parts = waypointSymbol.split("-");
  if (parts.length < 2) return null;
  return `${parts[0]}-${parts[1]}`;
}

function normalizeTradeSymbols(tradeSymbols: string[]): string {
  return [...new Set(tradeSymbols)].sort().join(",");
}

// ─── Module-level tick counter ────────────────────────────────────────────────
// Persists across tick boundaries (orchestrator is reinstantiated each tick).
// Used to gate infrequent operations like contract evaluation.
let evalTickCounter = 0;

let contractSnapshotCache: {
  data: ContractSnapshot;
  fetchedAt: number;
  dirty: boolean;
} = {
  data: [],
  fetchedAt: 0,
  dirty: true,
};

const orchestratorLogger = createAutomationLogger("orchestrator");

// ─── Constants ────────────────────────────────────────────────────────────────

/** How many ticks between contract evaluations. Contracts change slowly. */
const CONTRACT_EVAL_INTERVAL = 20;

/** Fuel fraction below which a REFUEL task is created (preempts current task). */
const FUEL_LOW_THRESHOLD = 0.2;

/** Minimum component condition before scheduling a REPAIR task. */
const CONDITION_LOW_THRESHOLD = 0.5;

/** Priority for auto-created REFUEL tasks. High enough to jump the queue. */
const REFUEL_PRIORITY = 10;

/** Priority for auto-created REPAIR tasks. */
const REPAIR_PRIORITY = 5;

// ─── Game phase detection ─────────────────────────────────────────────────────

type GamePhase = "BOOTSTRAP" | "GROWTH" | "MATURE";

/**
 * Determine the current fleet expansion phase based on the number of
 * dedicated miner ships (automated ships with role "MINER", excluding the
 * elected command ship).
 *
 * BOOTSTRAP — fewer than HAULER_TRANSITION_AT dedicated miners
 * GROWTH    — at least HAULER_TRANSITION_AT miners but fleet < MATURE_PHASE_AT
 * MATURE    — full fleet size reached
 */
function detectPhase(
  ships: Ship[],
  automatedSymbols: Set<string>,
  commandShipSymbol: string | null
): GamePhase {
  const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
  if (automatedShips.length === 0) return "BOOTSTRAP";

  const dedicatedMiners = automatedShips.filter((s) => {
    if (commandShipSymbol && s.symbol === commandShipSymbol) return false;
    const row = getShipRoleRow(s.symbol);
    return row?.role === "MINER";
  }).length;

  if (dedicatedMiners < HAULER_TRANSITION_AT) return "BOOTSTRAP";
  if (automatedShips.length < MATURE_PHASE_AT) return "GROWTH";
  return "MATURE";
}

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

  private markContractCacheDirty(): void {
    contractSnapshotCache.dirty = true;
    this.ctx.onContractStateChanged?.();
  }

  private async getContractsSnapshot(): Promise<ContractSnapshot> {
    const now = Date.now();
    const isStale =
      now - contractSnapshotCache.fetchedAt >= CONTRACT_CACHE_TTL_MS;

    if (!contractSnapshotCache.dirty && !isStale) {
      return contractSnapshotCache.data;
    }

    const client = createApiClient(this.ctx.token);
    const { data, error } = await client.GET("/my/contracts");

    if (error || !data) {
      throw new Error(
        `Failed to fetch contracts: ${formatApiError(error ?? "unknown error")}`
      );
    }

    contractSnapshotCache = {
      data: data.data,
      fetchedAt: now,
      dirty: false,
    };

    return contractSnapshotCache.data;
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
    if (hasMiningLaser(ship)) return false;
    return (
      ship.cargo.capacity >= DEDICATED_HAULER_MIN_CARGO_CAPACITY &&
      ship.fuel.capacity >= DEDICATED_HAULER_MIN_FUEL_CAPACITY
    );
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
    automatedSymbols: Set<string>
  ): MinerCargoDisposition {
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

  private createAndAssignMinerHoldForHaulerTask(ship: Ship): void {
    const waypoint = ship.nav.waypointSymbol;
    const task = createFleetTask({
      type: "MINE",
      metadata: {
        targetWaypoint: waypoint,
        haulerSymbol: "PENDING_HAULER",
        waitingForHauler: true,
      } as MineTaskMeta,
    });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: this.getRoleForAssignment(ship.symbol, "MINER"),
      currentTaskId: task.id,
    });
    orchestratorLogger.info("Holding cargo for hauler pickup", {
      shipSymbol: ship.symbol,
      waypointSymbol: waypoint,
      taskId: task.id,
      taskType: "MINE",
    });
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
    const systemSymbols = new Set(
      ships
        .filter((ship) => automatedSymbols.has(ship.symbol))
        .map((ship) => ship.nav.systemSymbol)
    );

    for (const systemSymbol of systemSymbols) {
      const cached = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);
      if (cached) continue;

      try {
        await getSystemWaypoints(this.ctx.token, systemSymbol);
        orchestratorLogger.info("Prewarmed waypoints", { systemSymbol });
      } catch (err) {
        orchestratorLogger.warn(
          "Failed to prewarm waypoints",
          { systemSymbol },
          err
        );
      }
    }
  }

  /**
   * Default hauler eligibility:
   * - automated
   * - no current task
   * - no mining laser
   * - cargo capacity > 0
   */
  private isIdleHaulerCandidate(ship: Ship): boolean {
    if (hasMiningLaser(ship)) return false;
    return this.isDedicatedHaulerShip(ship);
  }

  async tick(ships: Ship[]): Promise<void> {
    const automatedSymbols = new Set(getAutomatedShips());
    await this.prewarmWaypointCaches(ships, automatedSymbols);

    const commandShip = this.electCommandShip(ships, automatedSymbols);

    const phase = detectPhase(
      ships,
      automatedSymbols,
      commandShip?.symbol ?? null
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
    await this.tryPurchaseNextShip(ships, automatedSymbols, commandShip);
    await this.assignIdleShips(ships);
    await this.coordinateHaulers(ships);

    evalTickCounter++;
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

    type MinerEntry = {
      ship: Ship;
      taskId: number;
      meta: MineTaskMeta;
    };
    const minersByWaypoint = new Map<string, MinerEntry[]>();

    // Collect active MINE tasks by target waypoint.
    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (roleRow?.role !== "MINER" || roleRow.currentTaskId == null) continue;

      const task = getFleetTask(roleRow.currentTaskId);
      if (!task || task.type !== "MINE") continue;

      const meta = JSON.parse(task.metadata) as MineTaskMeta;
      const list = minersByWaypoint.get(meta.targetWaypoint) ?? [];
      list.push({ ship, taskId: task.id, meta });
      minersByWaypoint.set(meta.targetWaypoint, list);
    }

    if (minersByWaypoint.size === 0) return;

    // Track haulers already on HAUL tasks by mining waypoint.
    const haulingByWaypoint = new Map<string, string>();
    const idleHaulers: Ship[] = [];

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

    for (const [miningWaypoint, miners] of minersByWaypoint.entries()) {
      let assignedHauler = haulingByWaypoint.get(miningWaypoint);

      if (!assignedHauler) {
        const hauler = idleHaulers.shift();
        if (hauler) {
          const waypoints =
            getCachedSystemWaypoints(hauler.nav.systemSymbol, this.ctx.resetDate) ?? [];

          const preferredDeposit = miners.find((m) => m.meta.depositSymbol)?.meta
            .depositSymbol;
          const bestMarket = preferredDeposit
            ? getBestReachableSellMarket(preferredDeposit, hauler, this.ctx.resetDate)
            : null;

          const fallbackMarket = waypoints.find(
            (wp) =>
              wp.traits.some((t) => t.symbol === "MARKETPLACE") &&
              isWaypointReachableWithCurrentFuel(hauler, wp)
          );
          const sellMarket = bestMarket?.waypointSymbol ?? fallbackMarket?.symbol;

          if (sellMarket) {
            const isCommandShip = getShipRoleRow(hauler.symbol)?.role === "COMMAND";
            const haulMeta: HaulTaskMeta = {
              miningWaypoint,
              sellMarket,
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
              waypointSymbol: miningWaypoint,
              targetMarket: sellMarket,
            });
          }
        }
      }

      if (!assignedHauler) continue;

      // Annotate miners with assigned hauler for handoff mode.
      for (const miner of miners) {
        if (miner.meta.haulerSymbol === assignedHauler) continue;

        updateFleetTaskMetadata(miner.taskId, {
          ...miner.meta,
          haulerSymbol: assignedHauler,
          waitingForHauler: miner.meta.waitingForHauler ?? false,
        });

        const minerShip = shipBySymbol.get(miner.ship.symbol);
        if (minerShip) {
          orchestratorLogger.info("Linked miner to hauler", {
            shipSymbol: minerShip.symbol,
            haulerSymbol: assignedHauler,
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

    // Keep scouts/probes continuously collecting pricing intel.
    await this.assignPricingDataToScouts(ships, automatedSymbols);

    // Normal maintenance + task progression.
    await this.checkMaintenance(ships);
    await this.tickShips(ships);

    // Use the command frigate to expand the fleet whenever affordable.
    await this.tryPurchaseNextShip(ships, automatedSymbols, commandShip);

    await this.assignIdleShips(ships);
    await this.coordinateHaulers(ships);
  }

  private async assignPricingDataToScouts(
    ships: Ship[],
    automatedSymbols: Set<string>
  ): Promise<void> {
    const eligibleBySystem = new Map<string, Ship[]>();

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      const isProbeFrame = ship.frame.symbol.includes("PROBE");
      const isScout = roleRow?.role === "SCOUT" || isProbeFrame;
      if (!isScout) continue;
      if (roleRow?.currentTaskId != null) continue;

      const list = eligibleBySystem.get(ship.nav.systemSymbol) ?? [];
      list.push(ship);
      eligibleBySystem.set(ship.nav.systemSymbol, list);
    }

    for (const [systemSymbol, scouts] of eligibleBySystem.entries()) {
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate) ?? [];
      const fullRoute = buildPricingDataTargets(waypoints);
      if (fullRoute.length === 0) continue;

      const sortedScouts = [...scouts].sort((a, b) => a.symbol.localeCompare(b.symbol));
      const partitions = partitionPricingRoute(fullRoute, sortedScouts.length);

      for (let i = 0; i < partitions.length; i++) {
        const scout = sortedScouts[i];
        const route = partitions[i];
        if (!scout || route.length === 0) continue;

        const meta: AcquirePricingDataTaskMeta = {
          route,
          routeIndex: 0,
        };
        const task = createFleetTask({
          type: "ACQUIRE_PRICING_DATA",
          metadata: meta,
        });
        assignFleetTask(task.id, scout.symbol);
        upsertShipRole(scout.symbol, { role: "SCOUT", currentTaskId: task.id });

        orchestratorLogger.info("Assigned ACQUIRE_PRICING_DATA task", {
          shipSymbol: scout.symbol,
          taskId: task.id,
          taskType: "ACQUIRE_PRICING_DATA",
          routeWaypoints: route.length,
        });
      }
    }
  }

  private async tryPurchaseNextShip(
    ships: Ship[],
    automatedSymbols: Set<string>,
    commandShip: Ship | null
  ): Promise<void> {
    const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
    if (automatedShips.length === 0) return;

    const commandFrigate =
      commandShip && automatedSymbols.has(commandShip.symbol)
        ? commandShip
        : automatedShips.reduce((a, b) => (a.symbol < b.symbol ? a : b));

    const roleRow = getShipRoleRow(commandFrigate.symbol);
    if (roleRow?.currentTaskId != null) return;

    // Priority list index: skip the already-owned command frigate.
    const nextShipType = PURCHASE_PRIORITY[automatedShips.length - 1];
    if (!nextShipType) return;

    const waypoints =
      getCachedSystemWaypoints(commandFrigate.nav.systemSymbol, this.ctx.resetDate) ??
      [];
    const shipyard = getNearestShipyard(
      waypoints,
      commandFrigate.nav.route.destination.x,
      commandFrigate.nav.route.destination.y
    );
    if (!shipyard) return;

    const client = createApiClient(this.ctx.token);
    const { data: agentData, error: agentErr } = await client.GET("/my/agent");
    if (agentErr || !agentData) return;

    const credits = agentData.data.credits;

    // Try to price-check from shipyard data; if unavailable, use conservative floor.
    let affordable = credits >= CREDIT_RESERVE * 2;
    const { data: shipyardData } = await client.GET(
      "/systems/{systemSymbol}/waypoints/{waypointSymbol}/shipyard",
      {
        params: {
          path: {
            systemSymbol: commandFrigate.nav.systemSymbol,
            waypointSymbol: shipyard.symbol,
          },
        },
      }
    );
    if (shipyardData?.data.ships) {
      const listing = shipyardData.data.ships.find((s) => s.type === nextShipType);
      if (!listing) return;
      affordable = credits - listing.purchasePrice >= CREDIT_RESERVE;
    }

    if (!affordable) return;

    const meta: PurchaseTaskMeta = {
      targetShipyard: shipyard.symbol,
      shipType: nextShipType,
    };
    const purchaseFailureKey = buildPurchaseFailureKey(
      meta.targetShipyard,
      meta.shipType
    );
    if (isShipTaskInBackoff(commandFrigate.symbol, purchaseFailureKey)) return;

    const task = createFleetTask({ type: "PURCHASE", metadata: meta, priority: 8 });
    assignFleetTask(task.id, commandFrigate.symbol);
    upsertShipRole(commandFrigate.symbol, {
      role: this.getRoleForAssignment(commandFrigate.symbol, roleRow?.role ?? "IDLE"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned PURCHASE task", {
      shipSymbol: commandFrigate.symbol,
      taskId: task.id,
      taskType: "PURCHASE",
      shipType: nextShipType,
      targetWaypoint: shipyard.symbol,
    });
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
    const automatedSymbols = new Set(getAutomatedShips());

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (!roleRow?.currentTaskId) continue;

      // Skip ships that are sleeping (waiting for cooldown or in-transit arrival).
      if (roleRow.nextTickAt > Date.now()) continue;

      const task = getFleetTask(roleRow.currentTaskId);
      if (!task) {
        // Stale reference — the task row was deleted externally. Clear it.
        upsertShipRole(ship.symbol, { currentTaskId: null });
        continue;
      }

      // Already terminal — shouldn't normally happen, but clear the reference.
      if (task.status === "COMPLETE" || task.status === "FAILED") {
        upsertShipRole(ship.symbol, { currentTaskId: null });
        continue;
      }

      // Transition ASSIGNED → IN_PROGRESS on the ship's first active tick.
      if (task.status === "ASSIGNED") {
        updateFleetTaskStatus(task.id, "IN_PROGRESS");
      }

      try {
        const result = await tickShip(ship, task, this.ctx);

        if (result === "complete") {
          completeFleetTask(task.id);
          clearShipFailureTracking(ship.symbol);
          upsertShipRole(ship.symbol, { currentTaskId: null });
          orchestratorLogger.info("Completed task", {
            shipSymbol: ship.symbol,
            taskId: task.id,
            taskType: task.type,
          });
        } else if (result === "failed" || (typeof result === "object" && result.status === "failed")) {
          const reason = typeof result === "object" ? result.reason : undefined;
          const explicitHint =
            typeof result === "object" && result.failureKeyHint
              ? `:${result.failureKeyHint}`
              : "";
          const parsedHint = reason ? parseTaskFailureCodeHint(reason) : null;
          const hint = explicitHint || (parsedHint ? `:${parsedHint}` : "");
          const failureKey = `${task.type}${hint}`;
          const taskMeta = JSON.parse(task.metadata) as FleetTaskMeta;
          const finalFailureKey =
            task.type === "PURCHASE" &&
            typeof taskMeta === "object" &&
            taskMeta !== null &&
            "targetShipyard" in taskMeta &&
            "shipType" in taskMeta
              ? buildPurchaseFailureKey(
                  String(taskMeta.targetShipyard),
                  String(taskMeta.shipType)
                )
              : failureKey;

          const tracked = recordShipTaskFailure({
            shipSymbol: ship.symbol,
            failureKey: finalFailureKey,
            message: reason ?? `${task.type} task failed`,
          });

          failFleetTask(task.id);
          upsertShipRole(ship.symbol, { currentTaskId: null });
          orchestratorLogger.warn("Failed task", {
            shipSymbol: ship.symbol,
            taskId: task.id,
            taskType: task.type,
            reason: reason ?? "no reason provided",
            failureStreak: tracked.failureCount,
          });
        }
        // 'continue' — no state change needed; tick again next loop.
      } catch (err) {
        orchestratorLogger.error(
          "Ship tick threw",
          { shipSymbol: ship.symbol, taskType: task.type },
          err
        );
        const message = err instanceof Error ? err.message : String(err);
        recordShipTaskFailure({
          shipSymbol: ship.symbol,
          failureKey: `${task.type}:THROW`,
          message,
        });
        failFleetTask(task.id);
        upsertShipRole(ship.symbol, { currentTaskId: null });
      }
    }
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

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      // Use loose inequality so both null and undefined are treated as "no task".
      if (roleRow?.currentTaskId != null) continue;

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
        contractTermsBySymbol.has(symbol)
      );

      if (protectedCargoSymbols.length > 0) {
        const assignedDeliver = await this.createAndAssignDeliverContractTask(
          ship,
          protectedCargoSymbols,
          contractTermsBySymbol
        );

        if (!assignedDeliver) {
          // Edge case: cargo is contract-tagged but we have no deliverable target
          // with the current same-system automation capabilities.
          await this.createAndAssignJettisonTask(
            ship,
            cargoSymbols,
            new Map<string, OutstandingContractTerm[]>()
          );
          orchestratorLogger.warn(
            "Contract cargo has no deliverable target; assigned JETTISON fallback",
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
        if (isMiner && ship.cargo.units >= ship.cargo.capacity) {
          const disposition = this.decideMinerCargoDisposition(
            ship,
            cargoSymbols,
            ships,
            automatedSymbols
          );

          if (disposition.jettisonSymbols.length > 0) {
            await this.createAndAssignJettisonTask(
              ship,
              disposition.jettisonSymbols,
              contractTermsBySymbol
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
              contractTermsBySymbol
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
            this.createAndAssignMinerHoldForHaulerTask(ship);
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
          contractTermsBySymbol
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
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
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
                  shipY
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
                shipY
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
              shipY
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

        const assigned = await this.assignScoutFallbackTask(ship, roleRow?.role);
        if (assigned) {
          clearShipIdleTracking(ship.symbol);
        } else {
          await this.handleIdleShip(
            ship,
            prevIdleTicks,
            roleRow?.role === "HAULER" ? "HAULER_WAITING_PICKUP" : "NO_ASSIGNMENT"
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

    if (currentRole !== "COMMAND" && nextIdleTicks >= threshold) {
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
    const waypoints =
      getCachedSystemWaypoints(ship.nav.systemSymbol, this.ctx.resetDate) ?? [];
    const route = buildPricingDataTargets(waypoints);

    if (route.length === 0) return false;

    const meta: AcquirePricingDataTaskMeta = {
      route,
      routeIndex: 0,
    };
    const task = createFleetTask({
      type: "ACQUIRE_PRICING_DATA",
      metadata: meta,
    });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role:
        roleHint === "MINER" ||
        roleHint === "HAULER" ||
        roleHint === "SURVEYOR" ||
        roleHint === "SCOUT" ||
        roleHint === "COMMAND"
          ? roleHint
          : "IDLE",
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned ACQUIRE_PRICING_DATA fallback task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "ACQUIRE_PRICING_DATA",
      routeWaypoints: route.length,
    });
    return true;
  }

  private async getOutstandingContractTermsBySymbol(): Promise<
    Map<string, OutstandingContractTerm[]>
  > {
    const termsBySymbol = new Map<string, OutstandingContractTerm[]>();
    let contracts: ContractSnapshot;
    try {
      contracts = await this.getContractsSnapshot();
    } catch (error) {
      orchestratorLogger.warn("Failed to fetch contracts for assignment guard");
      if (error instanceof Error) {
        orchestratorLogger.warn("Contract snapshot error", {
          message: error.message,
        });
      }
      return termsBySymbol;
    }

    for (const contract of contracts) {
      if (!contract.accepted || contract.fulfilled) continue;

      for (const term of contract.terms.deliver ?? []) {
        const unitsRemaining = Math.max(0, term.unitsRequired - term.unitsFulfilled);
        if (unitsRemaining <= 0) continue;

        const existing = termsBySymbol.get(term.tradeSymbol) ?? [];
        existing.push({
          contractId: contract.id,
          tradeSymbol: term.tradeSymbol,
          destinationWaypoint: term.destinationSymbol,
          unitsRemaining,
        });
        termsBySymbol.set(term.tradeSymbol, existing);
      }
    }

    return termsBySymbol;
  }

  private async createAndAssignDeliverContractTask(
    ship: Ship,
    cargoSymbols: string[],
    contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Promise<boolean> {
    for (const symbol of cargoSymbols) {
      const terms = contractTermsBySymbol.get(symbol);
      if (!terms || terms.length === 0) continue;

      const shipSystem = ship.nav.systemSymbol;
      const deliverableTerm = terms.find((term) => {
        if (!term.destinationWaypoint) return false;
        const destinationSystem = getSystemFromWaypointSymbol(
          term.destinationWaypoint
        );
        return destinationSystem === shipSystem;
      });

      if (!deliverableTerm) continue;

      const term = deliverableTerm;
      const meta: DeliverContractMeta = {
        contractId: term.contractId,
        tradeSymbol: term.tradeSymbol,
        destinationWaypoint: term.destinationWaypoint,
        requiredUnitsSnapshot: term.unitsRemaining,
      };

      const task = createFleetTask({ type: "DELIVER_CONTRACT", metadata: meta });
      assignFleetTask(task.id, ship.symbol);
      upsertShipRole(ship.symbol, {
        role: this.getRoleForAssignment(ship.symbol, "HAULER"),
        currentTaskId: task.id,
      });

      orchestratorLogger.info("Assigned DELIVER_CONTRACT task", {
        shipSymbol: ship.symbol,
        taskId: task.id,
        taskType: "DELIVER_CONTRACT",
        contractId: term.contractId,
        tradeSymbol: term.tradeSymbol,
        targetWaypoint: term.destinationWaypoint,
      });
      return true;
    }

    return false;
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
    shipY: number
  ): Promise<boolean> {
    const systemSymbol = ship.nav.systemSymbol;
    const valuations = rankMinableGoods(systemSymbol, this.ctx.resetDate);

    let depositSymbol: string | undefined;
    let targetWaypoint: string | undefined;

    // Try each valuation descending by credits/hour until we find a waypoint.
    for (const valuation of valuations) {
      const wp = findBestMiningWaypoint(
        waypoints,
        valuation.tradeSymbol,
        shipX,
        shipY
      );
      if (wp) {
        if (!this.canShipReachWaypointWithFuelCapacity(ship, wp, ship.fuel.capacity)) {
          continue;
        }

        depositSymbol = valuation.tradeSymbol;
        targetWaypoint = wp.symbol;
        break;
      }
    }

    if (!targetWaypoint) {
      // No market snapshots yet — fall back to any extractable asteroid.
      const wp = findBestMiningWaypoint(waypoints, "", shipX, shipY);
      if (!wp) {
        orchestratorLogger.info("No minable waypoints found - ship set to IDLE", {
          shipSymbol: ship.symbol,
          systemSymbol,
        });
        upsertShipRole(ship.symbol, { role: "IDLE" });
        return false;
      }

      if (!this.canShipReachWaypointWithFuelCapacity(ship, wp, ship.fuel.capacity)) {
        orchestratorLogger.info(
          "Nearest minable waypoint unreachable at max fuel",
          {
            shipSymbol: ship.symbol,
            waypointSymbol: wp.symbol,
            fuelCapacity: ship.fuel.capacity,
          }
        );
        upsertShipRole(ship.symbol, { role: "IDLE" });
        return false;
      }

      targetWaypoint = wp.symbol;
      // depositSymbol stays undefined → extract whatever comes out
    }

    const targetWp = waypoints.find((wp) => wp.symbol === targetWaypoint);
    if (
      targetWp &&
      this.estimateFuelToWaypoint(ship, targetWp) > ship.fuel.current
    ) {
      const reachableFuel = getNearestReachableFuelSource(
        ship,
        waypoints,
        this.ctx.resetDate
      );
      const hasFuelCargo = ship.cargo.inventory.some(
        (item) => item.symbol === "FUEL" && item.units > 0
      );
      const refuelTarget =
        reachableFuel?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);

      if (refuelTarget) {
        const refuelTask = createFleetTask({
          type: "REFUEL",
          metadata: { targetWaypoint: refuelTarget } as RefuelTaskMeta,
          priority: REFUEL_PRIORITY,
        });
        assignFleetTask(refuelTask.id, ship.symbol);
        upsertShipRole(ship.symbol, {
          role: this.getRoleForAssignment(ship.symbol, "MINER"),
          currentTaskId: refuelTask.id,
        });
        orchestratorLogger.info("Assigned REFUEL before MINE", {
          shipSymbol: ship.symbol,
          taskId: refuelTask.id,
          taskType: "REFUEL",
          targetWaypoint,
          waypointSymbol: refuelTarget,
        });
        return true;
      }

      return false;
    }

    const meta: MineTaskMeta = { targetWaypoint, depositSymbol };
    const task = createFleetTask({ type: "MINE", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: this.getRoleForAssignment(ship.symbol, "MINER"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned MINE task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "MINE",
      targetWaypoint,
      depositSymbol: depositSymbol ?? "ANY",
    });
    return true;
  }

  /**
   * Create and assign a SURVEY task at the given waypoint.
   * After the survey completes the state machine transitions back to MINE.
   */
  private async createAndAssignSurveyTask(
    ship: Ship,
    targetWaypoint: string
  ): Promise<void> {
    const meta: SurveyTaskMeta = { targetWaypoint, returnToTask: "MINE" };
    const task = createFleetTask({ type: "SURVEY", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: this.getRoleForAssignment(ship.symbol, "MINER"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned SURVEY task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "SURVEY",
      targetWaypoint,
    });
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
    let bestMarket: string | null = null;

    for (const sym of tradeSymbols) {
      const result = getBestReachableSellMarket(sym, ship, this.ctx.resetDate);
      if (result) {
        bestMarket = result.waypointSymbol;
        break;
      }
    }

    if (!bestMarket) {
      const failureKey = buildSellFailureKey(tradeSymbols);

      const knownMatches = tradeSymbols.flatMap((sym) =>
        getKnownSellMarketsForSymbol(sym, ship, this.ctx.resetDate)
      );
      const hasKnownButUnreachableMarket = knownMatches.length > 0;
      const hasMarketReachableAtFullTank = knownMatches.some(
        (match) => match.fuelRequired <= ship.fuel.capacity
      );

      if (hasKnownButUnreachableMarket) {
        if (!hasMarketReachableAtFullTank) {
          await this.createAndAssignJettisonTask(
            ship,
            tradeSymbols,
            contractTermsBySymbol
          );

          recordShipTaskFailure({
            shipSymbol: ship.symbol,
            failureKey,
            message:
              "Known sell markets are unreachable even at max fuel; assigned JETTISON",
          });

          orchestratorLogger.warn(
            "Sell markets unreachable at max fuel; assigned JETTISON",
            {
              shipSymbol: ship.symbol,
              tradeSymbols,
              fuelCapacity: ship.fuel.capacity,
            }
          );
          return true;
        }

        const waypoints =
          getCachedSystemWaypoints(ship.nav.systemSymbol, this.ctx.resetDate) ?? [];
        const reachableFuel = getNearestReachableFuelSource(
          ship,
          waypoints,
          this.ctx.resetDate
        );

        const hasFuelCargo = ship.cargo.inventory.some(
          (item) => item.symbol === "FUEL" && item.units > 0
        );

        const refuelTarget = reachableFuel?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);

        if (refuelTarget) {
          const task = createFleetTask({
            type: "REFUEL",
            metadata: { targetWaypoint: refuelTarget } as RefuelTaskMeta,
            priority: REFUEL_PRIORITY,
          });
          assignFleetTask(task.id, ship.symbol);
          upsertShipRole(ship.symbol, {
            role: this.getRoleForAssignment(ship.symbol, "HAULER"),
            currentTaskId: task.id,
          });

          recordShipTaskFailure({
            shipSymbol: ship.symbol,
            failureKey,
            message:
              "No reachable sell market with current fuel; assigned REFUEL recovery",
          });

          orchestratorLogger.warn(
            "No reachable sell market with current fuel; assigned REFUEL recovery",
            {
              shipSymbol: ship.symbol,
              tradeSymbols,
              taskId: task.id,
              taskType: "REFUEL",
              targetWaypoint: refuelTarget,
            }
          );
          return true;
        }

        const tracked = recordShipTaskFailure({
          shipSymbol: ship.symbol,
          failureKey,
          message: "No reachable sell market and no reachable fuel source",
        });

        orchestratorLogger.warn("No reachable sell market; entering backoff", {
          shipSymbol: ship.symbol,
          tradeSymbols,
          backoffSeconds: Math.max(
            0,
            Math.ceil((tracked.backoffUntil - Date.now()) / 1000)
          ),
        });
        return false;
      }

      await this.createAndAssignJettisonTask(ship, tradeSymbols, contractTermsBySymbol);

      orchestratorLogger.info(
        "No sell market found; assigned JETTISON",
        {
          shipSymbol: ship.symbol,
          tradeSymbols,
        }
      );
      return true;
    }

    const meta: SellTaskMeta = { targetMarket: bestMarket, tradeSymbols };
    const task = createFleetTask({ type: "SELL", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: this.getRoleForAssignment(ship.symbol, "HAULER"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned SELL task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "SELL",
      targetMarket: bestMarket,
      tradeSymbols,
    });
    return true;
  }

  private async createAndAssignJettisonTask(
    ship: Ship,
    tradeSymbols: string[],
    contractTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Promise<void> {
    const keepSymbols = tradeSymbols.filter((symbol) =>
      contractTermsBySymbol.has(symbol)
    );
    const jettisonSymbols = tradeSymbols.filter(
      (symbol) => symbol !== "FUEL" && !keepSymbols.includes(symbol)
    );

    if (jettisonSymbols.length === 0) {
      upsertShipRole(ship.symbol, {
        role: this.getRoleForAssignment(ship.symbol, "IDLE"),
      });
      return;
    }

    const meta: JettisonTaskMeta = {
      tradeSymbols: jettisonSymbols,
      keepSymbols,
    };

    const task = createFleetTask({ type: "JETTISON", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, {
      role: this.getRoleForAssignment(ship.symbol, "HAULER"),
      currentTaskId: task.id,
    });

    orchestratorLogger.info("Assigned JETTISON task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      taskType: "JETTISON",
      tradeSymbols: jettisonSymbols,
      keepSymbols,
    });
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
    const automatedSymbols = new Set(getAutomatedShips());

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      if (ship.nav.status === "IN_TRANSIT") continue;

      const systemWaypoints = getCachedSystemWaypoints(
        ship.nav.systemSymbol,
        this.ctx.resetDate
      );
      const shipX = ship.nav.route.destination.x;
      const shipY = ship.nav.route.destination.y;

      // ── Fuel check ──────────────────────────────────────────────────────
      const fuelFraction =
        ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;

      if (fuelFraction < FUEL_LOW_THRESHOLD) {
        if (!systemWaypoints) continue;

        const fuelSource = getNearestReachableFuelSource(
          ship,
          systemWaypoints,
          this.ctx.resetDate
        );

        const hasFuelCargo = ship.cargo.inventory.some(
          (item) => item.symbol === "FUEL" && item.units > 0
        );

        const refuelTarget =
          fuelSource?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);
        if (!refuelTarget) continue;

        const roleRow = getShipRoleRow(ship.symbol);
        if (roleRow?.currentTaskId) {
          const currentTask = getFleetTask(roleRow.currentTaskId);
          // Don't interrupt a REFUEL task that's already in flight.
          if (currentTask?.type === "REFUEL") continue;
          failFleetTask(roleRow.currentTaskId);
        }

        const meta: RefuelTaskMeta = { targetWaypoint: refuelTarget };
        const task = createFleetTask({
          type: "REFUEL",
          metadata: meta,
          priority: REFUEL_PRIORITY,
        });
        assignFleetTask(task.id, ship.symbol);
        upsertShipRole(ship.symbol, { currentTaskId: task.id });

        orchestratorLogger.info("Maintenance assigned REFUEL task", {
          shipSymbol: ship.symbol,
          taskId: task.id,
          taskType: "REFUEL",
          fuelPercent: Math.round(fuelFraction * 100),
          targetWaypoint: refuelTarget,
        });
        // Fuel handled — skip condition check this tick to avoid dual preemption.
        continue;
      }

      // ── Condition check ──────────────────────────────────────────────────
      const minCondition = Math.min(
        ship.frame.condition,
        ship.reactor.condition,
        ship.engine.condition
      );

      if (minCondition < CONDITION_LOW_THRESHOLD) {
        if (!systemWaypoints) continue;

        const shipyard = getNearestShipyard(systemWaypoints, shipX, shipY);
        if (!shipyard) continue;

        const roleRow = getShipRoleRow(ship.symbol);
        if (roleRow?.currentTaskId) {
          const currentTask = getFleetTask(roleRow.currentTaskId);
          // Don't interrupt a REPAIR task already in progress.
          if (currentTask?.type === "REPAIR") continue;
          failFleetTask(roleRow.currentTaskId);
        }

        const meta: RepairTaskMeta = { targetWaypoint: shipyard.symbol };
        const task = createFleetTask({
          type: "REPAIR",
          metadata: meta,
          priority: REPAIR_PRIORITY,
        });
        assignFleetTask(task.id, ship.symbol);
        upsertShipRole(ship.symbol, { currentTaskId: task.id });

        orchestratorLogger.info("Maintenance assigned REPAIR task", {
          shipSymbol: ship.symbol,
          taskId: task.id,
          taskType: "REPAIR",
          conditionPercent: Math.round(minCondition * 100),
          targetWaypoint: shipyard.symbol,
        });
      }
    }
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
    const client = createApiClient(this.ctx.token);

    let contracts: ContractSnapshot;
    try {
      contracts = await this.getContractsSnapshot();
    } catch (error) {
      orchestratorLogger.error("Failed to fetch contracts", {
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    const offeredContracts = contracts.filter((c) => !c.accepted && !c.fulfilled);
    if (offeredContracts.length === 0) return;

    // Use the first automated ship's system for market valuations.
    const automatedSymbols = new Set(getAutomatedShips());
    const firstAutomatedShip = ships.find((s) => automatedSymbols.has(s.symbol));
    if (!firstAutomatedShip) return;

    const systemSymbol = firstAutomatedShip.nav.systemSymbol;
    const valuations = rankMinableGoods(systemSymbol, this.ctx.resetDate);
    // If no market snapshots yet, we can't evaluate — skip.
    if (valuations.length === 0) return;

    for (const contract of offeredContracts) {
      if (!shouldAcceptContract(contract, valuations)) continue;

      const { error: acceptError } = await client.POST(
        "/my/contracts/{contractId}/accept",
        { params: { path: { contractId: contract.id } } }
      );

      if (acceptError) {
        orchestratorLogger.error("Failed to accept contract", {
          contractId: contract.id,
          message: formatApiError(acceptError),
        });
      } else {
        this.markContractCacheDirty();
        orchestratorLogger.info("Accepted contract", {
          contractId: contract.id,
        });
      }
    }
  }
}
