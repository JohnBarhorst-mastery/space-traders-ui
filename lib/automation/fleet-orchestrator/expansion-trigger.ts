import "server-only";

import type { components } from "@/lib/api/types";
import type {
  EstablishSystemTaskMeta,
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
  getEstablishedSystem,
  getEstablishedSystemsByStatus,
} from "@/lib/db/established-systems";
import {
  findUsableJumpGate,
  getJumpGateConnections,
} from "@/lib/automation/expansion/jump-helpers";
import { scoreConnectedSystems } from "@/lib/automation/expansion/target-scorer";
import {
  getCachedSystemWaypoints,
  invalidateCachedSystemWaypoints,
  getLastGateConstructionRecheck,
  markGateConstructionRecheck,
} from "@/lib/db/waypoints";

type Ship = components["schemas"]["Ship"];

const logger = createAutomationLogger("expansionTrigger");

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
    // Check if a gate exists but is under construction. If so, the cached
    // waypoint data may be stale — the gate could have completed construction
    // since the cache was populated. Invalidate the cache every 30 minutes so
    // prewarmWaypointCaches re-fetches fresh status on the next tick.
    const underConstructionGate = homeWaypoints.find(
      (wp) => wp.type === "JUMP_GATE" && wp.isUnderConstruction
    );

    if (underConstructionGate) {
      const RECHECK_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
      const lastRecheck = getLastGateConstructionRecheck(commandShip.nav.systemSymbol);
      const now = Date.now();

      if (now - lastRecheck >= RECHECK_INTERVAL_MS) {
        invalidateCachedSystemWaypoints(commandShip.nav.systemSymbol);
        markGateConstructionRecheck(commandShip.nav.systemSymbol);
        logger.info("Jump gate under construction — invalidated waypoint cache for re-fetch", {
          homeSystem: commandShip.nav.systemSymbol,
          gateSymbol: underConstructionGate.symbol,
          nextRecheckInMs: RECHECK_INTERVAL_MS,
        });
      } else {
        logger.info("Jump gate under construction — waiting for next recheck window", {
          homeSystem: commandShip.nav.systemSymbol,
          gateSymbol: underConstructionGate.symbol,
          recheckInMs: RECHECK_INTERVAL_MS - (now - lastRecheck),
        });
      }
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
