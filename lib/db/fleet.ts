import "server-only";

import { eq, and, desc } from "drizzle-orm";
import { db } from "./client";
import { fleetTasks, shipRoles, creditEvents } from "./schema";
import type {
  FleetTask,
  FleetTaskType,
  FleetTaskStatus,
  FleetTaskMeta,
  ShipRole,
  ShipRoleRow,
  MineTaskMeta,
  SiphonTaskMeta,
} from "@/lib/automation/types";
import {
  TASK_FAILURE_BACKOFF_BASE_MS,
  TASK_FAILURE_BACKOFF_MAX_MS,
  TASK_FAILURE_TTL_MS,
} from "@/lib/automation/fleet-config";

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

/**
 * Update the metadata JSON blob for a fleet task.
 * Used by tasks that mutate their own state across ticks (e.g.
 * ACQUIRE_PRICING_DATA advances routeIndex after each successful intel sweep).
 */
export function updateFleetTaskMetadata(taskId: number, metadata: object): void {
  db.update(fleetTasks)
    .set({ metadata: JSON.stringify(metadata), updatedAt: Date.now() })
    .where(eq(fleetTasks.id, taskId))
    .run();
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

  let lastFailureKey = row.lastFailureKey ?? null;
  let lastFailureMessage = row.lastFailureMessage ?? null;
  let failureCount = row.failureCount ?? 0;
  let lastFailureAt = row.lastFailureAt ?? null;
  let failureBackoffUntil = row.failureBackoffUntil ?? null;

  if (lastFailureAt !== null && Date.now() - lastFailureAt > TASK_FAILURE_TTL_MS) {
    clearShipFailureTracking(shipSymbol);
    lastFailureKey = null;
    lastFailureMessage = null;
    failureCount = 0;
    lastFailureAt = null;
    failureBackoffUntil = null;
  }

  return {
    shipSymbol: row.shipSymbol,
    role: row.role as ShipRole,
    currentTaskId: row.currentTaskId ?? null,
    automationEnabled: row.automationEnabled === 1,
    updatedAt: row.updatedAt,
    nextTickAt: row.nextTickAt,
    idleTicks: row.idleTicks ?? 0,
    idleReason: row.idleReason ?? null,
    idleSince: row.idleSince ?? null,
    lastFailureKey,
    lastFailureMessage,
    failureCount,
    lastFailureAt,
    failureBackoffUntil,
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
    idleTicks: number;
    idleReason: string | null;
    idleSince: number | null;
    lastFailureKey: string | null;
    lastFailureMessage: string | null;
    failureCount: number;
    lastFailureAt: number | null;
    failureBackoffUntil: number | null;
  }>
): void {
  const now = Date.now();

  const existing = db
    .select()
    .from(shipRoles)
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .get();

  // Build the ON CONFLICT DO UPDATE set — only touch explicitly provided fields.
  const conflictSet: Partial<typeof shipRoles.$inferInsert> = {
    updatedAt: now,
  };
  if (updates.role !== undefined) conflictSet.role = updates.role;
  if (updates.currentTaskId !== undefined)
    conflictSet.currentTaskId = updates.currentTaskId;
  if (updates.automationEnabled !== undefined)
    conflictSet.automationEnabled = updates.automationEnabled ? 1 : 0;
  if (updates.idleTicks !== undefined) conflictSet.idleTicks = updates.idleTicks;
  if (updates.idleReason !== undefined) conflictSet.idleReason = updates.idleReason;
  if (updates.idleSince !== undefined) conflictSet.idleSince = updates.idleSince;
  if (updates.lastFailureKey !== undefined)
    conflictSet.lastFailureKey = updates.lastFailureKey;
  if (updates.lastFailureMessage !== undefined)
    conflictSet.lastFailureMessage = updates.lastFailureMessage;
  if (updates.failureCount !== undefined)
    conflictSet.failureCount = updates.failureCount;
  if (updates.lastFailureAt !== undefined)
    conflictSet.lastFailureAt = updates.lastFailureAt;
  if (updates.failureBackoffUntil !== undefined)
    conflictSet.failureBackoffUntil = updates.failureBackoffUntil;

  db.insert(shipRoles)
    .values({
      shipSymbol,
      role: updates.role ?? "IDLE",
      currentTaskId: updates.currentTaskId ?? null,
      automationEnabled:
        updates.automationEnabled !== undefined
          ? updates.automationEnabled
            ? 1
            : 0
          : (existing?.automationEnabled ?? 1),
      updatedAt: now,
      idleTicks: updates.idleTicks ?? 0,
      idleReason: updates.idleReason ?? null,
      idleSince: updates.idleSince ?? null,
      lastFailureKey: updates.lastFailureKey ?? null,
      lastFailureMessage: updates.lastFailureMessage ?? null,
      failureCount: updates.failureCount ?? 0,
      lastFailureAt: updates.lastFailureAt ?? null,
      failureBackoffUntil: updates.failureBackoffUntil ?? null,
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

/**
 * Ensure every provided ship has a ship_roles row.
 * Missing rows are inserted with automation enabled by default.
 */
export function ensureShipRoleDefaults(shipSymbols: string[]): void {
  const uniqueSymbols = [...new Set(shipSymbols.filter(Boolean))];

  for (const shipSymbol of uniqueSymbols) {
    const row = getShipRoleRow(shipSymbol);
    if (row) continue;

    upsertShipRole(shipSymbol, { automationEnabled: true });
  }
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

// ─── nextTickAt helpers ───────────────────────────────────────────────────────

/**
 * Update the next_tick_at timestamp for a ship.
 * Stamps updatedAt as well so callers don't have to do it separately.
 */
export function updateNextTickAt(shipSymbol: string, nextTickAt: number): void {
  db.update(shipRoles)
    .set({ nextTickAt, updatedAt: Date.now() })
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .run();
}

/** Clear idle streak metadata when a ship is actively assigned work. */
export function clearShipIdleTracking(shipSymbol: string): void {
  db.update(shipRoles)
    .set({
      idleTicks: 0,
      idleReason: null,
      idleSince: null,
      updatedAt: Date.now(),
    })
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .run();
}

/** Clear task-failure streak metadata for a ship. */
export function clearShipFailureTracking(shipSymbol: string): void {
  db.update(shipRoles)
    .set({
      lastFailureKey: null,
      lastFailureMessage: null,
      failureCount: 0,
      lastFailureAt: null,
      failureBackoffUntil: null,
      updatedAt: Date.now(),
    })
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .run();
}

/**
 * Record a ship task failure and compute exponential backoff for matching
 * future assignments.
 */
export function recordShipTaskFailure(params: {
  shipSymbol: string;
  failureKey: string;
  message: string;
}): {
  failureCount: number;
  backoffUntil: number;
} {
  const row = getShipRoleRow(params.shipSymbol);
  const now = Date.now();

  const nextFailureCount =
    row?.lastFailureKey === params.failureKey ? (row.failureCount ?? 0) + 1 : 1;

  const exponent = Math.max(0, nextFailureCount - 1);
  const backoffMs = Math.min(
    TASK_FAILURE_BACKOFF_BASE_MS * Math.pow(2, exponent),
    TASK_FAILURE_BACKOFF_MAX_MS
  );
  const backoffUntil = now + backoffMs;

  upsertShipRole(params.shipSymbol, {
    lastFailureKey: params.failureKey,
    lastFailureMessage: params.message,
    failureCount: nextFailureCount,
    lastFailureAt: now,
    failureBackoffUntil: backoffUntil,
  });

  return { failureCount: nextFailureCount, backoffUntil };
}

/**
 * Whether a ship is currently inside a failure backoff window for a task key.
 */
export function isShipTaskInBackoff(
  shipSymbol: string,
  failureKey: string,
  now = Date.now()
): boolean {
  const row = getShipRoleRow(shipSymbol);
  if (!row) return false;
  if (row.lastFailureKey !== failureKey) return false;
  return (row.failureBackoffUntil ?? 0) > now;
}

/**
 * Record one idle assignment pass for a ship and annotate the reason.
 * Initializes idleSince on first idle pass.
 */
export function bumpShipIdleTracking(shipSymbol: string, reason: string): void {
  const row = db
    .select()
    .from(shipRoles)
    .where(eq(shipRoles.shipSymbol, shipSymbol))
    .get();

  const now = Date.now();
  const nextIdleTicks = (row?.idleTicks ?? 0) + 1;
  const idleSince = row?.idleSince ?? now;

  upsertShipRole(shipSymbol, {
    idleTicks: nextIdleTicks,
    idleReason: reason,
    idleSince,
  });
}

// ─── credit_events helpers ────────────────────────────────────────────────────

export interface CreditEventParams {
  resetDate: string;
  shipSymbol: string;
  /** One of: SELL, MINE, SIPHON, CONTRACT, PURCHASE, REFUEL, REPAIR */
  eventType: string;
  tradeSymbol?: string;
  units?: number;
  /** Positive = income, negative = cost */
  creditDelta: number;
  creditsAfter: number;
  waypointSymbol?: string;
}

/**
 * Insert a credit event row. recordedAt is set to Date.now().
 */
export function recordCreditEvent(event: CreditEventParams): void {
  db.insert(creditEvents)
    .values({
      resetDate:      event.resetDate,
      shipSymbol:     event.shipSymbol,
      eventType:      event.eventType,
      tradeSymbol:    event.tradeSymbol ?? null,
      units:          event.units ?? null,
      creditDelta:    event.creditDelta,
      creditsAfter:   event.creditsAfter,
      waypointSymbol: event.waypointSymbol ?? null,
      recordedAt:     Date.now(),
    })
    .run();
}

/**
 * Return credit events for a reset date, newest first.
 * Defaults to the last 100 rows.
 */
export function getCreditHistory(
  resetDate: string,
  limit = 100
): (typeof creditEvents.$inferSelect)[] {
  return db
    .select()
    .from(creditEvents)
    .where(eq(creditEvents.resetDate, resetDate))
    .orderBy(desc(creditEvents.recordedAt))
    .limit(limit)
    .all();
}

/**
 * Return all credit events for a reset date, newest first.
 */
export function getAllCreditEvents(
  resetDate: string
): (typeof creditEvents.$inferSelect)[] {
  return db
    .select()
    .from(creditEvents)
    .where(eq(creditEvents.resetDate, resetDate))
    .orderBy(desc(creditEvents.recordedAt))
    .all();
}

/**
 * Return miner ship roles whose current MINE task is at the given waypoint.
 * Optionally restrict to miners currently waiting for hauler pickup.
 */
export function getMinersAtWaypoint(
  waypointSymbol: string,
  opts?: { waitingOnly?: boolean }
): Array<ShipRoleRow & { mineTaskId: number }> {
  const rows = db
    .select({
      shipSymbol: shipRoles.shipSymbol,
      role: shipRoles.role,
      currentTaskId: shipRoles.currentTaskId,
      automationEnabled: shipRoles.automationEnabled,
      updatedAt: shipRoles.updatedAt,
      nextTickAt: shipRoles.nextTickAt,
      idleTicks: shipRoles.idleTicks,
      idleReason: shipRoles.idleReason,
      idleSince: shipRoles.idleSince,
      lastFailureKey: shipRoles.lastFailureKey,
      lastFailureMessage: shipRoles.lastFailureMessage,
      failureCount: shipRoles.failureCount,
      lastFailureAt: shipRoles.lastFailureAt,
      failureBackoffUntil: shipRoles.failureBackoffUntil,
      mineTaskId: fleetTasks.id,
      metadata: fleetTasks.metadata,
    })
    .from(shipRoles)
    .innerJoin(fleetTasks, eq(shipRoles.currentTaskId, fleetTasks.id))
    .where(and(eq(shipRoles.role, "MINER"), eq(fleetTasks.type, "MINE")))
    .all();

  const waitingOnly = opts?.waitingOnly ?? false;

  return rows
    .filter((row) => {
      const meta = JSON.parse(row.metadata) as MineTaskMeta;
      if (meta.targetWaypoint !== waypointSymbol) return false;
      if (waitingOnly && !meta.waitingForHauler) return false;
      return true;
    })
    .map((row) => ({
      shipSymbol: row.shipSymbol,
      role: row.role as ShipRole,
      currentTaskId: row.currentTaskId ?? null,
      automationEnabled: row.automationEnabled === 1,
      updatedAt: row.updatedAt,
      nextTickAt: row.nextTickAt,
      idleTicks: row.idleTicks ?? 0,
      idleReason: row.idleReason ?? null,
      idleSince: row.idleSince ?? null,
      lastFailureKey: row.lastFailureKey ?? null,
      lastFailureMessage: row.lastFailureMessage ?? null,
      failureCount: row.failureCount ?? 0,
      lastFailureAt: row.lastFailureAt ?? null,
      failureBackoffUntil: row.failureBackoffUntil ?? null,
      mineTaskId: row.mineTaskId,
    }));
}

/**
 * Return siphoner ship roles whose current SIPHON task is at the given waypoint.
 * Optionally restrict to siphoners currently waiting for hauler pickup.
 */
export function getSiphonersAtWaypoint(
  waypointSymbol: string,
  opts?: { waitingOnly?: boolean }
): Array<ShipRoleRow & { siphonTaskId: number }> {
  const rows = db
    .select({
      shipSymbol: shipRoles.shipSymbol,
      role: shipRoles.role,
      currentTaskId: shipRoles.currentTaskId,
      automationEnabled: shipRoles.automationEnabled,
      updatedAt: shipRoles.updatedAt,
      nextTickAt: shipRoles.nextTickAt,
      idleTicks: shipRoles.idleTicks,
      idleReason: shipRoles.idleReason,
      idleSince: shipRoles.idleSince,
      lastFailureKey: shipRoles.lastFailureKey,
      lastFailureMessage: shipRoles.lastFailureMessage,
      failureCount: shipRoles.failureCount,
      lastFailureAt: shipRoles.lastFailureAt,
      failureBackoffUntil: shipRoles.failureBackoffUntil,
      siphonTaskId: fleetTasks.id,
      metadata: fleetTasks.metadata,
    })
    .from(shipRoles)
    .innerJoin(fleetTasks, eq(shipRoles.currentTaskId, fleetTasks.id))
    .where(and(eq(shipRoles.role, "SIPHONER"), eq(fleetTasks.type, "SIPHON")))
    .all();

  const waitingOnly = opts?.waitingOnly ?? false;

  return rows
    .filter((row) => {
      const meta = JSON.parse(row.metadata) as SiphonTaskMeta;
      if (meta.targetWaypoint !== waypointSymbol) return false;
      if (waitingOnly && !meta.waitingForHauler) return false;
      return true;
    })
    .map((row) => ({
      shipSymbol: row.shipSymbol,
      role: row.role as ShipRole,
      currentTaskId: row.currentTaskId ?? null,
      automationEnabled: row.automationEnabled === 1,
      updatedAt: row.updatedAt,
      nextTickAt: row.nextTickAt,
      idleTicks: row.idleTicks ?? 0,
      idleReason: row.idleReason ?? null,
      idleSince: row.idleSince ?? null,
      lastFailureKey: row.lastFailureKey ?? null,
      lastFailureMessage: row.lastFailureMessage ?? null,
      failureCount: row.failureCount ?? 0,
      lastFailureAt: row.lastFailureAt ?? null,
      failureBackoffUntil: row.failureBackoffUntil ?? null,
      siphonTaskId: row.siphonTaskId,
    }));
}
