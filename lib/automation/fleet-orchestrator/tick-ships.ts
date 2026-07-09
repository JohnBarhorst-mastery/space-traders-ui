import type { FleetTaskMeta } from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { createAutomationLogger } from "@/lib/automation/logger";
import { tickShip } from "@/lib/automation/ship-state-machine";
import {
  completeFleetTask,
  clearShipFailureTracking,
  clearShipIdleTracking,
  failFleetTask,
  getAutomatedShips,
  getFleetTask,
  getShipRoleRow,
  recordShipTaskFailure,
  updateFleetTaskStatus,
  upsertShipRole,
} from "@/lib/db/fleet";
import { deleteProbeAssignment } from "@/lib/db/probe-assignments";

import {
  buildPurchaseFailureKey,
  parseTaskFailureCodeHint,
} from "@/lib/automation/fleet-orchestrator/helpers";
import type { Ship } from "@/lib/automation/fleet-orchestrator/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

/**
 * Execute phase: advance each automated ship's task by one step.
 *
 * Receives an `ExecuteContext` — the type-level marker that gates API
 * mutations. Downstream helpers (task handlers, navigation shared, etc.)
 * that need to POST/PATCH/DELETE receive the same context and are only
 * reachable from this call path.
 */
export async function tickShips(
  ctx: ExecuteContext,
  ships: Ship[]
): Promise<void> {
  const automatedSymbols = new Set(getAutomatedShips());

  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;

    const roleRow = getShipRoleRow(ship.symbol);
    if (!roleRow?.currentTaskId) continue;

    if (roleRow.nextTickAt > Date.now()) continue;

    const task = getFleetTask(roleRow.currentTaskId);
    if (!task) {
      upsertShipRole(ship.symbol, { currentTaskId: null });
      continue;
    }

    if (task.status === "COMPLETE" || task.status === "FAILED") {
      upsertShipRole(ship.symbol, { currentTaskId: null });
      continue;
    }

    if (task.status === "ASSIGNED") {
      updateFleetTaskStatus(task.id, "IN_PROGRESS");
      // Belt-and-suspenders: any historical idle_reason from the prior idle
      // window should be gone the moment the ship starts real work. Assigners
      // already do this via assignTaskToShip, but clearing here catches any
      // legacy assignment paths and admin-created tasks.
      clearShipIdleTracking(ship.symbol);
    }

    try {
      const result = await tickShip(ship, task, ctx);

      if (result === "complete") {
        completeFleetTask(task.id);
        clearShipFailureTracking(ship.symbol);
        upsertShipRole(ship.symbol, { currentTaskId: null });
        // If a probe just finished scrapping, clean up its probe_assignments row
        // (if it had one). This prevents the scrapped probe from being counted
        // toward saturation checks on subsequent ticks.
        if (task.type === "SCRAP") {
          deleteProbeAssignment(ship.symbol);
        }
        orchestratorLogger.info("Completed task", {
          shipSymbol: ship.symbol,
          taskId: task.id,
          taskType: task.type,
        });
      } else if (
        result === "failed" ||
        (typeof result === "object" && result.status === "failed")
      ) {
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
