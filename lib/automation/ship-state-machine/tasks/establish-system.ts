import "server-only";

import type { components } from "@/lib/api/types";
import type {
  EstablishSystemTaskMeta,
  EstablishSystemStep,
  FleetTask,
  TickContext,
  TickResult,
  AcquirePricingDataTaskMeta,
} from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getSystemWaypoints } from "@/lib/api/queries/systems";
import { getMarketSnapshotAge } from "@/lib/db/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  createFleetTask,
  assignFleetTask,
  updateFleetTaskMetadata,
  upsertShipRole,
  enableAutomation,
} from "@/lib/db/fleet";
import {
  markSystemEstablishing,
  markSystemEstablished,
  markSystemUninhabitable,
} from "@/lib/db/established-systems";
import { updateSettings } from "@/lib/settings";
import { SYSTEM_OVERRIDE_DEFAULTS } from "@/lib/settings/sections/system-override";
import {
  findUsableJumpGate,
  checkAntimatterAtGate,
  getJumpGateConnections,
  systemSymbolFromWaypoint,
} from "@/lib/automation/expansion/jump-helpers";
import {
  evaluateSystemViability,
  canStopExploring,
  pickBestShipyard,
  sortByDistance,
} from "@/lib/automation/expansion/system-viability";
import { createApiClient } from "@/lib/api/client";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { upsertCachedWaypoint } from "@/lib/db/waypoints";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

const logger = createAutomationLogger("establishSystem");

// ─── Constants ────────────────────────────────────────────────────────────────

/** Max ms to wait for probe market coverage before proceeding anyway. */
const DEFAULT_COVERAGE_TIMEOUT_MS = 20 * 60 * 1000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function advance(
  taskId: number,
  meta: EstablishSystemTaskMeta,
  step: EstablishSystemStep,
  patch?: Partial<EstablishSystemTaskMeta>
): "continue" {
  updateFleetTaskMetadata(taskId, { ...meta, ...patch, step, routeState: undefined });
  return "continue";
}

function persist(
  taskId: number,
  meta: EstablishSystemTaskMeta,
  patch?: Partial<EstablishSystemTaskMeta>
): "continue" {
  updateFleetTaskMetadata(taskId, { ...meta, ...patch });
  return "continue";
}

// ─── Main tick ────────────────────────────────────────────────────────────────

/**
 * Tick handler for the ESTABLISH_SYSTEM task.
 *
 * One action per tick — returns "continue" after each step, "complete" when
 * the system is established, or "failed" on unrecoverable errors.
 *
 * State machine overview:
 *   NAVIGATE_TO_GATE → CHECK_ANTIMATTER → ORBIT_GATE → JUMP → WAIT_COOLDOWN
 *   → FETCH_WAYPOINTS → EXPLORE_AND_CHART → NAVIGATE_TO_SHIPYARD
 *   → BUY_PROBES → DEPLOY_PROBES → WAIT_FOR_COVERAGE
 *   → BUY_TRADERS → COMPLETE
 *
 * On viability failure: UNINHABITABLE (task fails gracefully)
 */
