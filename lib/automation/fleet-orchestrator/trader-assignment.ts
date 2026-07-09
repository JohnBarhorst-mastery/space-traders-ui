import "server-only";

import type { components } from "@/lib/api/types";
import type { TradeTaskMeta, TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  rankTradeRoutes,
  enrichRouteWithSupplementals,
  type EnrichedTradeRoute,
} from "@/lib/automation/tasks/trade-route-policy";
import { planTradingCircuit } from "@/lib/automation/tasks/circuit-planner";
import {
  buildSystemGraph,
  type SystemGraph,
} from "@/lib/automation/routing";
import {
  assignFleetTask,
  assignTaskToShip,
  createFleetTask,
  getShipRoleRow,
} from "@/lib/db/fleet";
import { isTraderEligible } from "@/lib/ship-capabilities";

type Ship = components["schemas"]["Ship"];
type Waypoint = components["schemas"]["Waypoint"];

const logger = createAutomationLogger("traderAssignment");

// ─── Active route tracking ────────────────────────────────────────────────────

/**
 * Build a set of active route keys from existing in-progress TRADE tasks.
 *
 * A route key is: "buyWaypoint|sellWaypoint|tradeSymbol" for the primary good
 * in the first BUY action of a TRADE task's legs.
 *
 * Used to enforce one-ship-per-route exclusivity.
 */
function buildActiveRouteKeys(
  activeTradeTasks: Array<{ metadata: string }>
): Set<string> {
  const keys = new Set<string>();
  for (const task of activeTradeTasks) {
    try {
      const meta = JSON.parse(task.metadata) as TradeTaskMeta;
      if (!Array.isArray(meta.legs) || meta.legs.length === 0) continue;

      // Find primary buy action in the first leg
      const buyLeg = meta.legs[0];
      const primaryBuy = buyLeg?.actions.find(
        (a) => a.action === "BUY" && a.isPrimary
      );
      if (!primaryBuy) continue;

      // Find primary sell action — in the last leg or any leg after buy
      let sellWaypoint: string | null = null;
      for (let i = 1; i < meta.legs.length; i++) {
        const primarySell = meta.legs[i].actions.find(
          (a) => a.action === "SELL" && a.isPrimary
        );
        if (primarySell) {
          sellWaypoint = meta.legs[i].waypointSymbol;
          break;
        }
      }
      if (!sellWaypoint) continue;

      keys.add(
        `${buyLeg.waypointSymbol}|${sellWaypoint}|${primaryBuy.tradeSymbol}`
      );
    } catch {
      // Malformed metadata — skip
    }
  }
  return keys;
}

// ─── Cost estimation ──────────────────────────────────────────────────────────

/**
 * Estimate the total credits needed to fund the BUY actions in a planned route.
 * Sums `units × expectedPrice` for every BUY action across all legs.
 * Used at assignment time to avoid scheduling more simultaneous purchases
 * than the available credit budget can support.
 */
