import "server-only";

import { eq, gt, sql } from "drizzle-orm";
import { db } from "./client";
import { waypoints as waypointsTable, appMeta } from "./schema";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointTraitSymbol = components["schemas"]["WaypointTraitSymbol"];

/** app_meta key prefix for waypoint completion markers */
const COMPLETE_KEY = (systemSymbol: string) =>
  `waypoints_complete:${systemSymbol}`;

/** app_meta key prefix for gate construction re-check cooldown */
const GATE_RECHECK_KEY = (systemSymbol: string) =>
  `waypoints_construction_recheck:${systemSymbol}`;

/**
 * Read all cached waypoints for a system from SQLite.
 *
 * Uses a two-part freshness check:
 *   1. Completion marker in app_meta — confirms a full paginated fetch has been
 *      stored (guards against partial caches from interrupted fetches).
 *   2. Marker timestamp > resetDate.getTime() — confirms data is from the
 *      current reset cycle (not pre-reset stale rows).
 *
 * Returns the full Waypoint array on a fresh complete hit, or `null` on miss.
 */
export function getCachedSystemWaypoints(
  systemSymbol: string,
  resetDate: Date
): Waypoint[] | null {
  // 1. Check completion marker
  const markerRow = db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, COMPLETE_KEY(systemSymbol)))
    .get();

  if (!markerRow) return null;

  const markerTs = parseInt(markerRow.value, 10);
  if (isNaN(markerTs) || markerTs <= resetDate.getTime()) {
    // Marker is missing, unparseable, or predates the last reset
    return null;
  }

  // 2. Return the waypoint rows for this system
  const rows = db
    .select()
    .from(waypointsTable)
    .where(eq(waypointsTable.systemSymbol, systemSymbol))
    .all();

  if (rows.length === 0) return null;

  return rows.map((row) => JSON.parse(row.data) as Waypoint);
}

/**
 * Write (upsert) a batch of waypoints into the SQLite cache AND write the
 * completion marker to app_meta.
 *
 * This should only be called after a full paginated fetch completes so the
 * completion marker accurately reflects that all waypoints are stored.
 *
 * Uses INSERT OR REPLACE so stale rows are overwritten cleanly.
 * All rows in the batch share the same `cachedAt` timestamp.
 */
export function setCachedSystemWaypoints(waypoints: Waypoint[]): void {
  if (waypoints.length === 0) return;

  const now = Date.now();
  const systemSymbol = waypoints[0].systemSymbol;

  // Upsert all waypoints
  db.insert(waypointsTable)
    .values(
      waypoints.map((wp) => ({
        symbol: wp.symbol,
        systemSymbol: wp.systemSymbol,
        type: wp.type,
        x: wp.x,
        y: wp.y,
        data: JSON.stringify(wp),
        cachedAt: now,
      }))
    )
    .onConflictDoUpdate({
      target: waypointsTable.symbol,
      set: {
        type: sql`excluded.type`,
        x: sql`excluded.x`,
        y: sql`excluded.y`,
        data: sql`excluded.data`,
        cachedAt: sql`excluded.cached_at`,
      },
    })
    .run();

  // Write completion marker — signals that all pages have been stored.
  // getCachedSystemWaypoints checks this marker (not row count) for freshness.
  db.insert(appMeta)
    .values({ key: COMPLETE_KEY(systemSymbol), value: now.toString() })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value: now.toString() },
    })
    .run();
}

/**
 * Upsert a single waypoint into the SQLite cache.
 *
 * Used after charting an UNCHARTED waypoint — the chart response returns the
 * same waypoint with its real traits now revealed. This updates just that one
 * row without disturbing the completion marker for the system (the marker only
 * signals that a full paginated fetch occurred; individual row updates are fine).
 */
export function upsertCachedWaypoint(waypoint: Waypoint): void {
  const now = Date.now();
  db.insert(waypointsTable)
    .values({
      symbol: waypoint.symbol,
      systemSymbol: waypoint.systemSymbol,
      type: waypoint.type,
      x: waypoint.x,
      y: waypoint.y,
      data: JSON.stringify(waypoint),
      cachedAt: now,
    })
    .onConflictDoUpdate({
      target: waypointsTable.symbol,
      set: {
        type: sql`excluded.type`,
        x: sql`excluded.x`,
        y: sql`excluded.y`,
        data: sql`excluded.data`,
        cachedAt: sql`excluded.cached_at`,
      },
    })
    .run();
}

/**
 * Invalidate the waypoint cache for a system by deleting its completion
 * marker from app_meta. The next call to `getCachedSystemWaypoints` will
 * return null, causing `prewarmWaypointCaches` to re-fetch on the next tick.
 *
 * Does NOT delete the individual waypoint rows — they remain as stale fallback
 * data and will be overwritten cleanly when the fresh fetch completes.
 */
export function invalidateCachedSystemWaypoints(systemSymbol: string): void {
  db.delete(appMeta).where(eq(appMeta.key, COMPLETE_KEY(systemSymbol))).run();
}

/**
 * Read the timestamp of the last gate construction re-check for a system.
 * Returns 0 if no re-check has been recorded.
 */
export function getLastGateConstructionRecheck(systemSymbol: string): number {
  const row = db
    .select()
    .from(appMeta)
    .where(eq(appMeta.key, GATE_RECHECK_KEY(systemSymbol)))
    .get();

  if (!row) return 0;
  const ts = parseInt(row.value, 10);
  return isNaN(ts) ? 0 : ts;
}

/**
 * Record that a gate construction re-check was performed for a system,
 * stamping the current time so the cooldown can be enforced.
 */
export function markGateConstructionRecheck(systemSymbol: string): void {
  const now = Date.now();
  db.insert(appMeta)
    .values({ key: GATE_RECHECK_KEY(systemSymbol), value: now.toString() })
    .onConflictDoUpdate({
      target: appMeta.key,
      set: { value: now.toString() },
    })
    .run();
}

/**
 * Return all cached waypoints (post-reset only) that include a specific trait.
 *
 * Useful for building discovered-location hub views without triggering API
 * requests.
 */
export function getCachedWaypointsByTrait(
  traitSymbol: WaypointTraitSymbol,
  resetDate: Date
): Waypoint[] {
  const rows = db
    .select({ data: waypointsTable.data })
    .from(waypointsTable)
    .where(gt(waypointsTable.cachedAt, resetDate.getTime()))
    .all();

  const all = rows.map((row) => JSON.parse(row.data) as Waypoint);
  return all.filter((wp) =>
    wp.traits.some((trait) => trait.symbol === traitSymbol)
  );
}
