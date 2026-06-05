import "server-only";

import { eq, sql } from "drizzle-orm";
import { db } from "./client";
import { jumpGates as jumpGatesTable } from "./schema";

/**
 * Read cached jump gate connections from SQLite.
 *
 * Returns the string[] of connected waypoint symbols if the row was written
 * after `resetDate` (current reset cycle), or `null` on miss / stale.
 */
export function getCachedJumpGate(
  symbol: string,
  resetDate: Date
): string[] | null {
  const row = db
    .select()
    .from(jumpGatesTable)
    .where(eq(jumpGatesTable.symbol, symbol))
    .get();

  if (!row || row.cachedAt <= resetDate.getTime()) return null;

  return JSON.parse(row.connections) as string[];
}

/**
 * Write (upsert) jump gate connections into the SQLite cache.
 */
export function setCachedJumpGate(symbol: string, connections: string[]): void {
  const now = Date.now();
  db.insert(jumpGatesTable)
    .values({
      symbol,
      connections: JSON.stringify(connections),
      cachedAt: now,
    })
    .onConflictDoUpdate({
      target: jumpGatesTable.symbol,
      set: {
        connections: sql`excluded.connections`,
        cachedAt: sql`excluded.cached_at`,
      },
    })
    .run();
}
