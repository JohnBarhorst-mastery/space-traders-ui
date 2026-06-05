import "server-only";

import { createApiClient } from "../client";
import { getCachedJumpGate, setCachedJumpGate } from "@/lib/db/jump-gates";
import { getServerResetDate } from "./server-status";

/**
 * Get jump gate connections for a waypoint.
 *
 * Returns the string[] of connected waypoint symbols.
 *
 * Cache strategy (SQLite-backed, server-reset-aware):
 *   1. Check server reset date — used as freshness boundary
 *   2. Check SQLite — return immediately if from current reset cycle
 *   3. On miss: fetch from API, store in SQLite, return result
 */
export async function getJumpGate(
  token: string,
  systemSymbol: string,
  waypointSymbol: string
): Promise<string[]> {
  // 1. Get reset date — used as freshness boundary
  const { resetDate } = await getServerResetDate();

  // 2. Try SQLite cache
  const cached = getCachedJumpGate(waypointSymbol, resetDate);
  if (cached !== null) return cached;

  // 3. Cache miss — fetch from API
  const client = createApiClient(token);
  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/jump-gate",
    {
      params: { path: { systemSymbol, waypointSymbol } },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch jump gate ${waypointSymbol}: ${JSON.stringify(error)}`
    );
  }

  const connections = data.data.connections;

  // 4. Persist to SQLite
  setCachedJumpGate(waypointSymbol, connections);

  return connections;
}
