import "server-only";

import { eq, and, sql } from "drizzle-orm";
import { db } from "./client";
import { miningJobs } from "./schema";

export type MiningJob = typeof miningJobs.$inferSelect;

/**
 * Returns the single active (status = 'running') mining job for a ship,
 * or null if none exists.
 *
 * better-sqlite3 is synchronous — no await needed.
 */
export function getActiveMiningJob(shipSymbol: string): MiningJob | null {
  const rows = db
    .select()
    .from(miningJobs)
    .where(
      and(
        eq(miningJobs.shipSymbol, shipSymbol),
        eq(miningJobs.status, "running")
      )
    )
    .limit(1)
    .all();
  return rows[0] ?? null;
}

/**
 * Creates a new mining job with status = 'running'.
 * Returns the inserted row.
 *
 * Callers should verify no running job exists before calling this
 * (enforced in the startMiningJob server action).
 */
export function createMiningJob(params: {
  shipSymbol: string;
  contractId?: string;
  deliverSymbol?: string;
  targetWaypoint?: string;
}): MiningJob {
  const now = Date.now();
  const [job] = db
    .insert(miningJobs)
    .values({
      shipSymbol: params.shipSymbol,
      contractId: params.contractId ?? null,
      deliverSymbol: params.deliverSymbol ?? null,
      targetWaypoint: params.targetWaypoint ?? null,
      status: "running",
      extractions: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .all();
  return job;
}

/**
 * Transitions a job to status = 'stopped'.
 * Idempotent — safe to call on an already-stopped job.
 */
export function stopMiningJobById(id: number): void {
  db.update(miningJobs)
    .set({ status: "stopped", updatedAt: Date.now() })
    .where(eq(miningJobs.id, id))
    .run();
}

/**
 * Increments the extraction counter by 1 and updates the timestamp.
 * Uses a SQL expression to avoid a read-modify-write race.
 */
export function incrementJobExtractions(id: number): void {
  db.update(miningJobs)
    .set({
      extractions: sql`${miningJobs.extractions} + 1`,
      updatedAt: Date.now(),
    })
    .where(eq(miningJobs.id, id))
    .run();
}

/**
 * Updates the loop phase of a running job.
 * phase: 'mining' — extracting at target waypoint
 * phase: 'delivering' — navigating to / delivering at destination
 */
export function updateMiningJobPhase(
  id: number,
  phase: "mining" | "delivering"
): void {
  db.update(miningJobs)
    .set({ phase, updatedAt: Date.now() })
    .where(eq(miningJobs.id, id))
    .run();
}
