import "server-only";

import type { components } from "@/lib/api/types";
import type {
  EstablishSystemTaskMeta,
  ConstructJumpGateTaskMeta,
  TickContext,
} from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  createFleetTask,
  assignFleetTask,
  getShipRoleRow,
  upsertShipRole,
  getFleetTask,
} from "@/lib/db/fleet";
import {
  getEstablishedSystemsByStatus,
} from "@/lib/db/established-systems";
import {
  findUsableJumpGate,
  getJumpGateConnections,
} from "@/lib/automation/expansion/jump-helpers";
import { scoreConnectedSystems } from "@/lib/automation/expansion/target-scorer";
import {
  getCachedSystemWaypoints,
} from "@/lib/db/waypoints";
import { createApiClient } from "@/lib/api/client";
import { getConstructionSite } from "@/lib/api/queries/construction";
import { planConstructionPurchases } from "@/lib/automation/ship-state-machine/tasks/construct-jump-gate";

type Ship = components["schemas"]["Ship"];

const logger = createAutomationLogger("expansionTrigger");

// ─── Construction trigger ─────────────────────────────────────────────────────

/**
 * True when COMMAND has already been assigned a CONSTRUCT_JUMP_GATE task that
 * is currently active (ASSIGNED or IN_PROGRESS).
 */
export function commandIsAlreadyConstructing(
  ships: Ship[],
  automatedSymbols: Set<string>
): boolean {
  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;
    const roleRow = getShipRoleRow(ship.symbol);
    if (roleRow?.role !== "COMMAND") continue;
    if (roleRow.currentTaskId == null) continue;
    const task = getFleetTask(roleRow.currentTaskId);
    if (task?.type === "CONSTRUCT_JUMP_GATE") return true;
  }
  return false;
}

/**
 * If the home system has a jump gate under construction AND expansion is enabled,
 * check snapshot affordability and assign a CONSTRUCT_JUMP_GATE task to COMMAND.
 *
 * Returns true if a task was created, false otherwise.
 *
 * COMMAND is eligible when idle or currently on a TRADE task. If credits are
 * insufficient to purchase any material above the jumpGateCreditFloor, this
 * function returns false and the orchestrator lets COMMAND fall through to
 * TRADE until credits recover.
 */
