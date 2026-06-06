import "server-only";

import { eq, and } from "drizzle-orm";
import { db } from "./client";
import { fleetTasks, shipRoles } from "./schema";
import type {
  FleetTask,
  FleetTaskType,
  FleetTaskStatus,
  FleetTaskMeta,
  ShipRole,
  ShipRoleRow,
} from "@/lib/automation/types";

// ─── fleet_tasks helpers ──────────────────────────────────────────────────────

/**
 * Create a new fleet task and return the inserted row.
 * metadata is JSON-serialized; createdAt and updatedAt are set to Date.now().
 */
export function createFleetTask(params: {
  type: FleetTaskType;
  metadata: FleetTaskMeta;
  priority?: number;
  shipSymbol?: string;
}): FleetTask {
  const now = Date.now();
  const [task] = db
    .insert(fleetTasks)
    .values({
      type: params.type,
      status: "PENDING",
      shipSymbol: params.shipSymbol ?? null,
      priority: params.priority ?? 0,
      metadata: JSON.stringify(params.metadata),
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all();
  return task as unknown as FleetTask;
}

/**
 * Fetch a single fleet task by id.
 * Returns undefined (not null) when not found.
 */
export function getFleetTask(id: number): FleetTask | undefined {
  const row = db
    .select()
    .from(fleetTasks)
    .where(eq(fleetTasks.id, id))
    .get();
  return row ? (row as unknown as FleetTask) : undefined;
}

/**
 * Return all fleet tasks assigned to a ship, optionally filtered by status.
 */
export function getFleetTasksForShip(
  shipSymbol: string,
  status?: FleetTaskStatus
): FleetTask[] {
  const condition =
    status !== undefined
      ? and(
          eq(fleetTasks.shipSymbol, shipSymbol),
          eq(fleetTasks.status, status)
        )
      : eq(fleetTasks.shipSymbol, shipSymbol);
  const rows = db.select().from(fleetTasks).where(condition).all();
  return rows as unknown as FleetTask[];
}

/**
 * Return all tasks with status = 'PENDING'.
 */
export function getPendingFleetTasks(): FleetTask[] {
  const rows = db
    .select()
    .from(fleetTasks)
    .where(eq(fleetTasks.status, "PENDING"))
    .all();
  return rows as unknown as FleetTask[];
}

/**
 * Assign a task to a ship and transition its status to 'ASSIGNED'.
 * Also sets updatedAt to now.
 */
export function assignFleetTask(id: number, shipSymbol: string): void {
  db.update(fleetTasks)
    .set({ status: "ASSIGNED", shipSymbol, updatedAt: Date.now() })
    .where(eq(fleetTasks.id, id))
    .run();
}

/**
 * Update the status of a fleet task and stamp updatedAt.
 */
export function updateFleetTaskStatus(
  id: number,
  status: FleetTaskStatus
): void {
  db.update(fleetTasks)
    .set({ status, updatedAt: Date.now() })
    .where(eq(fleetTasks.id, id))
    .run();
}

/** Convenience wrapper — transitions task to 'COMPLETE'. */
export function completeFleetTask(id: number): void {
  updateFleetTaskStatus(id, "COMPLETE");
}

/** Convenience wrapper — transitions task to 'FAILED'. */
export function failFleetTask(id: number): void {
  updateFleetTaskStatus(id, "FAILED");
}

// ─── ship_roles helpers ───────────────────────────────────────────────────────

/**
 * Fetch the ship_roles row for a ship.
 * Maps the automationEnabled integer (0|1) to boolean.
 * Returns undefined (not null) when not found.
 */
export function getShipRoleRow(shipSymbol: string): ShipRoleRow | undefined {
  const row = db
    .select()
    .from(shipRoles)
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .get();
  if (!row) return undefined;
  return {
    shipSymbol: row.shipSymbol,
    role: row.role as ShipRole,
    currentTaskId: row.currentTaskId ?? null,
    automationEnabled: row.automationEnabled === 1,
    updatedAt: row.updatedAt,
  };
}

/**
 * Insert or update a ship_roles row.
 *
 * Only the fields present in `updates` are changed on conflict;
 * unmentioned fields are left at their current (or column-default) values.
 * Always stamps updatedAt = Date.now().
 */
export function upsertShipRole(
  shipSymbol: string,
  updates: Partial<{
    role: ShipRole;
    currentTaskId: number | null;
    automationEnabled: boolean;
  }>
): void {
  const now = Date.now();

  // Build the ON CONFLICT DO UPDATE set — only touch explicitly provided fields.
  const conflictSet: Partial<typeof shipRoles.$inferInsert> = {
    updatedAt: now,
  };
  if (updates.role !== undefined) conflictSet.role = updates.role;
  if (updates.currentTaskId !== undefined)
    conflictSet.currentTaskId = updates.currentTaskId;
  if (updates.automationEnabled !== undefined)
    conflictSet.automationEnabled = updates.automationEnabled ? 1 : 0;

  db.insert(shipRoles)
    .values({
      shipSymbol,
      role: updates.role ?? "IDLE",
      currentTaskId: updates.currentTaskId ?? null,
      automationEnabled: updates.automationEnabled ? 1 : 0,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: shipRoles.shipSymbol,
      set: conflictSet,
    })
    .run();
}

/**
 * Return all shipSymbol values where automationEnabled = 1.
 */
export function getAutomatedShips(): string[] {
  const rows = db
    .select({ shipSymbol: shipRoles.shipSymbol })
    .from(shipRoles)
    .where(eq(shipRoles.automationEnabled, 1))
    .all();
  return rows.map((r) => r.shipSymbol);
}

/** Enable automation for a ship (upserts the row). */
export function enableAutomation(shipSymbol: string): void {
  upsertShipRole(shipSymbol, { automationEnabled: true });
}

/** Disable automation for a ship. */
export function disableAutomation(shipSymbol: string): void {
  upsertShipRole(shipSymbol, { automationEnabled: false });
}

/** Set (or clear) the current task for a ship. */
export function setShipCurrentTask(
  shipSymbol: string,
  taskId: number | null
): void {
  upsertShipRole(shipSymbol, { currentTaskId: taskId });
}
