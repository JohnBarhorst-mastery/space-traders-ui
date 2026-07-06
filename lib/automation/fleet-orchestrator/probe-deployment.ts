import "server-only";

import type { components } from "@/lib/api/types";
import type { AcquirePricingDataTaskMeta, TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getNearestShipyard } from "@/lib/automation/market-intelligence";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import {
  assignFleetTask,
  createFleetTask,
  failFleetTask,
  getFleetTask,
  getShipRoleRow,
  upsertShipRole,
} from "@/lib/db/fleet";
import {
  assignProbeToWaypoint,
  getAssignedProbeSymbolsInSystem,
  getAssignedWaypointsInSystem,
} from "@/lib/db/probe-assignments";
import { isProbe } from "@/lib/ship-capabilities";

import { createAndAssignScrapTask } from "./task-assigners";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

const logger = createAutomationLogger("probeDeployment");

// ─── Market priority scoring ──────────────────────────────────────────────────

/**
 * Score a market waypoint by total trade volume of its import/export goods.
 * Higher-volume markets provide more valuable price intelligence for route
 * planning, so they get probes assigned first.
 *
 * Returns 0 for waypoints with no market snapshot (e.g. shipyard-only
 * waypoints), which causes them to sort after all market waypoints.
 */
function scoreMarketForProbePriority(
  waypointSymbol: string,
  resetDate: Date
): number {
  const snap = getLatestMarketSnapshot(waypointSymbol, resetDate);
  if (!snap?.tradeGoods) return 0;

  return snap.tradeGoods.reduce(
    (sum: number, g: components["schemas"]["MarketTradeGood"]) =>
      sum + (Number(g.tradeVolume) || 0),
    0
  );
}

// ─── Coverage check ───────────────────────────────────────────────────────────

/**
 * Determine whether a probe target waypoint currently has active coverage.
 *
 * A waypoint is covered as soon as any probe has a row in `probe_assignments`
 * pointing to it. Staleness / re-scan logic is intentionally omitted here;
 * if needed it can be added as a separate "reassign stale probe" step.
 */
