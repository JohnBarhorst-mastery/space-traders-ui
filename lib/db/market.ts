import "server-only";

import { eq, desc, inArray, sql, gt } from "drizzle-orm";
import { db } from "./client";
import { marketSnapshots } from "./schema";
import type { components } from "@/lib/api/types";

type Market = components["schemas"]["Market"];

export type MarketSnapshotRow = {
  waypointSymbol: string;
  snapshotAt: number;
  market: Market;
};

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
 * Retrieve the most recent post-reset market snapshot that includes pricing
 * (`tradeGoods`) for a waypoint.
 *
 * Sparse market snapshots (no docked ship, no prices) are skipped.
 */
export function getLatestMarketPricingSnapshot(
  waypointSymbol: string,
  resetDate: Date
): MarketSnapshotRow | null {
  const rows = db
    .select()
    .from(marketSnapshots)
    .where(eq(marketSnapshots.waypointSymbol, waypointSymbol))
    .orderBy(desc(marketSnapshots.snapshotAt))
    .all();

  const resetAt = resetDate.getTime();

  for (const row of rows) {
    if (row.snapshotAt <= resetAt) break;

    const market = JSON.parse(row.data) as Market;
    if ((market.tradeGoods?.length ?? 0) === 0) continue;

    return {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      market,
    };
  }

  return null;
}

/**
 * Return how old (in milliseconds) the most recent market snapshot is for a
 * waypoint, relative to now.
 *
 * Returns Infinity when:
 *   - no snapshot exists for the waypoint, OR
 *   - the most recent snapshot predates `resetDate` (stale from a prior reset)
 *
 * Higher values indicate older intel; callers decide refresh policy.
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

/**
 * Return latest post-reset market snapshot rows for a set of waypoints.
 */
export function getLatestMarketSnapshotsForWaypoints(
  waypointSymbols: string[],
  resetDate: Date
): Map<string, MarketSnapshotRow> {
  if (waypointSymbols.length === 0) return new Map();

  const latestPerWaypoint = db
    .select({
      waypointSymbol: marketSnapshots.waypointSymbol,
      snapshotAt: sql<number>`MAX(${marketSnapshots.snapshotAt})`,
    })
    .from(marketSnapshots)
    .where(
      inArray(marketSnapshots.waypointSymbol, waypointSymbols)
    )
    .groupBy(marketSnapshots.waypointSymbol)
    .having(gt(sql<number>`MAX(${marketSnapshots.snapshotAt})`, resetDate.getTime()))
    .all();

  if (latestPerWaypoint.length === 0) return new Map();

  const lookup = new Map(
    latestPerWaypoint.map((row) => [row.waypointSymbol, row.snapshotAt])
  );

  const candidates = db
    .select()
    .from(marketSnapshots)
    .where(inArray(marketSnapshots.waypointSymbol, waypointSymbols))
    .all();

  const result = new Map<string, MarketSnapshotRow>();

  for (const row of candidates) {
    const latestTs = lookup.get(row.waypointSymbol);
    if (latestTs === undefined) continue;
    if (row.snapshotAt !== latestTs) continue;

    result.set(row.waypointSymbol, {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      market: JSON.parse(row.data) as Market,
    });
  }

  return result;
}

/**
 * Return latest post-reset market pricing snapshots (non-empty tradeGoods)
 * for a set of waypoints.
 */
export function getLatestMarketPricingSnapshotsForWaypoints(
  waypointSymbols: string[],
  resetDate: Date
): Map<string, MarketSnapshotRow> {
  if (waypointSymbols.length === 0) return new Map();

  const rows = db
    .select()
    .from(marketSnapshots)
    .where(inArray(marketSnapshots.waypointSymbol, waypointSymbols))
    .orderBy(desc(marketSnapshots.snapshotAt))
    .all();

  const result = new Map<string, MarketSnapshotRow>();
  const resetAt = resetDate.getTime();

  for (const row of rows) {
    if (row.snapshotAt <= resetAt) break;
    if (result.has(row.waypointSymbol)) continue;

    const market = JSON.parse(row.data) as Market;
    if ((market.tradeGoods?.length ?? 0) === 0) continue;

    result.set(row.waypointSymbol, {
      waypointSymbol: row.waypointSymbol,
      snapshotAt: row.snapshotAt,
      market,
    });

    if (result.size === waypointSymbols.length) break;
  }

  return result;
}
