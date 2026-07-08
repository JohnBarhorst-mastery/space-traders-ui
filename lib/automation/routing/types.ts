/**
 * Public types for the unified route planner.
 *
 * See `.opencode/plans/unified-route-planner.md` for the design doc.
 */

import type { components } from "@/lib/api/types";

export type FlightMode = components["schemas"]["ShipNavFlightMode"];
export type Waypoint = components["schemas"]["Waypoint"];

// ─── Fuel-source certainty ───────────────────────────────────────────────────

/**
 * How confident we are that a waypoint can be used as a refueling stop.
 *
 * - CONFIRMED: FUEL_STATION type (structural guarantee) or MARKETPLACE with a
 *   fresh post-reset snapshot showing FUEL as EXPORT/EXCHANGE.
 * - PLAUSIBLE: MARKETPLACE trait present, no confirmed FUEL snapshot yet.
 *   Usable at reduced trust — the ship discovers the truth on arrival.
 * - UNKNOWN: everything else. Not usable as a fuel source.
 */
export type FuelSourceTier = "CONFIRMED" | "PLAUSIBLE" | "UNKNOWN";

// ─── System graph ────────────────────────────────────────────────────────────

/**
 * A single-system view of every waypoint plus its fuel-source classification.
 * Immutable snapshot for the duration of one planner call.
 *
 * The `hash` fingerprints the fuel-source topology and waypoint set so the
 * planner cache can key on it — the graph is invalidated any time new market
 * intel changes a waypoint's tier.
 */
export interface SystemGraph {
  systemSymbol: string;
  resetDate: Date;
  waypoints: ReadonlyMap<string, Waypoint>;
  fuelSources: ReadonlyMap<string, FuelSourceTier>;
  /** Stable content hash used as cache key. */
  hash: string;
}

// ─── Ship profile ────────────────────────────────────────────────────────────

/**
 * The subset of a Ship needed by the planner. Passed in as a plain struct so
 * callers can build hypothetical scenarios (e.g. "what if we were at buy
 * market with a full tank?") without having to construct a full Ship.
 */
export interface ShipRoutingProfile {
  originSymbol: string;
  fuelCurrent: number;
  fuelCapacity: number;
  engineSpeed: number;
  /**
   * Flight modes the planner may consider for edges. Typically
   * `["CRUISE", "DRIFT"]` for TRADE tasks; add `"BURN"` for burn-mode routes.
   */
  allowedModes: readonly FlightMode[];
}

// ─── Route request/response ──────────────────────────────────────────────────

export interface RouteRequest {
  ship: ShipRoutingProfile;
  destinationSymbol: string;
  graph: SystemGraph;
  /**
   * Additive time penalty (seconds) applied to DRIFT edges. Defaults to
   * `settings.routing.driftPenaltySeconds` when the caller doesn't provide
   * one; pure functions call sites can override for tests.
   */
  driftPenaltySeconds?: number;
  /**
   * Multiplier applied to travel time on legs that refuel at a PLAUSIBLE
   * stop. Defaults to `settings.routing.plausibleFuelCostMultiplier`.
   */
  plausibleFuelCostMultiplier?: number;
  /**
   * When true, DRIFT edges may consume fuel the ship doesn't have (only
   * meaningful for solar probes with fuelCapacity === 0). Callers rarely
   * need to set this — the planner enables it automatically for probes.
   */
  allowZeroFuelDrift?: boolean;
}

export interface RouteLeg {
  fromSymbol: string;
  toSymbol: string;
  /**
   * NAVIGATE = a leg that transits from `from` to `to`.
   * REFUEL_STOP = arrived at a fuel source; the executor is expected to dock
   *   and refuel here before advancing.
   *
   * The planner emits a REFUEL_STOP leg only for intermediate stops; the
   * final destination is always a NAVIGATE leg even if it happens to be a
   * fuel source.
   */
  legType: "NAVIGATE" | "REFUEL_STOP";
  flightMode: FlightMode;
  /** Ship-fuel-units consumed on this leg. */
  fuelCost: number;
  /** Estimated travel time (seconds) for this leg. */
  travelSeconds: number;
  /** Only set when legType === "REFUEL_STOP". */
  fuelSourceTier?: FuelSourceTier;
}

export type Route =
  | {
      kind: "ROUTE";
      legs: RouteLeg[];
      totalSeconds: number;
      totalFuel: number;
      /**
       * The most-used flight mode across the legs. Callers persist this on
       * the trade route metadata so execution knows which mode to set.
       */
      dominantMode: FlightMode;
      /** Count of legs whose flight mode is DRIFT. Zero on healthy plans. */
      usedDriftLegs: number;
    }
  | { kind: "BLOCKED"; reason: string };

// ─── Round-trip assessment ───────────────────────────────────────────────────

/**
 * Combined outbound + return assessment. Used by trade-route rank to decide
 * whether a (buy, sell) pair is executable end-to-end.
 */
export interface RoundTripAssessment {
  outbound: Route;
  ret: Route;
  totalSeconds: number;
  totalFuelUnits: number;
  viable: boolean;
  usedDriftLegs: number;
  /** Dominant mode across both legs of the round trip. */
  dominantMode: FlightMode;
}
