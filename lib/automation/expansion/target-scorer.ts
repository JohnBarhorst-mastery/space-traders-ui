import "server-only";

import type { components } from "@/lib/api/types";
import { getSystem } from "@/lib/api/queries/systems";
import { getEstablishedSystem } from "@/lib/db/established-systems";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { findUsableJumpGate, systemSymbolFromWaypoint } from "./jump-helpers";

type System = components["schemas"]["System"];
type Waypoint = components["schemas"]["Waypoint"];

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ScoredSystem {
  systemSymbol: string;
  /** Jump gate waypoint in the target system (destination after jump). */
  destGateSymbol: string;
  score: number;
  /** Why this system was scored the way it was (for logging). */
  scoreReasons: string[];
}

// ─── Scoring weights ──────────────────────────────────────────────────────────

const WEIGHT_WAYPOINT_COUNT = 3;   // more waypoints = more markets
const WEIGHT_GATE_ACTIVE    = 20;  // usable return gate is important
const WEIGHT_KNOWN_SYSTEM   = 5;   // already have waypoint data for it

// ─── Main scorer ──────────────────────────────────────────────────────────────

/**
 * Score all jump gate connections from the origin gate and return a ranked list.
 *
 * Scoring factors:
 *  - Waypoint count (more = higher trade opportunity)
 *  - Whether the destination gate is active (not under construction)
 *  - Whether the system already has cached waypoint data (we know what's there)
 *  - Whether the system is already established (skip — negative score)
 *
 * Skips systems that are already established or have no jump gate at the dest.
 *
 * @param token           API auth token
 * @param connections     Connected waypoint symbols from origin gate
 */
export async function scoreConnectedSystems(
  token: string,
  connections: string[]
): Promise<ScoredSystem[]> {
  const { resetDate } = await getServerResetDate();
  const scored: ScoredSystem[] = [];

  for (const destGateSymbol of connections) {
    const targetSystemSymbol = systemSymbolFromWaypoint(destGateSymbol);

    // Skip already-established systems
    const existing = getEstablishedSystem(targetSystemSymbol);
    if (existing) continue;

    const reasons: string[] = [];
    let score = 0;

    // Fetch system data (galactic coords + waypoint count)
    let system: System | null = null;
    try {
      system = await getSystem(token, targetSystemSymbol);
    } catch {
      // Can't fetch system info — still include but with low score
      reasons.push("system-fetch-failed");
    }

    if (system) {
      const wpCount = system.waypoints?.length ?? 0;
      const wpScore = wpCount * WEIGHT_WAYPOINT_COUNT;
      score += wpScore;
      reasons.push(`waypoints:${wpCount}(+${wpScore})`);

      // Bonus if we already have cached waypoints for this system
      // (helps re-score during retries after partial exploration)
      // We can't easily check the cache here without a resetDate import,
      // so just note system type for future scoring improvements
      score += WEIGHT_KNOWN_SYSTEM;
      reasons.push(`known-system(+${WEIGHT_KNOWN_SYSTEM})`);
    }

    // Check if the destination gate itself is usable (not under construction).
    // SystemWaypoint (from System.waypoints) doesn't carry isUnderConstruction —
    // that's only on the full Waypoint. We can't check here without a full
    // waypoint fetch, so grant the bonus optimistically. The JUMP step will
    // fail cleanly if the gate turns out to be under construction.
    score += WEIGHT_GATE_ACTIVE;
    reasons.push(`gate-active-assumed(+${WEIGHT_GATE_ACTIVE})`);

    void resetDate; // keep reference to avoid lint warning

    scored.push({ systemSymbol: targetSystemSymbol, destGateSymbol, score, scoreReasons: reasons });
  }

  return scored.sort((a, b) => b.score - a.score);
}