export async function tickEstablishSystem(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as EstablishSystemTaskMeta;
  const { symbol: shipSymbol } = ship;
  const client = createApiClient(ctx.token);

  logger.info("ESTABLISH_SYSTEM tick", {
    shipSymbol,
    step: meta.step,
    targetSystem: meta.targetSystem,
  });

  switch (meta.step) {

    // ── NAVIGATE_TO_GATE ──────────────────────────────────────────────────────
    case "NAVIGATE_TO_GATE": {
      // Find the jump gate in the current (origin) system
      const originWaypoints =
        getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate) ?? [];
      const gate = findUsableJumpGate(originWaypoints);

      if (!gate) {
        logger.warn("No usable jump gate in origin system", { shipSymbol, system: ship.nav.systemSymbol });
        return { status: "failed", reason: "no usable jump gate in origin system" };
      }

      if (ship.nav.waypointSymbol === gate.symbol) {
        return advance(task.id, meta, "CHECK_ANTIMATTER", { originGateSymbol: gate.symbol });
      }

      const routeStep = await executeTaskRouteStep({
        ship,
        client,
        ctx,
        taskId: task.id,
        meta,
        destinationWaypoint: gate.symbol,
        taskLabel: "ESTABLISH_SYSTEM:NAVIGATE_TO_GATE",
      });
      if (routeStep === "arrived") {
        return advance(task.id, meta, "CHECK_ANTIMATTER", { originGateSymbol: gate.symbol });
      }
      return routeStep;
    }

    // ── CHECK_ANTIMATTER ──────────────────────────────────────────────────────
    case "CHECK_ANTIMATTER": {
      const gateSymbol = meta.originGateSymbol ?? ship.nav.waypointSymbol;
      const available = checkAntimatterAtGate(gateSymbol, ctx.resetDate);

      if (!available) {
        // No snapshot or ANTIMATTER not in snapshot — log and try anyway.
        // The jump API will fail with a clear error if ANTIMATTER isn't stocked.
        // Don't abort here: snapshot may be stale or the market stocks it but
        // the probe hasn't scanned yet.
        logger.warn("ANTIMATTER not confirmed at gate market — attempting jump anyway", {
          shipSymbol,
          gateSymbol,
        });
      }

      // Fetch the connection list to pick the target gate
      const connections = await getJumpGateConnections(
        ctx.token,
        ship.nav.systemSymbol,
        gateSymbol
      );

      if (connections.length === 0) {
        return {
          status: "failed",
          reason: `jump gate ${gateSymbol} has no connections`,
          failureKeyHint: "NO_CONNECTIONS",
        };
      }

      // Find the connection that leads to our target system
      const destGate = connections.find(
        (c) => systemSymbolFromWaypoint(c) === meta.targetSystem
      );

      if (!destGate) {
        return {
          status: "failed",
          reason: `gate ${gateSymbol} has no connection to ${meta.targetSystem}`,
          failureKeyHint: "NO_CONNECTION_TO_TARGET",
        };
      }

      return advance(task.id, meta, "ORBIT_GATE", {
        originGateSymbol: gateSymbol,
        destGateSymbol: destGate,
      });
    }

    // ── ORBIT_GATE ────────────────────────────────────────────────────────────
    case "ORBIT_GATE": {
      const gateSymbol = meta.originGateSymbol!;
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: gateSymbol,
        desiredStatus: "IN_ORBIT",
        taskLabel: "ESTABLISH_SYSTEM:ORBIT_GATE",
      });
      if (posture === "arrived") {
        return advance(task.id, meta, "JUMP");
      }
      return posture;
    }

    // ── JUMP ──────────────────────────────────────────────────────────────────
    case "JUMP": {
      const destGate = meta.destGateSymbol!;

      const { error } = await client.POST("/my/ships/{shipSymbol}/jump", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: destGate },
      });

      if (error) {
        return {
          status: "failed",
          reason: `jump failed: ${JSON.stringify(error)}`,
          failureKeyHint: "JUMP_FAILED",
        };
      }

      logger.info("Jumped to target system", {
        shipSymbol,
        targetSystem: meta.targetSystem,
        destGate,
      });

      // Mark the system as being established in the DB
      markSystemEstablishing(meta.targetSystem);

      return advance(task.id, meta, "WAIT_COOLDOWN");
    }

    // ── WAIT_COOLDOWN ─────────────────────────────────────────────────────────
    case "WAIT_COOLDOWN": {
      const remaining = ship.cooldown?.remainingSeconds ?? 0;
      if (remaining > 0) {
        logger.info("Waiting for jump cooldown", { shipSymbol, remainingSeconds: remaining });
        return "continue";
      }
      return advance(task.id, meta, "FETCH_WAYPOINTS");
    }

    // ── FETCH_WAYPOINTS ───────────────────────────────────────────────────────
    case "FETCH_WAYPOINTS": {
      // Trigger a full fetch + cache of all waypoints in the new system.
      // getSystemWaypoints checks the SQLite cache first and fetches from API on miss.
      const { data: waypoints } = await getSystemWaypoints(
        ctx.token,
        meta.targetSystem
      );

      if (waypoints.length === 0) {
        logger.warn("New system has no waypoints — marking uninhabitable", {
          shipSymbol,
          targetSystem: meta.targetSystem,
        });
        markSystemUninhabitable(meta.targetSystem);
        return advance(task.id, meta, "UNINHABITABLE");
      }

      // Build exploration order: sort by distance from arrival gate
      const arrivalWp = waypoints.find((wp) => wp.symbol === meta.destGateSymbol);
      const originX = arrivalWp?.x ?? ship.nav.route.destination.x;
      const originY = arrivalWp?.y ?? ship.nav.route.destination.y;

      // Start with all waypoints — EXPLORE_AND_CHART will skip already-charted ones
      const sortedSymbols = sortByDistance(waypoints, originX, originY).map(
        (wp) => wp.symbol
      );

      logger.info("Fetched waypoints for new system", {
        shipSymbol,
        targetSystem: meta.targetSystem,
        waypointCount: waypoints.length,
      });

      return advance(task.id, meta, "EXPLORE_AND_CHART", {
        waypointsToExplore: sortedSymbols,
        chartedWaypoints: [],
      });
    }

    // ── EXPLORE_AND_CHART ─────────────────────────────────────────────────────
    case "EXPLORE_AND_CHART": {
      const toExplore = meta.waypointsToExplore ?? [];
      const charted = meta.chartedWaypoints ?? [];

      // Check early-exit: have we already found SHIPYARD + MARKETPLACE?
      const allWaypoints =
        getCachedSystemWaypoints(meta.targetSystem, ctx.resetDate) ?? [];
      const chartedWpObjects = allWaypoints.filter((wp) =>
        charted.includes(wp.symbol)
      );
      if (canStopExploring(chartedWpObjects)) {
        const shipyard = pickBestShipyard(chartedWpObjects);
        logger.info("Exploration complete — found shipyard and market", {
          shipSymbol,
          targetSystem: meta.targetSystem,
          shipyardWaypoint: shipyard?.symbol,
        });
        markSystemEstablishing(meta.targetSystem, shipyard?.symbol);
        return advance(task.id, meta, "NAVIGATE_TO_SHIPYARD", {
          shipyardWaypoint: shipyard?.symbol,
          hasMarket: true,
        });
      }

      // Nothing left to explore
      if (toExplore.length === 0) {
        const viability = evaluateSystemViability(allWaypoints);
        if (!viability.viable) {
          logger.warn("System not viable after full exploration", {
            shipSymbol,
            targetSystem: meta.targetSystem,
            reason: viability.reason,
          });
          markSystemUninhabitable(meta.targetSystem);
          return advance(task.id, meta, "UNINHABITABLE");
        }
        // Viable but somehow didn't early-exit — proceed to shipyard
        const shipyard = pickBestShipyard(allWaypoints);
        return advance(task.id, meta, "NAVIGATE_TO_SHIPYARD", {
          shipyardWaypoint: shipyard?.symbol,
          hasMarket: true,
        });
      }

      // Navigate to the next waypoint in the exploration list
      const nextSymbol = toExplore[0];

      if (ship.nav.waypointSymbol !== nextSymbol) {
        const routeStep = await executeTaskRouteStep({
          ship,
          client,
          ctx,
          taskId: task.id,
          meta,
          destinationWaypoint: nextSymbol,
          taskLabel: "ESTABLISH_SYSTEM:EXPLORE",
        });
        if (routeStep !== "arrived") return routeStep;
      }

      // Arrived — ensure IN_ORBIT so we can chart
      if (ship.nav.status === "DOCKED") {
        const posture = await ensureShipStatusAtWaypoint({
          ship, client,
          targetWaypoint: nextSymbol,
          desiredStatus: "IN_ORBIT",
          taskLabel: "ESTABLISH_SYSTEM:EXPLORE",
        });
        if (posture !== "arrived") return posture;
      }

      // Chart if UNCHARTED
      const wpObj = allWaypoints.find((wp) => wp.symbol === nextSymbol);
      const isUncharted =
        wpObj?.traits.some((t) => t.symbol === "UNCHARTED") ?? true; // assume uncharted if not in cache

      if (isUncharted) {
        const { data, error } = await client.POST(
          "/my/ships/{shipSymbol}/chart",
          { params: { path: { shipSymbol } } }
        );

        if (!error) {
          const revealedWp = data.data.waypoint;
          upsertCachedWaypoint(revealedWp);

          const newCharted = [...charted, nextSymbol];
          const newToExplore = toExplore.slice(1);

          logger.info("Charted waypoint in new system", {
            shipSymbol,
            waypointSymbol: nextSymbol,
            hasMarket: revealedWp.traits.some((t) => t.symbol === "MARKETPLACE"),
            hasShipyard: revealedWp.traits.some((t) => t.symbol === "SHIPYARD"),
            creditsEarned: data.data.transaction.totalPrice,
            remaining: newToExplore.length,
          });

          return persist(task.id, meta, {
            chartedWaypoints: newCharted,
            waypointsToExplore: newToExplore,
            routeState: undefined,
          });
        }
        // Chart failed — skip this waypoint and try the next
        logger.warn("Chart failed, skipping waypoint", { shipSymbol, waypointSymbol: nextSymbol });
      } else {
        // Already charted — count as explored
        charted.push(nextSymbol);
      }

      return persist(task.id, meta, {
        chartedWaypoints: charted,
        waypointsToExplore: toExplore.slice(1),
        routeState: undefined,
      });
    }

    // ── UNINHABITABLE ─────────────────────────────────────────────────────────
    case "UNINHABITABLE": {
      logger.warn("System is uninhabitable — no shipyard or market found", {
        shipSymbol,
        targetSystem: meta.targetSystem,
      });
      // Task completes so orchestrator can try the next system
      return "complete";
    }

    // ── NAVIGATE_TO_SHIPYARD ──────────────────────────────────────────────────
    case "NAVIGATE_TO_SHIPYARD": {
      const shipyardWp = meta.shipyardWaypoint;
      if (!shipyardWp) {
        return { status: "failed", reason: "no shipyard waypoint in task metadata" };
      }

      if (ship.nav.waypointSymbol === shipyardWp) {
        return advance(task.id, meta, "BUY_PROBES");
      }

      const routeStep = await executeTaskRouteStep({
        ship,
        client,
        ctx,
        taskId: task.id,
        meta,
        destinationWaypoint: shipyardWp,
        taskLabel: "ESTABLISH_SYSTEM:NAVIGATE_TO_SHIPYARD",
      });
      if (routeStep === "arrived") {
        return advance(task.id, meta, "BUY_PROBES");
      }
      return routeStep;
    }

    // ── BUY_PROBES ────────────────────────────────────────────────────────────
    case "BUY_PROBES": {
      // Dock at shipyard
      if (ship.nav.status !== "DOCKED") {
        const posture = await ensureShipStatusAtWaypoint({
          ship, client,
          targetWaypoint: meta.shipyardWaypoint!,
          desiredStatus: "DOCKED",
          taskLabel: "ESTABLISH_SYSTEM:BUY_PROBES",
        });
        if (posture !== "arrived") return posture;
      }

      // Determine how many probes to buy
      const systemWaypoints =
        getCachedSystemWaypoints(meta.targetSystem, ctx.resetDate) ?? [];
      const probeTargets = systemWaypoints.filter((wp) =>
        wp.traits.some(
          (t) => t.symbol === "MARKETPLACE" || t.symbol === "SHIPYARD"
        )
      );
      const probeCountSetting = ctx.settings.expansion.probeCount;
      const targetProbeCount =
        probeCountSetting === "all"
          ? probeTargets.length
          : probeCountSetting;

      const purchasedProbes: string[] = [];

      for (let i = 0; i < targetProbeCount; i++) {
        const { data, error } = await client.POST("/my/ships", {
          body: {
            shipType: "SHIP_PROBE",
            waypointSymbol: meta.shipyardWaypoint!,
          },
        });

        if (error) {
          logger.warn("Failed to buy probe", {
            shipSymbol,
            index: i,
            error: JSON.stringify(error),
          });
          break; // Buy as many as we can; proceed with what we have
        }

        const newShip = data.data.ship;
        purchasedProbes.push(newShip.symbol);

        // Enable automation for the new probe
        enableAutomation(newShip.symbol);

        logger.info("Purchased probe", {
          shipSymbol,
          newShipSymbol: newShip.symbol,
          targetSystem: meta.targetSystem,
          probeIndex: i + 1,
          totalTarget: targetProbeCount,
        });

        // Rate limit: avoid buying multiple ships in a single tick
        break;
      }

      if (purchasedProbes.length === 0 && (meta.purchasedProbes?.length ?? 0) === 0) {
        // Can't buy any probes — proceed without them (trade routes will be sparse)
        logger.warn("Could not purchase any probes — proceeding without probe coverage", {
          shipSymbol, targetSystem: meta.targetSystem,
        });
        return advance(task.id, meta, "BUY_TRADERS");
      }

      const allProbes = [...(meta.purchasedProbes ?? []), ...purchasedProbes];
      const donebuying =
        probeCountSetting === "all"
          ? allProbes.length >= probeTargets.length
          : allProbes.length >= probeCountSetting;

      if (donebuying) {
        return advance(task.id, meta, "DEPLOY_PROBES", { purchasedProbes: allProbes });
      }

      // Need more probes — come back next tick for the next purchase
      return persist(task.id, meta, { purchasedProbes: allProbes });
    }

    // ── DEPLOY_PROBES ─────────────────────────────────────────────────────────
    case "DEPLOY_PROBES": {
      // Assign ACQUIRE_PRICING_DATA tasks to purchased probes.
      // The probes will chart-on-arrival in the new system automatically.
      const probes = meta.purchasedProbes ?? [];
      const systemWaypoints =
        getCachedSystemWaypoints(meta.targetSystem, ctx.resetDate) ?? [];
      const probeTargets = systemWaypoints.filter((wp) =>
        wp.traits.some(
          (t) => t.symbol === "MARKETPLACE" || t.symbol === "SHIPYARD"
        )
      );

      for (let i = 0; i < probes.length && i < probeTargets.length; i++) {
        const probeSymbol = probes[i];
        const targetWp = probeTargets[i];

        const intelMeta: AcquirePricingDataTaskMeta = {
          route: [
            {
              waypointSymbol: targetWp.symbol,
              hasMarket: targetWp.traits.some((t) => t.symbol === "MARKETPLACE"),
              hasShipyard: targetWp.traits.some((t) => t.symbol === "SHIPYARD"),
            },
          ],
          routeIndex: 0,
        };

        const intelTask = createFleetTask({
          type: "ACQUIRE_PRICING_DATA",
          metadata: intelMeta,
        });
        assignFleetTask(intelTask.id, probeSymbol);
        upsertShipRole(probeSymbol, { role: "SCOUT", currentTaskId: intelTask.id });

        logger.info("Deployed probe to waypoint", {
          shipSymbol,
          probeSymbol,
          targetWaypoint: targetWp.symbol,
          targetSystem: meta.targetSystem,
        });
      }

      return advance(task.id, meta, "WAIT_FOR_COVERAGE", {
        coverageWaitStartMs: Date.now(),
      });
    }

    // ── WAIT_FOR_COVERAGE ─────────────────────────────────────────────────────
    case "WAIT_FOR_COVERAGE": {
      const systemWaypoints =
        getCachedSystemWaypoints(meta.targetSystem, ctx.resetDate) ?? [];
      const marketWaypoints = systemWaypoints.filter((wp) =>
        wp.traits.some((t) => t.symbol === "MARKETPLACE")
      );

      const maxAgeMs = 2 * 60 * 60 * 1000; // 2 hours
      const covered = marketWaypoints.filter((wp) => {
        const age = getMarketSnapshotAge(wp.symbol, ctx.resetDate);
        return age < maxAgeMs;
      });

      const allCovered = covered.length >= marketWaypoints.length && marketWaypoints.length > 0;

      const timeoutMs =
        (ctx.settings.expansion.coverageTimeoutMinutes ?? 20) * 60 * 1000;
      const elapsed = Date.now() - (meta.coverageWaitStartMs ?? Date.now());
      const timedOut = elapsed >= timeoutMs;

      if (allCovered || timedOut) {
        if (timedOut && !allCovered) {
          logger.warn("Coverage wait timed out — proceeding with partial coverage", {
            shipSymbol,
            targetSystem: meta.targetSystem,
            coveredMarkets: covered.length,
            totalMarkets: marketWaypoints.length,
          });
        }
        return advance(task.id, meta, "BUY_TRADERS");
      }

      logger.info("Waiting for probe market coverage", {
        shipSymbol,
        targetSystem: meta.targetSystem,
        coveredMarkets: covered.length,
        totalMarkets: marketWaypoints.length,
        elapsedMs: elapsed,
      });
      return "continue";
    }

    // ── BUY_TRADERS ───────────────────────────────────────────────────────────
    case "BUY_TRADERS": {
      if (ship.nav.status !== "DOCKED") {
        const posture = await ensureShipStatusAtWaypoint({
          ship, client,
          targetWaypoint: meta.shipyardWaypoint!,
          desiredStatus: "DOCKED",
          taskLabel: "ESTABLISH_SYSTEM:BUY_TRADERS",
        });
        if (posture !== "arrived") return posture;
      }

      const targetTraderCount = ctx.settings.expansion.tradeShipCount;
      const traderShipType = ctx.settings.expansion.tradeShipType;
      const purchasedTraders = meta.purchasedTraders ?? [];

      if (purchasedTraders.length >= targetTraderCount) {
        return advance(task.id, meta, "COMPLETE");
      }

      const { data, error } = await client.POST("/my/ships", {
        body: {
          shipType: traderShipType as components["schemas"]["ShipType"],
          waypointSymbol: meta.shipyardWaypoint!,
        },
      });

      if (error) {
        logger.warn("Failed to buy trader", {
          shipSymbol,
          traderIndex: purchasedTraders.length,
          traderShipType,
          error: JSON.stringify(error),
        });
        // Proceed with what we have
        return advance(task.id, meta, "COMPLETE", {
          purchasedTraders: purchasedTraders,
        });
      }

      const newShip = data.data.ship;
      enableAutomation(newShip.symbol);
      upsertShipRole(newShip.symbol, { role: "TRADER" });

      logger.info("Purchased trader in new system", {
        shipSymbol,
        newShipSymbol: newShip.symbol,
        targetSystem: meta.targetSystem,
        traderIndex: purchasedTraders.length + 1,
        totalTarget: targetTraderCount,
      });

      const updatedTraders = [...purchasedTraders, newShip.symbol];
      if (updatedTraders.length >= targetTraderCount) {
        return advance(task.id, meta, "COMPLETE", { purchasedTraders: updatedTraders });
      }
      // Need more traders — persist and come back next tick
      return persist(task.id, meta, { purchasedTraders: updatedTraders });
    }

    // ── COMPLETE ──────────────────────────────────────────────────────────────
    case "COMPLETE": {
      const probeCount = meta.purchasedProbes?.length ?? 0;
      const traderCount = meta.purchasedTraders?.length ?? 0;

      // Mark in DB
      markSystemEstablished(
        meta.targetSystem,
        meta.shipyardWaypoint ?? "",
        probeCount,
        traderCount
      );

      // Apply sensible per-system overrides: trade-only, capped fleet
      const overrides = {
        ...SYSTEM_OVERRIDE_DEFAULTS,
        fleetCap: traderCount + probeCount + 2,
        maxTraderShips: traderCount,
        probeCount: probeCount,
        traderTeamsEnabled: true,
        minerTeamsEnabled: false,
        purchasePriority: [
          { shipType: ctx.settings.expansion.tradeShipType, count: traderCount },
        ],
      };
      updateSettings({
        systemOverrides: {
          [meta.targetSystem]: overrides,
        },
      });

      logger.info("System established successfully", {
        shipSymbol,
        targetSystem: meta.targetSystem,
        probeCount,
        traderCount,
        shipyardWaypoint: meta.shipyardWaypoint,
      });

      return "complete";
    }

    default:
      logger.warn("Unknown ESTABLISH_SYSTEM step", { shipSymbol, step: meta.step });
      return "continue";
  }
}