export async function tryLaunchConstruction(params: {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
  commandShip: Ship;
}): Promise<boolean> {
  const { ctx, ships, automatedSymbols, commandShip } = params;

  if (!ctx.settings.expansion.enabled) return false;
  if (commandIsAlreadyConstructing(ships, automatedSymbols)) return false;

  // COMMAND must be idle or on a TRADE task (preemptable).
  const commandRole = getShipRoleRow(commandShip.symbol);
  if (commandRole?.currentTaskId != null) {
    const currentTask = getFleetTask(commandRole.currentTaskId);
    if (currentTask && currentTask.type !== "TRADE") {
      return false;
    }
  }

  // Find a jump gate that is under construction in COMMAND's home system.
  const homeWaypoints =
    getCachedSystemWaypoints(commandShip.nav.systemSymbol, ctx.resetDate) ?? [];

  const underConstructionGate = homeWaypoints.find(
    (wp) => wp.type === "JUMP_GATE" && wp.isUnderConstruction
  );

  if (!underConstructionGate) return false;

  // Fetch current construction status to know which materials are still needed.
  let site;
  try {
    site = await getConstructionSite(
      ctx.token,
      commandShip.nav.systemSymbol,
      underConstructionGate.symbol
    );
  } catch {
    logger.warn("Could not fetch construction site for pre-launch affordability check", {
      shipSymbol: commandShip.symbol,
      gateSymbol: underConstructionGate.symbol,
    });
    return false;
  }

  if (site.isComplete) {
    // Gate finished — no construction task needed; expansion will fire next tick.
    return false;
  }

  const unmetMaterials = site.materials
    .filter((m) => m.fulfilled < m.required)
    .map((m) => ({
      tradeSymbol: m.tradeSymbol as string,
      remaining: m.required - m.fulfilled,
    }));

  if (unmetMaterials.length === 0) return false;

  // Snapshot affordability gate: only proceed if at least one material can be
  // purchased above the jumpGateCreditFloor per cached market data.
  const client = createApiClient(ctx.token);
  const { data: agentData } = await client.GET("/my/agent");
  const credits = agentData?.data.credits ?? 0;
  const jumpGateCreditFloor = ctx.settings.credits.jumpGateCreditFloor;

  const purchasePlan = planConstructionPurchases({
    ship: commandShip,
    unmetMaterials,
    credits,
    jumpGateCreditFloor,
    resetDate: ctx.resetDate,
  });

  if (!purchasePlan) {
    logger.info("Jump gate under construction but no materials affordable — COMMAND will trade first", {
      shipSymbol: commandShip.symbol,
      gateSymbol: underConstructionGate.symbol,
      credits,
      jumpGateCreditFloor,
      unmetMaterials,
    });
    return false;
  }

  const meta: ConstructJumpGateTaskMeta = {
    systemSymbol: commandShip.nav.systemSymbol,
    gateWaypointSymbol: underConstructionGate.symbol,
    step: "CHECK_CONSTRUCTION",
  };

  const task = createFleetTask({
    type: "CONSTRUCT_JUMP_GATE",
    metadata: meta,
    priority: 10,
  });
  assignFleetTask(task.id, commandShip.symbol);
  upsertShipRole(commandShip.symbol, {
    role: "COMMAND",
    currentTaskId: task.id,
  });

  logger.info("CONSTRUCT_JUMP_GATE task created", {
    shipSymbol: commandShip.symbol,
    taskId: task.id,
    gateSymbol: underConstructionGate.symbol,
    unmetMaterials,
    purchasePlanStops: purchasePlan.length,
  });

  return true;
}

// ─── Expansion readiness check ────────────────────────────────────────────────

/**
 * True when COMMAND has already been assigned an ESTABLISH_SYSTEM task that
 * is currently in-progress.
 */
export function commandIsAlreadyExpanding(
  ships: Ship[],
  automatedSymbols: Set<string>
): boolean {
  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;
    const roleRow = getShipRoleRow(ship.symbol);
    if (roleRow?.role !== "COMMAND") continue;
    if (roleRow.currentTaskId == null) continue;
    const task = getFleetTask(roleRow.currentTaskId);
    if (task?.type === "ESTABLISH_SYSTEM") return true;
  }
  return false;
}

/**
 * True when the expansion trigger conditions are met:
 *   1. Expansion is enabled in settings.
 *   2. COMMAND is not already expanding.
 *   3. At least `haulerTransitionAt` SHUTTLE-frame ships are actively trading
 *      in the home system (FRAME_SHUTTLE + role TRADER + running TRADE task).
 *
 * Uses `purchase.haulerTransitionAt` as the threshold — same value that governs
 * the BOOTSTRAP → GROWTH phase transition, ensuring expansion fires exactly when
 * the fleet graduates from bootstrap mode.
 */
export function isExpansionReady(
  ctx: TickContext,
  ships: Ship[],
  automatedSymbols: Set<string>
): boolean {
  if (!ctx.settings.expansion.enabled) return false;
  if (commandIsAlreadyExpanding(ships, automatedSymbols)) return false;

  const threshold = ctx.settings.purchase.haulerTransitionAt;

  // Count SHUTTLE traders actively running a TRADE task
  let activeShuttleTraders = 0;
  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;
    if (ship.frame.symbol !== "FRAME_SHUTTLE") continue;

    const roleRow = getShipRoleRow(ship.symbol);
    if (roleRow?.role !== "TRADER") continue;
    if (roleRow.currentTaskId == null) continue;

    const task = getFleetTask(roleRow.currentTaskId);
    if (task?.type === "TRADE") activeShuttleTraders++;
  }

  return activeShuttleTraders >= threshold;
}

