import "server-only";

import type { components } from "@/lib/api/types";
import type {
  TickContext,
  MineTaskMeta,
  SellTaskMeta,
  RefuelTaskMeta,
  RepairTaskMeta,
} from "@/lib/automation/types";
import { tickShip } from "@/lib/automation/ship-state-machine";
import {
  getBestSellMarket,
  getNearestFuelSource,
  getNearestShipyard,
} from "@/lib/automation/market-intelligence";
import {
  rankMinableGoods,
  shouldAcceptContract,
} from "@/lib/automation/trade-valuation";
import {
  createFleetTask,
  getFleetTask,
  assignFleetTask,
  updateFleetTaskStatus,
  completeFleetTask,
  failFleetTask,
  getShipRoleRow,
  upsertShipRole,
  getAutomatedShips,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { findBestMiningWaypoint } from "@/lib/mining-utils";
import { hasMiningLaser } from "@/lib/ship-capabilities";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

// ─── Module-level tick counter ────────────────────────────────────────────────
// Persists across tick boundaries (orchestrator is reinstantiated each tick).
// Used to gate infrequent operations like contract evaluation.
let evalTickCounter = 0;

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
 *   3. assignIdleShips   — hand out new tasks to ships with no current work
 *   4. evaluateContracts — periodically accept profitable offered contracts
 */
export class FleetOrchestrator {
  constructor(private ctx: TickContext) {}

  async tick(ships: Ship[]): Promise<void> {
    await this.checkMaintenance(ships);
    await this.tickShips(ships);
    await this.assignIdleShips(ships);

    evalTickCounter++;
    if (evalTickCounter % CONTRACT_EVAL_INTERVAL === 0) {
      await this.evaluateContracts(ships);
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
    const automatedSymbols = new Set(getAutomatedShips());

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (!roleRow?.currentTaskId) continue;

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
          upsertShipRole(ship.symbol, { currentTaskId: null });
          console.log(
            `[orchestrator] ${ship.symbol} completed task ${task.id} (${task.type})`
          );
        } else if (result === "failed") {
          failFleetTask(task.id);
          upsertShipRole(ship.symbol, { currentTaskId: null });
          console.warn(
            `[orchestrator] ${ship.symbol} failed task ${task.id} (${task.type})`
          );
        }
        // 'continue' — no state change needed; tick again next loop.
      } catch (err) {
        console.error(`[orchestrator] ${ship.symbol} tick threw:`, err);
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
   *   1. If ship has sellable cargo → SELL task (HAULER role)
   *   2. If ship has empty cargo + mining laser → MINE task (MINER role)
   *   3. Otherwise → IDLE (no assignment)
   */
  private async assignIdleShips(ships: Ship[]): Promise<void> {
    const automatedSymbols = new Set(getAutomatedShips());

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      // Use loose inequality so both null and undefined are treated as "no task".
      // eslint-disable-next-line eqeqeq
      if (roleRow?.currentTaskId != null) continue;

      const systemSymbol = ship.nav.systemSymbol;
      const shipX = ship.nav.route.destination.x;
      const shipY = ship.nav.route.destination.y;
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);

      const nonFuelCargo = ship.cargo.inventory.filter(
        (item) => item.symbol !== "FUEL"
      );

      if (nonFuelCargo.length > 0) {
        // Cargo on board — sell it before doing anything else.
        await this.createAndAssignSellTask(
          ship,
          nonFuelCargo.map((item) => item.symbol)
        );
      } else if (hasMiningLaser(ship)) {
        // Empty hold with a mining laser — go mine.
        if (waypoints) {
          await this.createAndAssignMineTask(ship, waypoints, shipX, shipY);
        } else {
          console.log(
            `[orchestrator] ${ship.symbol} — no waypoint cache for ${systemSymbol}, skipping mine assignment`
          );
        }
      } else {
        // No cargo, no mining laser — mark idle and wait.
        upsertShipRole(ship.symbol, { role: "IDLE" });
      }
    }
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
  ): Promise<void> {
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
        depositSymbol = valuation.tradeSymbol;
        targetWaypoint = wp.symbol;
        break;
      }
    }

    if (!targetWaypoint) {
      // No market snapshots yet — fall back to any extractable asteroid.
      const wp = findBestMiningWaypoint(waypoints, "", shipX, shipY);
      if (!wp) {
        console.log(
          `[orchestrator] ${ship.symbol} — no minable waypoints in ${systemSymbol}, ship is IDLE`
        );
        upsertShipRole(ship.symbol, { role: "IDLE" });
        return;
      }
      targetWaypoint = wp.symbol;
      // depositSymbol stays undefined → extract whatever comes out
    }

    const meta: MineTaskMeta = { targetWaypoint, depositSymbol };
    const task = createFleetTask({ type: "MINE", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, { role: "MINER", currentTaskId: task.id });

    console.log(
      `[orchestrator] ${ship.symbol} → MINE task ${task.id} at ${targetWaypoint}` +
        (depositSymbol ? ` for ${depositSymbol}` : " (any deposit)")
    );
  }

  /**
   * Create and assign a SELL task for the given trade symbols.
   * Finds the best known market for the first item with a known sell price.
   */
  private async createAndAssignSellTask(
    ship: Ship,
    tradeSymbols: string[]
  ): Promise<void> {
    let bestMarket: string | null = null;

    for (const sym of tradeSymbols) {
      const result = getBestSellMarket(sym, ship, this.ctx.resetDate);
      if (result) {
        bestMarket = result.waypointSymbol;
        break;
      }
    }

    if (!bestMarket) {
      console.log(
        `[orchestrator] ${ship.symbol} — no sell market found for [${tradeSymbols.join(", ")}], ship is IDLE`
      );
      upsertShipRole(ship.symbol, { role: "IDLE" });
      return;
    }

    const meta: SellTaskMeta = { targetMarket: bestMarket, tradeSymbols };
    const task = createFleetTask({ type: "SELL", metadata: meta });
    assignFleetTask(task.id, ship.symbol);
    upsertShipRole(ship.symbol, { role: "HAULER", currentTaskId: task.id });

    console.log(
      `[orchestrator] ${ship.symbol} → SELL task ${task.id} at ${bestMarket} (${tradeSymbols.join(", ")})`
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
    const automatedSymbols = new Set(getAutomatedShips());

    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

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

        const fuelSource = getNearestFuelSource(
          systemWaypoints,
          shipX,
          shipY,
          this.ctx.resetDate
        );
        if (!fuelSource) continue;

        const roleRow = getShipRoleRow(ship.symbol);
        if (roleRow?.currentTaskId) {
          const currentTask = getFleetTask(roleRow.currentTaskId);
          // Don't interrupt a REFUEL task that's already in flight.
          if (currentTask?.type === "REFUEL") continue;
          failFleetTask(roleRow.currentTaskId);
        }

        const meta: RefuelTaskMeta = { targetWaypoint: fuelSource.symbol };
        const task = createFleetTask({
          type: "REFUEL",
          metadata: meta,
          priority: REFUEL_PRIORITY,
        });
        assignFleetTask(task.id, ship.symbol);
        upsertShipRole(ship.symbol, { currentTaskId: task.id });

        console.log(
          `[orchestrator] ${ship.symbol} — fuel ${Math.round(fuelFraction * 100)}% < 20% → REFUEL task ${task.id} at ${fuelSource.symbol}`
        );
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

        console.log(
          `[orchestrator] ${ship.symbol} — condition ${Math.round(minCondition * 100)}% < 50% → REPAIR task ${task.id} at ${shipyard.symbol}`
        );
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
    const { data, error } = await client.GET("/my/contracts");
    if (error) {
      console.error(
        "[orchestrator] Failed to fetch contracts:",
        formatApiError(error)
      );
      return;
    }

    const contracts = data.data;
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
        console.error(
          `[orchestrator] Failed to accept contract ${contract.id}:`,
          formatApiError(acceptError)
        );
      } else {
        console.log(`[orchestrator] Accepted contract ${contract.id}`);
      }
    }
  }
}
