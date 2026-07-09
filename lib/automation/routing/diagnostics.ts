import "server-only";

import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { isProbe } from "@/lib/ship-capabilities";

import { classifyFuelSources } from "./fuel-sources";
import type { Waypoint } from "./types";

type Ship = components["schemas"]["Ship"];

const logger = createAutomationLogger("routing.diagnostics");

// Re-export the fuel-source classifier so existing callers of
// diagnostics.classifyFuelSources keep working during the migration.
export { classifyFuelSources } from "./fuel-sources";
export type { FuelSourceTier } from "./types";

export interface FuelSourceInventory {
  systemSymbol: string;
  totalWaypoints: number;
  totalMarketplaces: number;
  confirmed: string[];
  plausible: string[];
}

/**
 * Summarize the fuel-source coverage of a system for a single log line.
 * Cheap enough to call once per orchestrator tick per active system.
 */
export function summarizeFuelSourceInventory(
  systemSymbol: string,
  waypoints: Waypoint[],
  resetDate: Date
): FuelSourceInventory {
  const tiers = classifyFuelSources(waypoints, resetDate);

  const confirmed: string[] = [];
  const plausible: string[] = [];
  let totalMarketplaces = 0;

  for (const wp of waypoints) {
    if (wp.traits.some((t) => t.symbol === "MARKETPLACE")) totalMarketplaces++;
    const tier = tiers.get(wp.symbol);
    if (tier === "CONFIRMED") confirmed.push(wp.symbol);
    else if (tier === "PLAUSIBLE") plausible.push(wp.symbol);
  }

  return {
    systemSymbol,
    totalWaypoints: waypoints.length,
    totalMarketplaces,
    confirmed,
    plausible,
  };
}

/**
 * Emit an info log summarizing fuel-source coverage. Deduped per (system,
 * inventoryHash) so we don't spam repeated identical lines every tick.
 */
const lastInventoryHashBySystem = new Map<string, string>();

export function logFuelSourceInventory(inv: FuelSourceInventory): void {
  const hash = `${inv.totalWaypoints}|${inv.totalMarketplaces}|${inv.confirmed.length}|${inv.plausible.length}`;
  const prior = lastInventoryHashBySystem.get(inv.systemSymbol);
  if (prior === hash) return;
  lastInventoryHashBySystem.set(inv.systemSymbol, hash);

  logger.info("system fuel-source inventory", {
    systemSymbol: inv.systemSymbol,
    totalWaypoints: inv.totalWaypoints,
    totalMarketplaces: inv.totalMarketplaces,
    confirmedCount: inv.confirmed.length,
    plausibleCount: inv.plausible.length,
    confirmed: inv.confirmed,
    plausible: inv.plausible,
  });
}

// ─── DRIFT-usage metric ────────────────────────────────────────────────────

/**
 * A snapshot of DRIFT-usage the last time the orchestrator ticked. Persisted
 * in a module-level variable so the settings UI can read it via the routing
 * status API without touching the SpaceTraders API.
 */
export interface DriftUsageSnapshot {
  /** Timestamp (ms) when this snapshot was captured. */
  updatedAt: number;
  totalShipsInDrift: number;
  driftInTransit: number;
  driftIdle: number;
  totalShips: number;
  /** Symbols of every automated ship currently in DRIFT flight mode. */
  shipSymbols: string[];
}

declare global {
  var _lastDriftUsageSnapshot: DriftUsageSnapshot | null | undefined;
}

/**
 * Return the most recent DRIFT-usage snapshot recorded by the orchestrator.
 * Returns `null` if the orchestrator has not yet run a tick.
 */
export function getLastDriftUsageSnapshot(): DriftUsageSnapshot | null {
  return globalThis._lastDriftUsageSnapshot ?? null;
}

function buildDriftUsageSnapshot(ships: Ship[]): DriftUsageSnapshot {
  // Probes have no engines and never move after initial deployment, so they
  // are excluded from both the numerator and the denominator of the drift
  // usage metric.
  const eligible = ships.filter((s) => !isProbe(s));
  let driftInTransit = 0;
  let driftIdle = 0;
  const shipSymbols: string[] = [];

  for (const ship of eligible) {
    if (ship.nav.flightMode !== "DRIFT") continue;
    shipSymbols.push(ship.symbol);
    if (ship.nav.status === "IN_TRANSIT") driftInTransit++;
    else driftIdle++;
  }

  return {
    updatedAt: Date.now(),
    totalShipsInDrift: shipSymbols.length,
    driftInTransit,
    driftIdle,
    totalShips: eligible.length,
    shipSymbols,
  };
}

/**
 * Record + emit a per-tick metric counting how many automated ships are
 * currently in DRIFT flight mode. This is the primary canary we watch as
 * the unified planner rolls out — DRIFT count should trend to zero for
 * TRADE-eligible ships in systems with adequate fuel intel.
 *
 * Called once per orchestrator tick. Always records the snapshot; only
 * emits a log line when the count is non-zero (to avoid log spam once
 * the fleet is healthy).
 */
export function logDriftUsageMetric(ships: Ship[]): void {
  const snapshot = buildDriftUsageSnapshot(ships);
  globalThis._lastDriftUsageSnapshot = snapshot;

  if (snapshot.totalShipsInDrift === 0) return;

  logger.info("drift-usage metric", {
    totalShipsInDrift: snapshot.totalShipsInDrift,
    driftInTransit: snapshot.driftInTransit,
    driftIdle: snapshot.driftIdle,
    totalShips: snapshot.totalShips,
    driftPercent: ((snapshot.totalShipsInDrift / Math.max(1, snapshot.totalShips)) * 100).toFixed(1),
    shipSymbols: snapshot.shipSymbols,
  });
}
