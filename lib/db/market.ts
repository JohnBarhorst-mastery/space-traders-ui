import "server-only";

import { eq, desc } from "drizzle-orm";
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
 * Returns null if no snapshot exists (first visit or post-reset).
 * Callers should prefer the live API response; use this only as a fallback.
 */
export function getLatestMarketSnapshot(
  waypointSymbol: string
): Market | null {
  const row = db
    .select()
    .from(marketSnapshots)
    .where(eq(marketSnapshots.waypointSymbol, waypointSymbol))
    .orderBy(desc(marketSnapshots.snapshotAt))
    .limit(1)
    .get();

  if (!row) return null;
  return JSON.parse(row.data) as Market;
}