function estimatePurchaseCost(enriched: EnrichedTradeRoute): number {
  let total = 0;
  for (const leg of enriched.legs) {
    for (const action of leg.actions) {
      if (action.action === "BUY") {
        total += action.units * action.expectedPrice;
      }
    }
  }
  return total;
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Assign TRADE tasks to idle TRADER-eligible ships.
 *
 * Called once per orchestrator tick. For each ship eligible to trade that
 * currently has no active task, this function:
 *   1. Determines whether the ship qualifies for circuit trade mode.
 *      - Circuit mode: ships with cargo ≥ circuitModeCargoThreshold receive
 *        a multi-stop route (buy → sell & rebuy → sell ...) from the circuit
 *        planner. Falls back to simple routing if no circuit is found.
 *   2. (Fallback) Ranks all viable trade routes in the system (accounting for
 *      existing active routes to enforce exclusivity).
 *   3. Picks the top-scoring route and enriches it with supplemental cargo fills.
 *   4. Creates and assigns a TRADE task.
 *
 * The COMMAND ship is included as a trader when it has no higher-priority
 * task pending (purchase, pricing data, etc.).
 */
export async function assignTradeRoutes(params: {
  ctx: TickContext;
  ships: Ship[];
  waypoints: Waypoint[];
  systemSymbol: string;
  idleTraderShips: Ship[];
  activeTradeTasks: Array<{ metadata: string }>;
  /**
   * Mutable credit budget shared across all system assignments in a single tick.
   * `remaining` starts at `(currentCredits - tradeCreditFloor)` and is decremented
   * by each route's estimated purchase cost before the task is created. Ships are
   * skipped when the remaining budget can't cover their estimated purchase cost,
   * preventing more simultaneous BUYs than available capital can support.
   */
  creditBudget: { remaining: number };
}): Promise<void> {
  const {
    ctx,
    waypoints,
    idleTraderShips,
    activeTradeTasks,
    creditBudget,
  } = params;

  if (idleTraderShips.length === 0) return;
  if (!ctx.settings.fleet.traderTeamsEnabled) return;
  if (ctx.settings.trading.maxTraderShips <= 0) return;

  const activeRouteKeys = buildActiveRouteKeys(activeTradeTasks);

  // Build the system graph once per tick. rankTradeRoutes is called per
  // ship; sharing the graph avoids repeated fuel-source classification on
  // every call.
  //
  // We pass the graph-carrying system symbol from the first ship's
  // location — assignTradeRoutes only iterates ships in a single system per
  // invocation (the orchestrator groups by system upstream).
  const systemSymbol = params.systemSymbol;
  const systemGraph: SystemGraph = buildSystemGraph({
    systemSymbol,
    waypoints,
    resetDate: ctx.resetDate,
  });

  for (const [shipIndex, ship] of idleTraderShips.entries()) {
    // Cooperative yield to the Node event loop between ships. `rankTradeRoutes`
    // is expensive (~784 planner calls per invocation in a 28-market system);
    // ranking many idle ships back-to-back in a single tick — e.g. after a
    // full-fleet rescue — can pin the CPU for minutes and starve incoming UI
    // requests. See `.opencode/plans/route-planner-refactor.md`.
    //
    // The first iteration doesn't yield (it already runs post-tick-boundary).
    if (shipIndex > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    // The COMMAND ship may carry a mining laser from early-game but should
    // still trade as its fallback. Weaponry check is bypassed for COMMAND.
    const isCommandShip = getShipRoleRow(ship.symbol)?.role === "COMMAND";
    if (!isTraderEligible(ship, { ignoreWeaponry: isCommandShip })) continue;

    // ── Attempt circuit planning for large ships ─────────────────────────
    const useCircuit =
      ctx.settings.trading.circuitModeEnabled &&
      ship.cargo.capacity >= ctx.settings.trading.circuitModeCargoThreshold;

    let enriched: EnrichedTradeRoute | null = null;
    let isCircuitRoute = false;

    if (useCircuit) {
      enriched = planTradingCircuit({
        ship,
        waypoints,
        resetDate: ctx.resetDate,
        settings: ctx.settings.trading,
        activeRouteKeys,
        routingSettings: ctx.settings.routing,
        systemGraph,
      });
      if (enriched) isCircuitRoute = true;
    }

    // ── Fallback: simple route ranking ───────────────────────────────────
    if (!enriched) {
      // Rank routes for this specific ship (fuel reachability is ship-dependent)
      const routes = rankTradeRoutes({
        ship,
        waypoints,
        resetDate: ctx.resetDate,
        settings: ctx.settings.trading,
        activeRouteKeys,
        routingSettings: ctx.settings.routing,
        systemGraph,
      });

      // Margin fallback: if no routes pass the configured margin threshold, retry
      // with margin = 0 (net-positive after fuel cost is sufficient). Any profit
      // beats idle; the normal threshold prevents taking thin routes when better
      // ones are expected, but it shouldn't strand the ship indefinitely.
      let usedMarginFallback = false;
      let rankedRoutes = routes;
      if (rankedRoutes.length === 0 && ctx.settings.trading.minProfitMarginPercent > 0) {
        rankedRoutes = rankTradeRoutes({
          ship,
          waypoints,
          resetDate: ctx.resetDate,
          settings: { ...ctx.settings.trading, minProfitMarginPercent: 0 },
          activeRouteKeys,
          routingSettings: ctx.settings.routing,
          systemGraph,
        });
        if (rankedRoutes.length > 0) {
          usedMarginFallback = true;
        }
      }

      if (rankedRoutes.length === 0) {
        logger.info("No viable trade routes for ship", {
          shipSymbol: ship.symbol,
          system: ship.nav.systemSymbol,
        });
        continue;
      }

      if (usedMarginFallback) {
        logger.info("No routes above margin threshold — using best net-positive route as fallback", {
          shipSymbol: ship.symbol,
          system: ship.nav.systemSymbol,
          configuredMinMarginPercent: ctx.settings.trading.minProfitMarginPercent,
          fallbackMarginPercent: (rankedRoutes[0].marginFraction * 100).toFixed(1),
          fallbackScore: rankedRoutes[0].score,
          tradeSymbol: rankedRoutes[0].tradeSymbol,
        });
      }

      const bestRoute = rankedRoutes[0];

      // Enrich with supplemental cargo
      enriched = enrichRouteWithSupplementals({
        primaryRoute: bestRoute,
        ship,
        waypoints,
        resetDate: ctx.resetDate,
        settings: ctx.settings.trading,
      });
    }

    if (!enriched) continue;

    // ── Credit budget gate ────────────────────────────────────────────────
    // Estimate the total purchase cost for this route and skip assignment if
    // it would exceed the remaining credit budget for this tick. This prevents
    // scheduling more simultaneous BUYs than available capital can support,
    // which is the root cause of fleet-wide DRIFT mode during credit crunches.
    const estimatedCost = estimatePurchaseCost(enriched);
    if (estimatedCost > creditBudget.remaining) {
      logger.info("Skipping trade assignment — insufficient credit budget", {
        shipSymbol: ship.symbol,
        estimatedCost,
        budgetRemaining: creditBudget.remaining,
        primaryGood: enriched.primaryRoute.tradeSymbol,
      });
      continue;
    }
    creditBudget.remaining -= estimatedCost;

    const bestRoute = enriched.primaryRoute;

    const meta: TradeTaskMeta = {
      legs: enriched.legs,
      currentLegIndex: 0,
      snapshotAgeMs: enriched.maxSnapshotAgeMs,
      fuelCostCredits: bestRoute.roundTripFuelCostCredits,
      driftFuelCostCredits: bestRoute.roundTripDriftFuelCostCredits,
      // Propagate the flight mode the route was scored for (CRUISE or BURN).
      // DRIFT is reserved for bootstrap mode (set separately in credit-limited paths).
      ...(bestRoute.flightMode === "BURN" ? { flightMode: "BURN" as const } : {}),
      ...(isCircuitRoute ? { circuitMode: true } : {}),
    };

    const task = createFleetTask({
      type: "TRADE",
      metadata: meta,
    });
    assignFleetTask(task.id, ship.symbol);

    const roleRow = getShipRoleRow(ship.symbol);
    assignTaskToShip(ship.symbol, {
      taskId: task.id,
      role: "TRADER",
    });

    // Mark this route as active so the next ship in the loop doesn't grab it
    const primaryBuy = enriched.legs[0]?.actions.find(
      (a) => a.action === "BUY" && a.isPrimary
    );
    const primarySellLeg = enriched.legs.find((leg, i) =>
      i > 0 && leg.actions.some((a) => a.action === "SELL" && a.isPrimary)
    );
    if (primaryBuy && primarySellLeg) {
      activeRouteKeys.add(
        `${enriched.legs[0].waypointSymbol}|${primarySellLeg.waypointSymbol}|${primaryBuy.tradeSymbol}`
      );
    }

    logger.info("Assigned TRADE task", {
      shipSymbol: ship.symbol,
      taskId: task.id,
      circuitMode: isCircuitRoute,
      flightMode: bestRoute.flightMode,
      primaryGood: bestRoute.tradeSymbol,
      buyWaypoint: bestRoute.buyWaypoint,
      sellWaypoint: bestRoute.sellWaypoint,
      netProfit: bestRoute.netProfit,
      creditsPerSecond: bestRoute.creditsPerSecond,
      estimatedRoundTripSeconds: bestRoute.estimatedRoundTripSeconds,
      confidence: bestRoute.confidence,
      legCount: enriched.legs.length,
      snapshotAgeMs: enriched.maxSnapshotAgeMs,
      currentRole: roleRow?.role,
      fuelCostCredits: bestRoute.roundTripFuelCostCredits,
      driftFuelCostCredits: bestRoute.roundTripDriftFuelCostCredits,
    });
  }
}
