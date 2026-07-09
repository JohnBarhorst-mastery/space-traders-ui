"use server";

import {
  enableAutomation,
  disableAutomation,
  getAutomatedShips,
  getFleetTasksForShip,
  failFleetTask,
  updateFleetTaskStatus,
  createFleetTask,
  assignFleetTask,
  assignTaskToShip,
} from "@/lib/db/fleet";
import { pauseDaemon, resumeDaemon } from "@/lib/automation/daemon-state";
import type { FleetTaskType, FleetTaskMeta } from "@/lib/automation/types";

/**
 * Enable fleet automation for a single ship.
 * Upserts a ship_roles row with automationEnabled=true.
 * Does NOT assign a task — the orchestrator will do that on the next tick.
 */
export async function enableShipAutomation(
  shipSymbol: string
): Promise<{ error?: string }> {
  try {
    enableAutomation(shipSymbol);
    return {};
  } catch (err) {
    return { error: String(err) };
  }
}

/**
 * Disable fleet automation for a ship.
 * Sets automationEnabled=false.
 * If the ship has an IN_PROGRESS task, marks it FAILED so the orchestrator
 * reassigns on the next tick (fair, since the ship is now unmanaged).
 * If the ship has an ASSIGNED task, marks it PENDING (back to queue).
 */
export async function disableShipAutomation(
  shipSymbol: string
): Promise<{ error?: string }> {
  try {
    const tasks = getFleetTasksForShip(shipSymbol);
    for (const task of tasks) {
      if (task.status === "IN_PROGRESS") {
        failFleetTask(task.id);
      } else if (task.status === "ASSIGNED") {
        updateFleetTaskStatus(task.id, "PENDING");
      }
    }
    disableAutomation(shipSymbol);
    return {};
  } catch (err) {
    return { error: String(err) };
  }
}

/**
 * Enable automation for all provided ship symbols.
 * Iterates and calls enableShipAutomation for each.
 */
export async function enableFleetAutomation(
  shipSymbols: string[]
): Promise<{ error?: string }> {
  for (const shipSymbol of shipSymbols) {
    const result = await enableShipAutomation(shipSymbol);
    if (result.error) return result;
  }
  return {};
}

/**
 * Disable automation for all ships that currently have automationEnabled=true.
 */
export async function disableFleetAutomation(): Promise<{ error?: string }> {
  try {
    const shipSymbols = getAutomatedShips();
    for (const shipSymbol of shipSymbols) {
      const result = await disableShipAutomation(shipSymbol);
      if (result.error) return result;
    }
    return {};
  } catch (err) {
    return { error: String(err) };
  }
}

/**
 * Pause the automation daemon (orchestrator ticks are skipped, ships finish
 * current actions but no new ones are started).
 * Ships remain in their automationEnabled state.
 */
export async function pauseAutomation(): Promise<{ error?: string }> {
  try {
    pauseDaemon();
    return {};
  } catch (err) {
    return { error: String(err) };
  }
}

/**
 * Resume the automation daemon.
 */
export async function resumeAutomation(): Promise<{ error?: string }> {
  try {
    resumeDaemon();
    return {};
  } catch (err) {
    return { error: String(err) };
  }
}

/**
 * Override a ship's current task. Marks any existing IN_PROGRESS or ASSIGNED
 * task for this ship as FAILED, then creates and immediately assigns a new task
 * with the provided type and metadata.
 *
 * Useful for manual redirection while automation handles the rest of the fleet.
 */
export async function overrideShipTask(
  shipSymbol: string,
  taskType: FleetTaskType,
  metadata: FleetTaskMeta
): Promise<{ taskId?: number; error?: string }> {
  try {
    const existingTasks = getFleetTasksForShip(shipSymbol);
    for (const task of existingTasks) {
      if (task.status === "IN_PROGRESS" || task.status === "ASSIGNED") {
        failFleetTask(task.id);
      }
    }

    const task = createFleetTask({ type: taskType, metadata, shipSymbol });
    assignFleetTask(task.id, shipSymbol);
    updateFleetTaskStatus(task.id, "ASSIGNED");
    assignTaskToShip(shipSymbol, { taskId: task.id });

    return { taskId: task.id };
  } catch (err) {
    return { error: String(err) };
  }
}
