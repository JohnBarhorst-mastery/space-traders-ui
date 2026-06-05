import "server-only";

import { eq, sql } from "drizzle-orm";
import { db } from "./client";
import { systems as systemsTable } from "./schema";
import type { components } from "@/lib/api/types";

type System = components["schemas"]["System"];

/**
 * Read a cached System from SQLite.
 *
 * Returns the System if it was written after `resetDate` (i.e. is from the
 * current reset cycle), or `null` on miss / stale.
 */
export function getCachedSystem(
  symbol: string,
  resetDate: Date
): System | null {
  const row = db
    .select()
    .from(systemsTable)
    .where(eq(systemsTable.symbol, symbol))
    .get();

  if (!row || row.cachedAt <= resetDate.getTime()) return null;

  return JSON.parse(row.data) as System;
}

/**
 * Write (upsert) a System into the SQLite cache.
 */
export function setCachedSystem(system: System): void {
  const now = Date.now();
  db.insert(systemsTable)
    .values({
      symbol: system.symbol,
      sectorSymbol: system.sectorSymbol,
      type: system.type,
      x: system.x,
      y: system.y,
      data: JSON.stringify(system),
      cachedAt: now,
    })
    .onConflictDoUpdate({
      target: systemsTable.symbol,
      set: {
        sectorSymbol: sql`excluded.sector_symbol`,
        type: sql`excluded.type`,
        x: sql`excluded.x`,
        y: sql`excluded.y`,
        data: sql`excluded.data`,
        cachedAt: sql`excluded.cached_at`,
      },
    })
    .run();
}