// ─── Launch ───────────────────────────────────────────────────────────────────

/**
 * Find the best expansion target and assign an ESTABLISH_SYSTEM task to COMMAND.
 *
 * Returns true if a task was successfully created, false if no viable target
 * could be found (no jump gate, no connections, all connected systems already
 * established).
 */
export async function tryLaunchExpansion(params: {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
  commandShip: Ship;
}): Promise<boolean> {
  const { ctx, ships, automatedSymbols, commandShip } = params;

  // Confirm COMMAND is eligible (idle or on a TRADE task)
  const commandRole = getShipRoleRow(commandShip.symbol);
  if (commandRole?.currentTaskId != null) {
    const currentTask = getFleetTask(commandRole.currentTaskId);
    if (currentTask && currentTask.type !== "TRADE") {
      logger.info("COMMAND not preemptable for expansion", {
        shipSymbol: commandShip.symbol,
        currentTaskType: currentTask.type,
      });
      return false;
    }
  }

  // Find the jump gate in COMMAND's current system
  const homeWaypoints =
    getCachedSystemWaypoints(commandShip.nav.systemSymbol, ctx.resetDate) ?? [];
  const gate = findUsableJumpGate(homeWaypoints);

  if (!gate) {
    // If a gate exists but is still under construction, tryLaunchConstruction
    // handles that path. Here we just log and return.
    const underConstructionGate = homeWaypoints.find(
      (wp) => wp.type === "JUMP_GATE" && wp.isUnderConstruction
    );
    if (underConstructionGate) {
      logger.info("Jump gate under construction — expansion deferred to tryLaunchConstruction", {
        homeSystem: commandShip.nav.systemSymbol,
        gateSymbol: underConstructionGate.symbol,
      });
    } else {
      logger.info("No jump gate found in home system — expansion not possible via jump", {
        homeSystem: commandShip.nav.systemSymbol,
      });
    }
    return false;
  }

  // Get connected systems
  const connections = await getJumpGateConnections(
    ctx.token,
    commandShip.nav.systemSymbol,
    gate.symbol
  );

  if (connections.length === 0) {
    logger.info("Jump gate has no connections", { gateSymbol: gate.symbol });
    return false;
  }

  // Score connected systems
  const scored = await scoreConnectedSystems(ctx.token, connections);

  if (scored.length === 0) {
    logger.info("All connected systems are already established or not viable", {
      connections,
    });
    return false;
  }

  const best = scored[0];

  logger.info("Launching expansion to best scored system", {
    shipSymbol: commandShip.symbol,
    targetSystem: best.systemSymbol,
    destGate: best.destGateSymbol,
    score: best.score,
    scoreReasons: best.scoreReasons,
  });

  const meta: EstablishSystemTaskMeta = {
    targetSystem: best.systemSymbol,
    step: "NAVIGATE_TO_GATE",
    originGateSymbol: gate.symbol,
    destGateSymbol: best.destGateSymbol,
  };

  const task = createFleetTask({
    type: "ESTABLISH_SYSTEM",
    metadata: meta,
    priority: 10, // high priority — expansion is intentional
  });
  assignFleetTask(task.id, commandShip.symbol);
  upsertShipRole(commandShip.symbol, {
    role: "COMMAND",
    currentTaskId: task.id,
  });

  logger.info("ESTABLISH_SYSTEM task created", {
    shipSymbol: commandShip.symbol,
    taskId: task.id,
    targetSystem: best.systemSymbol,
  });

  return true;
}

// ─── Per-system trade + probe orchestration ───────────────────────────────────

/**
 * Returns all system symbols that should have active trade/probe orchestration:
 * the home system (COMMAND's current system) plus all ESTABLISHED secondary systems.
 */
export function getActiveSystems(commandSystemSymbol: string): string[] {
  const secondary = getEstablishedSystemsByStatus("ESTABLISHED").map(
    (row) => row.systemSymbol
  );
  const all = new Set([commandSystemSymbol, ...secondary]);
  return [...all];
}
