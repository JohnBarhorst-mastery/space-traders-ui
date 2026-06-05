import "server-only";

import { eq, and, gt, sql } from "drizzle-orm";
import { db } from "./client";
import { waypoints as waypointsTable } from "./schema";
import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];

/** 7 days in milliseconds — aligns with SpaceTraders weekly server reset cycle */
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Read all cached waypoints for a system from SQLite.
 *
 * Returns the full Waypoint array if the cache is fresh (within TTL),
 * or `null` if there is a cache miss or the data is expired.
 */
export function getCachedSystemWaypoints(
  systemSymbol: string,
  ttlMs: number = DEFAULT_TTL_MS
): Waypoint[] | null {
  const cutoff = Date.now() - ttlMs;

  const rows = db
    .select()
    .from(waypointsTable)
    .where(
      and(
        eq(waypointsTable.systemSymbol, systemSymbol),
        gt(waypointsTable.cachedAt, cutoff)
      )
    )
    .all();

  if (rows.length === 0) return null;

  return rows.map((row) => JSON.parse(row.data) as Waypoint);
}

/**
 * Write (upsert) a batch of waypoints into the SQLite cache.
 *
 * Uses INSERT OR REPLACE so stale rows are overwritten cleanly.
 * All rows in the batch share the same `cachedAt` timestamp.
 */
export function setCachedSystemWaypoints(waypoints: Waypoint[]): void {
  if (waypoints.length === 0) return;

  const now = Date.now();

  // Drizzle's insert().values() accepts an array — executes as a single
  // prepared statement with multiple value sets (better-sqlite3 batching).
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
}
