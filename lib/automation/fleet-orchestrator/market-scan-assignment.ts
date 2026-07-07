import type { TickContext, ShipRole } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  assignFleetTask,
  createFleetTask,
  getShipRoleRow,
  upsertShipRole,
} from "@/lib/db/fleet";
import { getProbeAssignmentsInSystem } from "@/lib/db/probe-assignments";
import { getLatestMarketSnapshotsForWaypoints } from "@/lib/db/market";

import { buildPricingDataTargets } from "@/lib/automation/fleet-orchestrator/pricing-route";
import type { Ship, Waypoint } from "@/lib/automation/fleet-orchestrator/types";
import type { AcquirePricingDataTaskMeta } from "@/lib/automation/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

// Roles that can be repurposed as market scanners when no primary work is available.
// COMMAND ships can do a pricing circuit between purchases (early game, before full
// probe coverage). BEACON ships are excluded — they have their own sentinel path.
const ASSIGNABLE_MARKET_SCAN_ROLES: ShipRole[] = ["COMMAND"];

/**
 * Market data age at which route confidence reaches zero.
 *
 * Must match CONFIDENCE_FADE_MS in trade-route-policy.ts and circuit-planner.ts.
 * When all probe-covered markets are fresher than this threshold, there is no
 * benefit to sending a non-beacon ship on an additional full-system scan circuit.
 */
const CONFIDENCE_FADE_MS = 30 * 60 * 1000; // 30 minutes

interface AssignMarketScanTaskParams {
  ctx: TickContext;
  ship: Ship;
  roleHint?: string;
}

/**
 * Check whether all probe-covered market/shipyard waypoints in a system have
 * market snapshots fresh enough for trade route scoring (< CONFIDENCE_FADE_MS).
 *
 * Returns true only when:
 *   1. There is at least one probe assignment in the system, AND
 *   2. Every probe-covered waypoint has a post-reset snapshot younger than
 *      CONFIDENCE_FADE_MS.
 *
 * If any covered waypoint is stale (or uncovered), returns false — the caller
 * may want to send a ship to refresh pricing data.
 */
function allProbeCoveredMarketsAreFresh(
  systemSymbol: string,
  waypoints: Waypoint[],
  resetDate: Date
): boolean {
  const assignments = getProbeAssignmentsInSystem(systemSymbol);
  if (assignments.length === 0) return false;

  // Only check waypoints that have probe assignments — uncovered waypoints are
  // the probe-deployment system's concern, not the market-scan fallback's.
  const coveredSymbols = assignments.map((a) => a.waypointSymbol);

  const snapshots = getLatestMarketSnapshotsForWaypoints(coveredSymbols, resetDate);
  const now = Date.now();

  for (const symbol of coveredSymbols) {
    const snap = snapshots.get(symbol);
    if (!snap) return false; // No snapshot at all
    if (now - snap.snapshotAt > CONFIDENCE_FADE_MS) return false; // Too old
  }

  return true;
}

/**
 * Assign an ACQUIRE_PRICING_DATA task covering the full system route to a
 * non-beacon ship that is idle and has no better work to do.
 *
 * This is a last-resort fallback for ships like TRADERS with no current
 * assignment, or stranded haulers that need repositioning via a pricing circuit.
 *
 * BEACON ships are handled exclusively by the beacon sentinel path in
 * assignIdleShips — they are permanently stationed one-per-waypoint and
 * must never enter this function.
 *
 * Staleness guard: if all probe-covered markets already have fresh data
 * (younger than CONFIDENCE_FADE_MS), this function returns false and the
 * ship stays idle. This prevents redundant scan tours when probes are healthy.
 *
 * Returns true if a task was assigned, false if the route was empty or
 * all market data is already fresh.
 */
export async function assignMarketScanTask({
  ctx,
  ship,
  roleHint,
}: AssignMarketScanTaskParams): Promise<boolean> {
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate) ?? [];
  const route = buildPricingDataTargets(waypoints);

  if (route.length === 0) return false;

  // Staleness guard: skip the scan tour when probe coverage is healthy.
  // COMMAND ships bypass this guard so they can still collect shipyard intel
  // early-game before probes are deployed.
  const isCommand = roleHint === "COMMAND";
  if (!isCommand && allProbeCoveredMarketsAreFresh(ship.nav.systemSymbol, waypoints, ctx.resetDate)) {
    orchestratorLogger.info("Skipping market scan — all probe-covered markets are fresh", {
      shipSymbol: ship.symbol,
      systemSymbol: ship.nav.systemSymbol,
    });
    return false;
  }

  const meta: AcquirePricingDataTaskMeta = {
    route,
    routeIndex: 0,
    // Non-beacon ships get a single-pass scan so they complete the circuit and
    // become available for TRADE assignment on the next tick. Without this,
    // the task loops forever and the ship can never be re-evaluated for trading.
    singlePass: true,
  };
  const task = createFleetTask({
    type: "ACQUIRE_PRICING_DATA",
    metadata: meta,
  });
  assignFleetTask(task.id, ship.symbol);

  const role = ASSIGNABLE_MARKET_SCAN_ROLES.includes(roleHint as ShipRole)
    ? (roleHint as ShipRole)
    : "IDLE";

  upsertShipRole(ship.symbol, {
    role,
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned ACQUIRE_PRICING_DATA market scan task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "ACQUIRE_PRICING_DATA",
    routeWaypoints: route.length,
  });
  return true;
}
