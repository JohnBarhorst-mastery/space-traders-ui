import "server-only";

import type {
  TickContext,
  ShipRole,
  AcquirePricingDataTaskMeta,
} from "@/lib/automation/types";
import { makeExecuteContext } from "@/lib/automation/tick-context";
import {
  IDLE_ESCALATE_TICKS,
  IDLE_ESCALATE_TICKS_SPECIALIZED,
  IDLE_ESCALATE_TICKS_HAULER_STUCK,
  DEDICATED_HAULER_MIN_CARGO_CAPACITY,
  DEDICATED_HAULER_MIN_FUEL_CAPACITY,
} from "@/lib/automation/fleet-config";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  getFleetTask,
  getShipRoleRow,
  upsertShipRole,
  assignTaskToShip,
  bumpShipIdleTracking,
  clearShipIdleTracking,
  getAutomatedShips,
  ensureShipRoleDefaults,
  isShipTaskInBackoff,
  createFleetTask,
  assignFleetTask,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getProbeAssignment } from "@/lib/db/probe-assignments";
import {
  hasGasSiphon,
  hasMiningLaser,
  isTraderEligible,
  isProbe,
} from "@/lib/ship-capabilities";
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
  checkMaintenance as checkMaintenanceFlow,
} from "@/lib/automation/fleet-orchestrator/maintenance";
import {
  tickShips as tickShipsFlow,
} from "@/lib/automation/fleet-orchestrator/tick-ships";
import {
  executeContractOps as executeContractOpsFlow,
  planContractOps as planContractOpsFlow,
  getOutstandingContractTermsBySymbol as getOutstandingContractTermsBySymbolFlow,
} from "@/lib/automation/fleet-orchestrator/contracts";
import {
  prewarmWaypointCaches as prewarmWaypointCachesFlow,
} from "@/lib/automation/fleet-orchestrator/waypoint-cache";
import {
  assignMarketScanTask as assignMarketScanTaskFlow,
} from "@/lib/automation/fleet-orchestrator/market-scan-assignment";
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
  logDriftUsageMetric,
  logFuelSourceInventory,
  summarizeFuelSourceInventory,
} from "@/lib/automation/routing/diagnostics";
import {
  isExpansionReady,
  tryLaunchExpansion,
  tryLaunchConstruction,
  commandIsAlreadyConstructing,
  getActiveSystems,
} from "@/lib/automation/fleet-orchestrator/expansion-trigger";
import { getEffectiveSettings } from "@/lib/settings";
import {
  createAndAssignDeliverContractTask as createAndAssignDeliverContractTaskFlow,
  createAndAssignJettisonTask as createAndAssignJettisonTaskFlow,
  createAndAssignSellTask as createAndAssignSellTaskFlow,
} from "@/lib/automation/fleet-orchestrator/task-assigners";
import type {
  GamePhase,
  IdleReasonCode,
  OutstandingContractTerm,
  Ship,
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
 * Called once per automation loop iteration with the top-of-tick snapshot
 * (built in `automation-loop.ts`). The orchestrator enforces a strict
 * **Snapshot → Plan → Execute** discipline:
 *
 *   - **Plan phases** read `ctx.snapshot.ships` / `ctx.snapshot.agent` and
 *     write DB task assignments. They MUST NOT make API mutations.
 *   - **Execute phases** (`tickShips`, `executeContractOps`) receive an
 *     `ExecuteContext` and are the only phases allowed to POST/PATCH/DELETE.
 *
 * Ships that become idle during Execute are NOT reassigned in the same tick —
 * they wait for the next tick's fresh snapshot. See
 * `.opencode/plans/phase-separated-tick-refactor.md`.
 *
 * Order of operations per tick (both `growthTick` and `bootstrapTick`):
 *   Plan:
 *     - prewarmWaypointCaches
 *     - emitRoutingDiagnostics
 *     - electCommandShip
 *     - detectPhase
 *     - checkMaintenance
 *     - deployProbes
 *     - assignIdleShips  (uses `snapshot.topOfTickBusyShips`)
 *     - tryPurchaseNextShip
 *     - tryLaunchConstruction (optional; expansion-gated)
 *     - assignTradeRoutes
 *     - tryLaunchExpansion (optional; expansion-gated)
 *   Execute:
 *     - tickShips
 *     - evaluateContracts (every N ticks; will split in Phase 2 refactor)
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

  private createTaskAssignerContext() {
    return {
      ctx: this.ctx,
      getRoleForAssignment: this.getRoleForAssignment.bind(this),
    };
  }

  private isDedicatedHaulerShip(ship: Ship, roleHint?: string): boolean {
    if (hasMiningLaser(ship) || hasGasSiphon(ship)) return false;
    return (
      ship.cargo.capacity >= DEDICATED_HAULER_MIN_CARGO_CAPACITY &&
      ship.fuel.capacity >= DEDICATED_HAULER_MIN_FUEL_CAPACITY
    );
  }

  private isTermDeliverableForShip(
    term: OutstandingContractTerm,
    ship: Ship
  ): boolean {
    const destinationSystem = getSystemFromWaypointSymbol(term.destinationWaypoint);
    return destinationSystem === ship.nav.systemSymbol;
  }

  private buildLocalContractTermsForShip(
    ship: Ship,
    allTermsBySymbol: Map<string, OutstandingContractTerm[]>
  ): Map<string, OutstandingContractTerm[]> {
    const local = new Map<string, OutstandingContractTerm[]>();

    for (const [symbol, terms] of allTermsBySymbol.entries()) {
      const deliverable = terms.filter((term) =>
        this.isTermDeliverableForShip(term, ship)
      );
      if (deliverable.length > 0) {
        local.set(symbol, deliverable);
      }
    }

    return local;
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

  /**
   * Phase 0 routing diagnostics.
   *
   * - Logs a per-system fuel-source inventory (CONFIRMED / PLAUSIBLE counts +
   *   symbol lists). Dedup-aware — only emits when the inventory shape
   *   changes so we don't spam.
   * - Logs a per-tick DRIFT-usage metric when any ship is currently in
   *   DRIFT flight mode. This is the canary we'll watch as the unified
   *   planner rolls out.
   *
   * All calls are pure SQLite reads; no API traffic.
   */
  private emitRoutingDiagnostics(
    ships: Ship[],
    automatedSymbols: Set<string>
  ): void {
    const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
    logDriftUsageMetric(automatedShips);

    const systemSymbols = new Set<string>();
    for (const ship of automatedShips) systemSymbols.add(ship.nav.systemSymbol);

    for (const systemSymbol of systemSymbols) {
      const waypoints = getCachedSystemWaypoints(systemSymbol, this.ctx.resetDate);
      if (!waypoints) continue;
      const inv = summarizeFuelSourceInventory(
        systemSymbol,
        waypoints,
        this.ctx.resetDate
      );
      logFuelSourceInventory(inv);
    }
  }

  async tick(ships: Ship[]): Promise<void> {
    ensureShipRoleDefaults(ships.map((ship) => ship.symbol));
    const automatedSymbols = new Set(getAutomatedShips());
    await this.prewarmWaypointCaches(ships, automatedSymbols);

    // Phase 0 diagnostics — cheap, dedup-aware, off-by-default nothing.
    // Emits one line per system when its fuel-source inventory changes and
    // one line per tick when any ship is in DRIFT flight mode.
    this.emitRoutingDiagnostics(ships, automatedSymbols);

    const commandShip = this.electCommandShip(ships, automatedSymbols);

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
    // ── PLAN phase ─────────────────────────────────────────────────────────
    //
    // All decision-making runs against the top-of-tick snapshot. Every phase
    // here reads from `this.ctx.snapshot` / DB and writes DB task assignments
    // only. No API mutations happen in Plan.
    //
    // `tryPurchaseNextShip` used to run AFTER `tickShips` and needed a
    // `purchaseCompletedThisTick` flag to avoid double-purchasing before the
    // new ship appeared in the fleet list. Under the new discipline it runs
    // in Plan (before any execution) and always sees pre-execution state, so
    // no such flag is needed.
    await this.checkMaintenance(ships);
    this.deployProbes(ships);
    await this.assignIdleShips(ships);
    await this.tryPurchaseNextShip(ships, automatedSymbols, commandShip, "GROWTH");

    // If expansion is enabled and the jump gate is under construction, try to
    // assign COMMAND to supply construction materials. Runs before trade
    // assignment so COMMAND is pulled off TRADE when materials are affordable.
    const constructionLaunched =
      commandShip && this.ctx.settings.expansion.enabled
        ? await tryLaunchConstruction({
            ctx: this.ctx,
            ships,
            automatedSymbols,
            commandShip,
          })
        : false;

    // Assign trade routes to idle TRADER-eligible ships.
    await this.assignTradeRoutes(ships, automatedSymbols);

    // Check expansion trigger: if enough SHUTTLEs are trading and expansion is
    // enabled, launch COMMAND on an ESTABLISH_SYSTEM mission. Skipped when
    // construction just launched (COMMAND is unavailable) or when COMMAND is
    // already constructing the jump gate.
    if (
      !constructionLaunched &&
      commandShip &&
      isExpansionReady(this.ctx, ships, automatedSymbols) &&
      !commandIsAlreadyConstructing(ships, automatedSymbols)
    ) {
      await tryLaunchExpansion({
        ctx: this.ctx,
        ships,
        automatedSymbols,
        commandShip,
      });
    }

    // Contract Plan half — decide which contracts to accept/fulfill.
    // Runs every N ticks (contracts change slowly).
    const evalTickCounter = incrementEvalTickCounter();
    if (evalTickCounter % CONTRACT_EVAL_INTERVAL === 0) {
      await this.planContractOps(ships);
    }

    // ── EXECUTE phase ──────────────────────────────────────────────────────
    //
    // API mutations happen here. `tickShips` receives an `ExecuteContext` so
    // the type system enforces that downstream helpers requiring mutation
    // capability can only be reached from this phase.
    await this.tickShips(ships);

    // Contract Execute half — read intents queued above (or from previous
    // Plan ticks) and perform the accept/fulfill POSTs.
    await this.executeContractOps();
  }

  private async bootstrapTick(
    ships: Ship[],
    automatedSymbols: Set<string>,
    commandShip: Ship | null
  ): Promise<void> {
    // ── PLAN phase ─────────────────────────────────────────────────────────
    await this.checkMaintenance(ships);
    this.deployProbes(ships);
    await this.assignIdleShips(ships);
    await this.tryPurchaseNextShip(ships, automatedSymbols, commandShip, "BOOTSTRAP");
    await this.assignTradeRoutes(ships, automatedSymbols);

    // Bootstrap aggressively evaluates contracts each tick (not gated by
    // CONTRACT_EVAL_INTERVAL). Plan half runs before Execute.
    await this.planContractOps(ships);

    // ── EXECUTE phase ──────────────────────────────────────────────────────
    await this.tickShips(ships);
    await this.executeContractOps();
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
  private async assignTradeRoutes(ships: Ship[], automatedSymbols: Set<string>): Promise<void> {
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

    // Credit budget for trade route assignments this tick — comes from the
    // top-of-tick snapshot. Shared across all systems so home + secondary
    // assignments don't double-spend. The BUY-time check inside `tickTrade`
    // still enforces the floor at execution time as a mid-execute safety.
    const creditFloor = this.ctx.settings.credits.tradeCreditFloor;
    const creditBudget = {
      remaining: Math.max(0, this.ctx.snapshot.agent.credits - creditFloor),
    };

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

      await assignTradeRoutes({
        ctx: { ...this.ctx, settings: effectiveSettings },
        ships,
        waypoints,
        systemSymbol,
        idleTraderShips,
        activeTradeTasks,
        creditBudget,
      });
    }
  }

  // ─── tickShips ─────────────────────────────────────────────────────────────

  /**
   * Advance each automated ship's active task by one step. **Execute phase** —
   * receives an `ExecuteContext` so downstream API-mutating helpers can be
   * reached.
   *
   * 'complete' → mark task COMPLETE, clear ship's currentTaskId
   * 'failed'   → mark task FAILED, clear ship's currentTaskId (assignIdleShips
   *               will reassign next tick after seeing the ship is idle in the
   *               next fresh snapshot)
   * 'continue' → transition ASSIGNED → IN_PROGRESS on first tick; otherwise no-op
   */
  private async tickShips(ships: Ship[]): Promise<void> {
    await tickShipsFlow(makeExecuteContext(this.ctx), ships);
  }

  // ─── assignIdleShips ───────────────────────────────────────────────────────

  /**
   * Assign new tasks to automated ships that currently have no active task.
   *
   * Assignment priority:
   *   1. If ship has contract cargo with outstanding terms → DELIVER_CONTRACT
   *   2. If ship has other cargo → SELL task (fallback to JETTISON when no market)
   *   3. Otherwise → IDLE (no assignment)
   */
  private async assignIdleShips(ships: Ship[]): Promise<void> {
    const automatedSymbols = new Set(getAutomatedShips());
    const contractTermsBySymbol = await this.getOutstandingContractTermsBySymbol();

    let processedShipIndex = 0;
    for (const ship of ships) {
      if (!automatedSymbols.has(ship.symbol)) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      // Use loose inequality so both null and undefined are treated as "no task".
      if (roleRow?.currentTaskId != null) continue;

      // Cooperative yield between ships that actually get processed. Sell/jettison
      // decisions call `getBestNetSellMarketForCargo`, which runs ~56 planner
      // calls per candidate market — enough to matter when many ships are idle at
      // once. See `.opencode/plans/route-planner-refactor.md`.
      if (processedShipIndex > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      processedShipIndex++;

      const localContractTermsBySymbol = this.buildLocalContractTermsForShip(
        ship,
        contractTermsBySymbol
      );

      if (ship.nav.status === "IN_TRANSIT") continue;

      const prevIdleTicks = roleRow?.idleTicks ?? 0;
      const isCommandShip = roleRow?.role === "COMMAND";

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
      } else {
        if (isCommandShip) {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
          continue;
        }

        // BEACON ships are permanently stationed at a single waypoint.
        // assignBeaconSentinelTask handles both the "has assignment" case
        // (creates/restores the 1-waypoint sentinel task) and the "no assignment
        // yet" case (keeps role BEACON, bumps idle tracking, waits for
        // deployProbesWithWaypoints to station the probe). BEACON ships never
        // reach the cargo-capacity, hauler, or general-fallback branches below.
        if (roleRow?.role === "BEACON") {
          await this.assignBeaconSentinelTask(ship, prevIdleTicks);
          continue;
        }

        if (ship.cargo.capacity <= 0) {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_CARGO_CAPACITY");
          continue;
        }

        const isHaulerContext = this.isDedicatedHaulerShip(ship, roleRow?.role);
        if (isHaulerContext) {
          await this.handleIdleShip(ship, prevIdleTicks, "HAULER_WAITING_PICKUP");
          continue;
        }

        const assigned = await this.assignMarketScanTask(ship, roleRow?.role);
        if (assigned) {
          clearShipIdleTracking(ship.symbol);
        } else {
          await this.handleIdleShip(ship, prevIdleTicks, "NO_ASSIGNMENT");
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
      reason === "BEACON_UNASSIGNED" ||
      reason === "HAULER_WAITING_PICKUP" ||
      reason === "TASK_BACKOFF";
    const threshold = isSpecialized
      ? IDLE_ESCALATE_TICKS_SPECIALIZED
      : IDLE_ESCALATE_TICKS;
    const nextIdleTicks = prevIdleTicks + 1;
    const isHaulerContext = this.isDedicatedHaulerShip(ship, currentRole);

    if (!isHaulerContext && currentRole !== "COMMAND" && nextIdleTicks >= threshold) {
      const assigned = await this.assignMarketScanTask(ship, currentRole);
      if (assigned) {
        clearShipIdleTracking(ship.symbol);
        return;
      }
    }

    // Stuck-hauler escalation: a large-cargo ship that has found no profitable
    // trade routes from its current position for an extended period is treated as
    // stranded. Reposition it via a pricing-data circuit — the nearest-neighbor
    // route will navigate it toward populated markets where routes exist.
    // currentRole is "IDLE" by this point so the market-scan role guard
    // won't block it.
    if (
      isHaulerContext &&
      reason === "HAULER_WAITING_PICKUP" &&
      nextIdleTicks >= IDLE_ESCALATE_TICKS_HAULER_STUCK
    ) {
      const assigned = await this.assignMarketScanTask(ship, currentRole);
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

  private async assignMarketScanTask(
    ship: Ship,
    roleHint?: string
  ): Promise<boolean> {
    return assignMarketScanTaskFlow({
      ctx: this.ctx,
      ship,
      roleHint,
    });
  }

  /**
   * Assign or re-assign a BEACON ship to its permanent single-waypoint sentinel task.
   *
   * Called from assignIdleShips when a BEACON-role ship has no current task —
   * which happens after a sentinel task fails (e.g. API error) or on first tick
   * after a fresh probe deployment.
   *
   * If the probe has a probe_assignments row, a new 1-waypoint ACQUIRE_PRICING_DATA
   * task is created for its assigned waypoint. If no assignment exists yet (probe
   * still waiting for deployment to station it), the ship is held idle.
   */
  private async assignBeaconSentinelTask(
    ship: Ship,
    prevIdleTicks: number
  ): Promise<void> {
    const assignment = getProbeAssignment(ship.symbol);

    if (!assignment) {
      // No station assignment yet — probe is waiting for deployProbesWithWaypoints
      // to assign it to a waypoint.
      //
      // Do NOT call handleIdleShip here. That function overwrites the role to
      // "IDLE", which removes the BEACON identity and eventually escalates the
      // ship into assignMarketScanTask after a few idle ticks. Instead, update
      // idle tracking directly so the role stays "BEACON" for the next tick.
      upsertShipRole(ship.symbol, { role: "BEACON" });
      bumpShipIdleTracking(ship.symbol, "BEACON_UNASSIGNED");
      return;
    }

    // Build a sentinel task: a single-waypoint loop for the assigned market.
    const waypoints =
      getCachedSystemWaypoints(ship.nav.systemSymbol, this.ctx.resetDate) ?? [];
    const targetWp = waypoints.find((wp) => wp.symbol === assignment.waypointSymbol);

    const sentinelMeta: AcquirePricingDataTaskMeta = {
      route: [
        {
          waypointSymbol: assignment.waypointSymbol,
          hasMarket:
            targetWp?.traits.some((t) => t.symbol === "MARKETPLACE") ?? false,
          hasShipyard:
            targetWp?.traits.some((t) => t.symbol === "SHIPYARD") ?? false,
        },
      ],
      routeIndex: 0,
    };

    const task = createFleetTask({
      type: "ACQUIRE_PRICING_DATA",
      metadata: sentinelMeta,
    });
    assignFleetTask(task.id, ship.symbol);
    assignTaskToShip(ship.symbol, { taskId: task.id, role: "BEACON" });

    orchestratorLogger.info("Assigned beacon sentinel task", {
      shipSymbol: ship.symbol,
      assignedWaypoint: assignment.waypointSymbol,
      taskId: task.id,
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
   * Plan half: fetch offered contracts, decide which to accept/reject, queue
   * fulfill intents for accepted-but-not-yet-fulfilled contracts. No API
   * mutations — those happen in `executeContractOps`.
   *
   * Runs every N ticks in growth, every tick in bootstrap.
   */
  private async planContractOps(ships: Ship[]): Promise<void> {
    await planContractOpsFlow(this.ctx, ships);
  }

  /**
   * Execute half: read pending contract intents queued by `planContractOps`,
   * perform accept/fulfill POSTs, persist outcomes, clear intents.
   */
  private async executeContractOps(): Promise<void> {
    await executeContractOpsFlow(makeExecuteContext(this.ctx));
  }
}
