import "server-only";

import type { components } from "@/lib/api/types";
import type { TradeTaskMeta, TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  rankTradeRoutes,
  enrichRouteWithSupplementals,
} from "@/lib/automation/tasks/trade-route-policy";
import {
  assignFleetTask,
  createFleetTask,
  getShipRoleRow,
  upsertShipRole,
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

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Assign TRADE tasks to idle TRADER-eligible ships.
 *
 * Called once per orchestrator tick. For each ship eligible to trade that
 * currently has no active task, this function:
 *   1. Ranks all viable trade routes in the system (accounting for existing
 *      active routes to enforce exclusivity).
 *   2. Picks the top-scoring route.
 *   3. Enriches the route with supplemental cargo fills.
 *   4. Creates and assigns a TRADE task.
 *
 * The COMMAND ship is included as a trader when it has no higher-priority
 * task pending (purchase, pricing data, etc.).
 */
export function assignTradeRoutes(params: {
  ctx: TickContext;
  ships: Ship[];
  waypoints: Waypoint[];
  systemSymbol: string;
  idleTraderShips: Ship[];
  activeTradeTasks: Array<{ metadata: string }>;
}): void {
  const {
    ctx,
    waypoints,
    idleTraderShips,
    activeTradeTasks,
  } = params;

  if (idleTraderShips.length === 0) return;
  if (!ctx.settings.fleet.traderTeamsEnabled) return;
  if (ctx.settings.trading.maxTraderShips <= 0) return;

  const activeRouteKeys = buildActiveRouteKeys(activeTradeTasks);

  for (const ship of idleTraderShips) {
    // The COMMAND ship may carry a mining laser from early-game but should
    // still trade as its fallback. Weaponry check is bypassed for COMMAND.
    const isCommandShip = getShipRoleRow(ship.symbol)?.role === "COMMAND";
    if (!isTraderEligible(ship, { ignoreWeaponry: isCommandShip })) continue;

    // Rank routes for this specific ship (fuel reachability is ship-dependent)
    const routes = rankTradeRoutes({
      ship,
      waypoints,
      resetDate: ctx.resetDate,
      settings: ctx.settings.trading,
      activeRouteKeys,
    });

    if (routes.length === 0) {
      logger.info("No viable trade routes for ship", {
        shipSymbol: ship.symbol,
        system: ship.nav.systemSymbol,
      });
      continue;
    }

    const bestRoute = routes[0];

    // Enrich with supplemental cargo
    const enriched = enrichRouteWithSupplementals({
      primaryRoute: bestRoute,
      ship,
      waypoints,
      resetDate: ctx.resetDate,
      settings: ctx.settings.trading,
    });

    const meta: TradeTaskMeta = {
      legs: enriched.legs,
      currentLegIndex: 0,
      snapshotAgeMs: enriched.maxSnapshotAgeMs,
      fuelCostCredits: bestRoute.roundTripFuelCostCredits,
      driftFuelCostCredits: bestRoute.roundTripDriftFuelCostCredits,
    };

    const task = createFleetTask({
      type: "TRADE",
      metadata: meta,
    });
    assignFleetTask(task.id, ship.symbol);

    const roleRow = getShipRoleRow(ship.symbol);
    upsertShipRole(ship.symbol, {
      role: "TRADER",
      currentTaskId: task.id,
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
      primaryGood: bestRoute.tradeSymbol,
      buyWaypoint: bestRoute.buyWaypoint,
      sellWaypoint: bestRoute.sellWaypoint,
      netProfit: bestRoute.netProfit,
      confidence: bestRoute.confidence,
      legCount: enriched.legs.length,
      snapshotAgeMs: enriched.maxSnapshotAgeMs,
      currentRole: roleRow?.role,
      fuelCostCredits: bestRoute.roundTripFuelCostCredits,
      driftFuelCostCredits: bestRoute.roundTripDriftFuelCostCredits,
    });
  }
}
