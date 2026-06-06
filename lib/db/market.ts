import "server-only";

import { eq, desc, gt } from "drizzle-orm";
import { db } from "./client";
import { marketSnapshots } from "./schema";
import type { components } from "@/lib/api/types";

type Market = components["schemas"]["Market"];

/**
 * Persist a Market snapshot to SQLite.
 *
 * Snapshots are append-only (autoincrement PK) so historical data is
 * preserved across server resets / price changes.
 */
export function saveMarketSnapshot(market: Market): void {
  db.insert(marketSnapshots)
    .values({
      waypointSymbol: market.symbol,
      snapshotAt: Date.now(),
      data: JSON.stringify(market),
    })
    .run();
}

/**
 * Retrieve the most recent Market snapshot for a waypoint from SQLite.
 *
 * Only returns a snapshot that was taken after `resetDate` — pre-reset
 * snapshots would contain wrong-universe trade goods (e.g. fuel sources that
 * no longer exist) and must be treated as a cache miss.
 *
 * Returns null if no post-reset snapshot exists.
 */
export function getLatestMarketSnapshot(
  waypointSymbol: string,
  resetDate: Date
): Market | null {
  const row = db
    .select()
    .from(marketSnapshots)
    .where(
      eq(marketSnapshots.waypointSymbol, waypointSymbol)
    )
    .orderBy(desc(marketSnapshots.snapshotAt))
    .limit(1)
    .get();

  if (!row) return null;

  // Reject snapshots taken before the last reset
  if (row.snapshotAt <= resetDate.getTime()) return null;

  return JSON.parse(row.data) as Market;
}

/**
 * Return how old (in milliseconds) the most recent market snapshot is for a
 * waypoint, relative to now.
 *
 * Returns Infinity when:
 *   - no snapshot exists for the waypoint, OR
 *   - the most recent snapshot predates `resetDate` (stale from a prior reset)
 *
 * A return value >= MARKET_FRESHNESS_MS means the waypoint needs rescanning.
 */
export function getMarketSnapshotAge(
  waypointSymbol: string,
  resetDate: Date
): number {
  const row = db
    .select()
    .from(marketSnapshots)
    .where(eq(marketSnapshots.waypointSymbol, waypointSymbol))
    .orderBy(desc(marketSnapshots.snapshotAt))
    .limit(1)
    .get();

  if (!row) return Infinity;

  // Reject snapshots taken before the last reset
  if (row.snapshotAt <= resetDate.getTime()) return Infinity;

  return Date.now() - row.snapshotAt;
}