function isWaypointCovered(
  wp: Waypoint,
  assignedWaypoints: Set<string>
): boolean {
  return assignedWaypoints.has(wp.symbol);
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Assign undeployed SHIP_PROBE ships to uncovered waypoints.
 *
 * **Primary targets** — MARKETPLACE waypoints: provide market price snapshots
 * used by the trade-route scoring system. Assigned first, ordered by total
 * trade volume (highest first).
 *
 * **Secondary targets** — SHIPYARD-only waypoints (SHIPYARD trait but no
 * MARKETPLACE): keep shipyard pricing data fresh so the COMMAND ship never
 * needs to interrupt trading to gather shipyard intel. Assigned only after
 * all market waypoints have coverage.
 *
 * A waypoint is considered "covered" when a probe is assigned to it in the
 * `probe_assignments` table. Staleness re-check is handled separately.
 */
export function deployProbesWithWaypoints(params: {
  ctx: TickContext;
  ships: Ship[];
  waypoints: Waypoint[];
  systemSymbol: string;
}): void {
  const { ctx, ships, waypoints, systemSymbol } = params;

  const probesInSystem = ships.filter(
    (ship) => isProbe(ship) && ship.nav.systemSymbol === systemSymbol
  );
  if (probesInSystem.length === 0) return;

  const assignedProbeSymbols = getAssignedProbeSymbolsInSystem(systemSymbol);
  const unassignedProbes = probesInSystem.filter((ship) => {
    // Skip probes that already have a probe_assignments row — they are
    // permanently stationed and should not be reassigned here.
    if (assignedProbeSymbols.has(ship.symbol)) return false;

    const roleRow = getShipRoleRow(ship.symbol);

    // Idle probes are always eligible.
    if (roleRow?.currentTaskId == null) return true;

    // Probes running a roving ACQUIRE_PRICING_DATA task without a permanent
    // assignment (e.g. from the old fan-out logic or a reset) are eligible
    // for reassignment to a fixed waypoint sentinel.
    const task = getFleetTask(roleRow.currentTaskId);
    return task?.type === "ACQUIRE_PRICING_DATA";
  });
  if (unassignedProbes.length === 0) return;

  // Primary targets: MARKETPLACE waypoints (trade route scoring).
  const marketWaypoints = waypoints.filter((wp) =>
    wp.traits.some((t) => t.symbol === "MARKETPLACE")
  );

  // Secondary targets: SHIPYARD-only waypoints (ship purchase intel).
  // These receive probes only after all markets are covered, ensuring the
  // COMMAND ship always has fresh shipyard pricing without interrupting trades.
  const shipyardOnlyWaypoints = waypoints.filter(
    (wp) =>
      wp.traits.some((t) => t.symbol === "SHIPYARD") &&
      !wp.traits.some((t) => t.symbol === "MARKETPLACE")
  );

  // Combined target list: markets first, then shipyard-only.
  const allProbeTargets = [...marketWaypoints, ...shipyardOnlyWaypoints];
  if (allProbeTargets.length === 0) return;

  const assignedWaypoints = getAssignedWaypointsInSystem(systemSymbol);
  const uncoveredTargets = allProbeTargets
    .filter((wp) => !isWaypointCovered(wp, assignedWaypoints))
    .sort((a, b) => {
      // scoreMarketForProbePriority returns 0 for shipyard-only waypoints,
      // so they naturally sort after all market waypoints.
      const scoreA = scoreMarketForProbePriority(a.symbol, ctx.resetDate);
      const scoreB = scoreMarketForProbePriority(b.symbol, ctx.resetDate);
      return scoreB - scoreA;
    });

  if (uncoveredTargets.length === 0) {
    logger.info("All probe targets have coverage", { systemSymbol });
    dispatchExcessProbesScrapping({ probes: unassignedProbes, waypoints, systemSymbol });
    return;
  }

  const isShipyardOnly = (wp: Waypoint) =>
    wp.traits.some((t) => t.symbol === "SHIPYARD") &&
    !wp.traits.some((t) => t.symbol === "MARKETPLACE");

  logger.info("Deploying probes to uncovered targets", {
    systemSymbol,
    unassignedProbeCount: unassignedProbes.length,
    uncoveredMarketCount: uncoveredTargets.filter((wp) => !isShipyardOnly(wp)).length,
    uncoveredShipyardCount: uncoveredTargets.filter(isShipyardOnly).length,
  });

  for (let i = 0; i < unassignedProbes.length && i < uncoveredTargets.length; i++) {
    const probe = unassignedProbes[i];
    const targetWaypoint = uncoveredTargets[i];

    // If the probe was on a roving ACQUIRE_PRICING_DATA task (no permanent
    // assignment), fail that task before creating the sentinel so it doesn't
    // continue executing in the background.
    const existingRoleRow = getShipRoleRow(probe.symbol);
    if (existingRoleRow?.currentTaskId != null) {
      failFleetTask(existingRoleRow.currentTaskId);
      logger.info("Preempted roving intel task to station probe", {
        probeSymbol: probe.symbol,
        previousTaskId: existingRoleRow.currentTaskId,
        targetWaypoint: targetWaypoint.symbol,
      });
    }

    // Write probe_assignments row
    assignProbeToWaypoint({
      probeSymbol: probe.symbol,
      waypointSymbol: targetWaypoint.symbol,
      systemSymbol,
    });

    // Assign ACQUIRE_PRICING_DATA task with 1-waypoint looping route
    const intelMeta: AcquirePricingDataTaskMeta = {
      route: [
        {
          waypointSymbol: targetWaypoint.symbol,
          hasMarket: targetWaypoint.traits.some((t) => t.symbol === "MARKETPLACE"),
          hasShipyard: targetWaypoint.traits.some((t) => t.symbol === "SHIPYARD"),
        },
      ],
      routeIndex: 0,
      // No singlePass — this loops forever as a sentinel
    };

    const intelTask = createFleetTask({
      type: "ACQUIRE_PRICING_DATA",
      metadata: intelMeta,
    });

    assignFleetTask(intelTask.id, probe.symbol);

    const roleRow = getShipRoleRow(probe.symbol);
    upsertShipRole(probe.symbol, {
      role: "SCOUT",
      currentTaskId: intelTask.id,
      automationEnabled: roleRow?.automationEnabled ?? true,
    });

    logger.info("Assigned probe sentinel", {
      probeSymbol: probe.symbol,
      targetWaypoint: targetWaypoint.symbol,
      hasMarket: intelMeta.route[0].hasMarket,
      hasShipyard: intelMeta.route[0].hasShipyard,
      taskId: intelTask.id,
    });
  }

  // Any probes beyond the number of uncovered targets are excess (purchased due
  // to tick-ordering lag). Send them to be scrapped so they don't sit idle.
  const assignedCount = Math.min(unassignedProbes.length, uncoveredTargets.length);
  const excessProbes = unassignedProbes.slice(assignedCount);
  if (excessProbes.length > 0) {
    dispatchExcessProbesScrapping({ probes: excessProbes, waypoints, systemSymbol });
  }
}

// ─── Excess probe cleanup ─────────────────────────────────────────────────────

/**
 * Send excess probes (those with no uncovered waypoint to cover) to the
 * nearest shipyard to be scrapped. This recovers credits and keeps the fleet
 * clean after the tick-ordering over-purchase bug produces one extra probe.
 */
function dispatchExcessProbesScrapping(params: {
  probes: Ship[];
  waypoints: Waypoint[];
  systemSymbol: string;
}): void {
  const { probes, waypoints, systemSymbol } = params;
  if (probes.length === 0) return;

  for (const probe of probes) {
    const shipX = probe.nav.route.destination.x;
    const shipY = probe.nav.route.destination.y;
    const shipyard = getNearestShipyard(waypoints, shipX, shipY);

    if (!shipyard) {
      logger.warn("No shipyard found in system; excess probe will remain idle", {
        probeSymbol: probe.symbol,
        systemSymbol,
      });
      continue;
    }

    createAndAssignScrapTask(probe, shipyard.symbol);

    logger.info("Dispatching excess probe for scrapping", {
      probeSymbol: probe.symbol,
      systemSymbol,
      targetShipyard: shipyard.symbol,
    });
  }
}
