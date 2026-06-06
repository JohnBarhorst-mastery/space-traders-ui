/**
 * Mining utilities shared between server actions and client components.
 *
 * This module is NOT server-only — it contains pure logic that runs in both
 * environments (e.g. `pickBestSurvey` and `storedSurveyToApiSurvey` are
 * called from NavControls.tsx on the client).
 */

import type { components } from "@/lib/api/types";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];
type WaypointTraitSymbol = components["schemas"]["WaypointTraitSymbol"];
type Survey = components["schemas"]["Survey"];

/**
 * Shape of a survey row from SQLite.
 * Mirrors `typeof surveysTable.$inferSelect` from lib/db/schema.ts.
 * Defined here (without a DB import) so client components can use it safely.
 */
export type StoredSurvey = {
  signature: string;
  waypointSymbol: string;
  /** JSON-serialized SurveyDeposit[] */
  deposits: string;
  /** Unix ms */
  expiration: number;
  size: string;
  /** Unix ms */
  createdAt: number;
};

// ─── Deposit → trait mapping ──────────────────────────────────────────────────

/**
 * Maps a trade symbol for a mineable deposit to the waypoint trait that
 * indicates that deposit type is present.
 *
 * Used to:
 *   1. Validate that the current waypoint has the required deposit trait
 *      (cheap — SQLite waypoint cache only).
 *   2. Find the nearest qualifying waypoint in the system when the ship is
 *      not at a suitable location.
 *
 * Covers all extractable resources from the SpaceTraders v2 API.
 * Unmapped symbols fall back to any extractable waypoint (no trait filter).
 */
export const DEPOSIT_TRAIT_MAP: Record<string, WaypointTraitSymbol> = {
  // Common metals
  IRON_ORE:     "COMMON_METAL_DEPOSITS",
  COPPER_ORE:   "COMMON_METAL_DEPOSITS",
  ALUMINUM_ORE: "COMMON_METAL_DEPOSITS",

  // Precious metals
  SILVER_ORE: "PRECIOUS_METAL_DEPOSITS",
  GOLD_ORE:   "PRECIOUS_METAL_DEPOSITS",
  DIAMONDS:   "PRECIOUS_METAL_DEPOSITS",

  // Rare metals
  PLATINUM_ORE:  "PRECIOUS_METAL_DEPOSITS",
  URANITE_ORE:   "RARE_METAL_DEPOSITS",
  MERITIUM_ORE:  "RARE_METAL_DEPOSITS",

  // Minerals / crystals
  QUARTZ_SAND:      "MINERAL_DEPOSITS",
  SILICON_CRYSTALS: "MINERAL_DEPOSITS",
  PRECIOUS_STONES:  "MINERAL_DEPOSITS",

  // Ice
  ICE_WATER:   "ICE_CRYSTALS",
  AMMONIA_ICE: "ICE_CRYSTALS",
};

/**
 * Set of all trade symbols directly obtainable by extraction (no refinery needed).
 * Derived from DEPOSIT_TRAIT_MAP keys — stays in sync automatically.
 * Used to filter the contract dropdown to raw mineable goods only.
 */
export const MINEABLE_GOODS = new Set(Object.keys(DEPOSIT_TRAIT_MAP));

// ─── Waypoint type whitelist ───────────────────────────────────────────────────

const EXTRACTABLE_TYPES: WaypointType[] = [
  "ASTEROID",
  "ASTEROID_FIELD",
  "ENGINEERED_ASTEROID",
  "DEBRIS_FIELD",
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function hasTrait(waypoint: Waypoint, trait: WaypointTraitSymbol): boolean {
  return waypoint.traits.some((t) => t.symbol === trait);
}

// ─── Exported utilities ───────────────────────────────────────────────────────

/**
 * Returns true if the waypoint has the deposit trait for the given trade symbol.
 *
 * If the trade symbol has no known trait mapping, returns true for any
 * extractable waypoint type (no trait required — plain extract is fine).
 */
export function waypointHasDeposit(
  waypoint: Waypoint,
  depositSymbol: string
): boolean {
  if (!EXTRACTABLE_TYPES.includes(waypoint.type)) return false;

  const trait = DEPOSIT_TRAIT_MAP[depositSymbol];
  if (!trait) return true; // unknown symbol — accept any extractable waypoint

  return hasTrait(waypoint, trait);
}

/**
 * Find the best mining waypoint in the system for the required deposit.
 *
 * "Best" is defined as: closest by Euclidean distance from the ship's current
 * position among all extractable waypoints that have the required trait.
 *
 * Returns `null` when no suitable waypoint exists in the system (job should
 * surface an error to the user rather than navigate indefinitely).
 */
export function findBestMiningWaypoint(
  waypoints: Waypoint[],
  depositSymbol: string,
  shipX: number,
  shipY: number
): Waypoint | null {
  const candidates = waypoints.filter((wp) =>
    waypointHasDeposit(wp, depositSymbol)
  );

  if (candidates.length === 0) return null;

  return candidates.reduce((best, wp) => {
    const dBest = Math.hypot(best.x - shipX, best.y - shipY);
    const dWp   = Math.hypot(wp.x   - shipX, wp.y   - shipY);
    return dWp < dBest ? wp : best;
  });
}

/**
 * Pick the best stored survey for extracting the target deposit.
 *
 * Filters to non-expired surveys that contain at least one deposit with the
 * target symbol, then sorts by deposit count descending (more hits = better
 * expected yield per extraction).
 *
 * Returns `null` when no suitable survey is available (caller should survey
 * if the ship has a MOUNT_SURVEYOR_*, else fall back to plain extract).
 */
export function pickBestSurvey(
  surveys: StoredSurvey[],
  targetSymbol: string
): StoredSurvey | null {
  const now = Date.now();

  const valid = surveys.filter((s) => {
    if (s.expiration <= now) return false;
    const deposits: { symbol: string }[] = JSON.parse(s.deposits);
    return deposits.some((d) => d.symbol === targetSymbol);
  });

  if (valid.length === 0) return null;

  return valid.sort((a, b) => {
    const da: { symbol: string }[] = JSON.parse(a.deposits);
    const db: { symbol: string }[] = JSON.parse(b.deposits);
    const countA = da.filter((d) => d.symbol === targetSymbol).length;
    const countB = db.filter((d) => d.symbol === targetSymbol).length;
    return countB - countA; // descending
  })[0];
}

/**
 * Reconstruct a full Survey API object from a stored row.
 * Safe to call in both client and server contexts (no DB dependency).
 */
export function storedSurveyToApiSurvey(row: StoredSurvey): Survey {
  return {
    signature: row.signature,
    symbol: row.waypointSymbol,
    deposits: JSON.parse(row.deposits) as Survey["deposits"],
    expiration: new Date(row.expiration).toISOString(),
    size: row.size as Survey["size"],
  };
}
