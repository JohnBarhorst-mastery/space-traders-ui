import "server-only";

import type { components } from "@/lib/api/types";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { getJumpGate } from "@/lib/api/queries/jump-gate";

type Waypoint = components["schemas"]["Waypoint"];

// ─── Jump gate helpers ────────────────────────────────────────────────────────

/**
 * Find the first usable JUMP_GATE in a system's waypoint list.
 *
 * A gate is usable if:
 *   1. Its waypoint type is JUMP_GATE.
 *   2. It is NOT under construction (isUnderConstruction === false).
 *
 * Returns null if no usable gate exists in the system.
 */
export function findUsableJumpGate(
  systemWaypoints: Waypoint[]
): Waypoint | null {
  for (const wp of systemWaypoints) {
    if (wp.type !== "JUMP_GATE") continue;
    if (wp.isUnderConstruction) continue;
    return wp;
  }
  return null;
}

/**
 * Check whether ANTIMATTER is available for purchase at a jump gate's market.
 *
 * The jump API auto-purchases 1 ANTIMATTER from the gate's local market.
 * If the market doesn't stock it, the jump will fail with an API error.
 *
 * Uses cached market snapshot data (from probe sentinel scans). Returns false
 * if no snapshot exists — we must treat it as unknown / potentially unavailable.
 */
export function checkAntimatterAtGate(
  gateWaypointSymbol: string,
  resetDate: Date
): boolean {
  const snap = getLatestMarketSnapshot(gateWaypointSymbol, resetDate);
  if (!snap?.tradeGoods) return false;
  return snap.tradeGoods.some(
    (g) =>
      g.symbol === "ANTIMATTER" &&
      (g.type === "EXPORT" || g.type === "EXCHANGE")
  );
}

// ─── Connected system resolution ─────────────────────────────────────────────

/**
 * Get all system symbols reachable via a jump gate.
 *
 * Fetches the gate's connection list from the SQLite jump-gate cache
 * (populated by getJumpGate API calls). Returns an empty array on error
 * (uncharted gate, API failure) — callers should treat empty as "try warp".
 */
export async function getJumpGateConnections(
  token: string,
  systemSymbol: string,
  gateWaypointSymbol: string
): Promise<string[]> {
  try {
    const connections = await getJumpGate(token, systemSymbol, gateWaypointSymbol);
    return connections;
  } catch {
    return [];
  }
}

/**
 * Extract the system symbol from a waypoint symbol.
 * e.g. "X1-AB12-JG01" → "X1-AB12"
 */
export function systemSymbolFromWaypoint(waypointSymbol: string): string {
  return waypointSymbol.split("-").slice(0, 2).join("-");
}
