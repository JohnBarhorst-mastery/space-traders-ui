import type { components } from "@/lib/api/types";

type ShipNavFlightMode = components["schemas"]["ShipNavFlightMode"];

// ─── Distance ────────────────────────────────────────────────────────────────

export function calcDistance(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  return Math.sqrt(Math.pow(x2 - x1, 2) + Math.pow(y2 - y1, 2));
}

// ─── Fuel cost ───────────────────────────────────────────────────────────────
// Source: https://github.com/SpaceTradersAPI/api-docs/wiki/Travel-Fuel-and-Time

/**
 * How many ship-fuel-units one market purchase of FUEL replenishes.
 * The SpaceTraders API states: "Each fuel bought from the market replenishes
 * 100 units in your ship's fuel."
 *
 * Use this constant whenever converting between ship-fuel-units (used in
 * calcFuelCost / fuel capacity fields) and market units (used in purchase
 * price lookups) to avoid a 100× unit mismatch.
 *
 * Fuel credit cost:  (shipFuelUnits / SHIP_FUEL_UNITS_PER_MARKET_UNIT) * pricePerMarketUnit
 */
export const SHIP_FUEL_UNITS_PER_MARKET_UNIT = 100;

export function calcFuelCost(dist: number, mode: ShipNavFlightMode): number {
  const d = Math.round(dist);
  switch (mode) {
    case "DRIFT":
      return 1;
    case "BURN":
      return Math.max(2, 2 * d);
    case "CRUISE":
    case "STEALTH":
    default:
      return Math.max(1, d);
  }
}

// ─── Travel time ─────────────────────────────────────────────────────────────
// Returns seconds.
// Formula: round(round(max(1, dist)) * (multiplier / engineSpeed) + 15)

/**
 * Per-mode travel-time coefficient. Multiplied by `distance / engineSpeed`
 * to produce raw travel seconds before the per-hop `+15` overhead is added.
 *
 * Exported so route-planner heuristics (A*) can build admissible lower
 * bounds without going through the rounded `calcTravelTime` output.
 */
export const TRAVEL_MULTIPLIERS: Record<ShipNavFlightMode, number> = {
  CRUISE: 25,
  DRIFT: 250,
  BURN: 12.5,
  STEALTH: 30,
};

export function calcTravelTime(
  dist: number,
  mode: ShipNavFlightMode,
  engineSpeed: number
): number {
  const multiplier = TRAVEL_MULTIPLIERS[mode] ?? 25;
  return Math.round(
    Math.round(Math.max(1, dist)) * (multiplier / engineSpeed) + 15
  );
}

// ─── Duration formatting ─────────────────────────────────────────────────────

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s === 0 ? `${m}m` : `${m}m ${s}s`;
}
