import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { probeAssignments } from "@/lib/db/schema";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ProbeAssignment {
  id: number;
  probeSymbol: string;
  waypointSymbol: string;
  systemSymbol: string;
  assignedAt: number;
}

// ─── Queries ──────────────────────────────────────────────────────────────────

/**
 * Return the assignment row for a specific probe, or null if unassigned.
 */
export function getProbeAssignment(probeSymbol: string): ProbeAssignment | null {
  return (
    db
      .select()
      .from(probeAssignments)
      .where(eq(probeAssignments.probeSymbol, probeSymbol))
      .get() ?? null
  );
}

/**
 * Return all waypoint symbols that already have a probe assigned in a system.
 */
export function getAssignedWaypointsInSystem(systemSymbol: string): Set<string> {
  const rows = db
    .select({ waypointSymbol: probeAssignments.waypointSymbol })
    .from(probeAssignments)
    .where(eq(probeAssignments.systemSymbol, systemSymbol))
    .all();

  return new Set(rows.map((r) => r.waypointSymbol));
}

/**
 * Return all probe assignment rows for a system.
 */
export function getProbeAssignmentsInSystem(
  systemSymbol: string
): ProbeAssignment[] {
  return db
    .select()
    .from(probeAssignments)
    .where(eq(probeAssignments.systemSymbol, systemSymbol))
    .all();
}

/**
 * Return the assignment row for a specific waypoint, or null if uncovered.
 *
 * Because probe_assignments has a unique index on (waypoint_symbol,
 * system_symbol), this returns at most one row. Useful for single-waypoint
 * detail pages that need to identify their assigned probe.
 */
export function getProbeAssignmentForWaypoint(
  waypointSymbol: string
): ProbeAssignment | null {
  return (
    db
      .select()
      .from(probeAssignments)
      .where(eq(probeAssignments.waypointSymbol, waypointSymbol))
      .get() ?? null
  );
}

/**
 * Return a map of waypointSymbol → ProbeAssignment for a batch of waypoints.
 *
 * More efficient than calling getProbeAssignmentForWaypoint N times for
 * overview pages that render a grid of many waypoint cards.
 */
export function getProbeAssignmentsForWaypoints(
  waypointSymbols: string[]
): Map<string, ProbeAssignment> {
  if (waypointSymbols.length === 0) return new Map();

  const rows = db
    .select()
    .from(probeAssignments)
    .where(inArray(probeAssignments.waypointSymbol, waypointSymbols))
    .all();

  return new Map(rows.map((r) => [r.waypointSymbol, r]));
}

/**
 * Return the count of distinct waypoints that have a probe assigned in a system.
 *
 * Unlike getAssignedProbeSymbolsInSystem().size, this counts covered *waypoints*
 * rather than assigned *probes*, so two probes pointing at the same waypoint
 * (a bug) still only counts as 1 covered waypoint. Used for saturation checks
 * in the purchase logic to avoid over-buying probes.
 */
export function getCoveredWaypointCountInSystem(systemSymbol: string): number {
  const row = db
    .select({
      count: sql<number>`COUNT(DISTINCT ${probeAssignments.waypointSymbol})`,
    })
    .from(probeAssignments)
    .where(eq(probeAssignments.systemSymbol, systemSymbol))
    .get();
  return row?.count ?? 0;
}

/**
 * Return probe symbols that have an assignment in a system.
 */
export function getAssignedProbeSymbolsInSystem(systemSymbol: string): Set<string> {
  const rows = db
    .select({ probeSymbol: probeAssignments.probeSymbol })
    .from(probeAssignments)
    .where(eq(probeAssignments.systemSymbol, systemSymbol))
    .all();

  return new Set(rows.map((r) => r.probeSymbol));
}

// ─── Mutations ────────────────────────────────────────────────────────────────

/**
 * Assign a probe to a marketplace waypoint.
 *
 * Upserts by probe_symbol: if the probe already has an assignment, it is
 * replaced. This handles cases where a probe is reassigned to a different
 * market (e.g. if its original market is no longer active).
 *
 * If the target waypoint is already covered by a *different* probe, the
 * function is a no-op and returns the existing assignment for that probe.
 * This guards against the deployment loop assigning two probes to the same
 * waypoint; the DB unique constraint on (waypoint_symbol, system_symbol)
 * enforces this at the storage layer as well.
 */
export function assignProbeToWaypoint(params: {
  probeSymbol: string;
  waypointSymbol: string;
  systemSymbol: string;
}): ProbeAssignment {
  const { probeSymbol, waypointSymbol, systemSymbol } = params;
  const assignedAt = Date.now();

  // Guard: if the waypoint is already covered by a different probe, skip.
  const existingCoverage = db
    .select({ probeSymbol: probeAssignments.probeSymbol })
    .from(probeAssignments)
    .where(
      and(
        eq(probeAssignments.waypointSymbol, waypointSymbol),
        eq(probeAssignments.systemSymbol, systemSymbol)
      )
    )
    .get();

  if (existingCoverage && existingCoverage.probeSymbol !== probeSymbol) {
    // Waypoint already covered; return the caller's existing assignment (if any).
    const existing = db
      .select()
      .from(probeAssignments)
      .where(eq(probeAssignments.probeSymbol, probeSymbol))
      .get();
    if (existing) return existing;
    // Probe has no assignment row — return a synthetic placeholder so callers
    // don't have to deal with null; the DB was not mutated.
    return { id: -1, probeSymbol, waypointSymbol, systemSymbol, assignedAt };
  }

  db.insert(probeAssignments)
    .values({ probeSymbol, waypointSymbol, systemSymbol, assignedAt })
    .onConflictDoUpdate({
      target: probeAssignments.probeSymbol,
      set: { waypointSymbol, systemSymbol, assignedAt },
    })
    .run();

  return {
    id: db
      .select({ id: probeAssignments.id })
      .from(probeAssignments)
      .where(eq(probeAssignments.probeSymbol, probeSymbol))
      .get()!.id,
    probeSymbol,
    waypointSymbol,
    systemSymbol,
    assignedAt,
  };
}

/**
 * Remove a probe assignment (e.g. when the probe ship is lost or repurposed).
 */
export function deleteProbeAssignment(probeSymbol: string): void {
  db.delete(probeAssignments)
    .where(eq(probeAssignments.probeSymbol, probeSymbol))
    .run();
}
