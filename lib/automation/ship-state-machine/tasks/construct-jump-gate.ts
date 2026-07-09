import "server-only";

import type { components } from "@/lib/api/types";
import type {
  ConstructJumpGateTaskMeta,
  ConstructJumpGateStep,
  ConstructionPurchaseStop,
  FleetTask,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { createAutomationLogger } from "@/lib/automation/logger";
import { createApiClient } from "@/lib/api/client";
import { getConstructionSite, supplyConstructionSite } from "@/lib/api/queries/construction";
import { getMarket } from "@/lib/api/queries/market";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { recordCreditEvent, updateFleetTaskMetadata } from "@/lib/db/fleet";
import { getBestNetSellMarketForCargo, getBuyMarketsForGood } from "@/lib/automation/market-intelligence";
import { calcDistance } from "@/lib/nav-estimates";
import {
  executeTaskRouteStep,
  ensureShipStatusAtWaypoint,
} from "../shared/navigation";
import { extractApiErrorMeta, failedTick } from "../shared/api-errors";
import { updateTag } from "../shared/update-tag";
import { estimatePostBatchPurchasePrice } from "@/lib/automation/tasks/trade-route-policy";

type Ship = components["schemas"]["Ship"];

const logger = createAutomationLogger("constructJumpGate");

// ─── Helpers ──────────────────────────────────────────────────────────────────

function advance(
  taskId: number,
  meta: ConstructJumpGateTaskMeta,
  step: ConstructJumpGateStep,
  patch?: Partial<ConstructJumpGateTaskMeta>
): "continue" {
  updateFleetTaskMetadata(taskId, {
    ...meta,
    ...patch,
    step,
    routeState: undefined,
  });
  return "continue";
}

function persist(
  taskId: number,
  meta: ConstructJumpGateTaskMeta,
  patch?: Partial<ConstructJumpGateTaskMeta>
): "continue" {
  updateFleetTaskMetadata(taskId, { ...meta, ...patch });
  return "continue";
}

/**
 * Using cached market snapshots, compute a purchase plan for unmet construction
 * materials. Returns an ordered list of market stops that maximise cargo fill
 * while staying above the jumpGateCreditFloor.
 *
 * Returns null when no materials are affordable per snapshots (caller should
 * treat this as "NEEDS_TRADE" and complete the task).
 */
export function planConstructionPurchases(params: {
  ship: Ship;
  unmetMaterials: Array<{ tradeSymbol: string; remaining: number }>;
  credits: number;
  jumpGateCreditFloor: number;
  resetDate: Date;
}): ConstructionPurchaseStop[] | null {
  const { ship, unmetMaterials, credits, jumpGateCreditFloor, resetDate } = params;

  const cargoCapacity = ship.cargo.capacity;
  let spendableBudget = Math.max(0, credits - jumpGateCreditFloor);
  let cargoRemaining = cargoCapacity;

  // For each unmet material, find the cheapest market (lowest purchasePrice).
  // Compute affordable units capped by: remaining need, cargo space, budget.
  type PlannedItem = {
    tradeSymbol: string;
    waypointSymbol: string;
    units: number;
    purchasePrice: number;
    totalCost: number;
  };

  const plannedItems: PlannedItem[] = [];

  // Sort materials by remaining descending so we prioritise the most-needed first.
  const sorted = [...unmetMaterials].sort((a, b) => b.remaining - a.remaining);

  for (const { tradeSymbol, remaining } of sorted) {
    if (cargoRemaining <= 0) break;
    if (spendableBudget <= 0) break;

    const markets = getBuyMarketsForGood(tradeSymbol, ship, resetDate);
    if (markets.length === 0) continue;

    // Pick cheapest market (already sorted by purchasePrice asc in getBuyMarketsForGood)
    const best = markets[0];
    const { waypointSymbol, purchasePrice } = best;

    const maxByCompletion = remaining;
    const maxByCargo = cargoRemaining;
    const maxByBudget = Math.floor(spendableBudget / purchasePrice);
    const unitsToBuy = Math.min(maxByCompletion, maxByCargo, maxByBudget);

    if (unitsToBuy <= 0) continue;

    const totalCost = unitsToBuy * purchasePrice;
    plannedItems.push({ tradeSymbol, waypointSymbol, units: unitsToBuy, purchasePrice, totalCost });
    spendableBudget -= totalCost;
    cargoRemaining -= unitsToBuy;
  }

  if (plannedItems.length === 0) return null;

  // Group items by market waypoint to minimise stops.
  const stopMap = new Map<string, ConstructionPurchaseStop>();
  for (const item of plannedItems) {
    const existing = stopMap.get(item.waypointSymbol);
    if (existing) {
      existing.items.push({ tradeSymbol: item.tradeSymbol, units: item.units });
    } else {
      stopMap.set(item.waypointSymbol, {
        waypointSymbol: item.waypointSymbol,
        items: [{ tradeSymbol: item.tradeSymbol, units: item.units }],
      });
    }
  }

  // Order stops by distance from the ship's current position (nearest-first).
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, resetDate) ?? [];
  const waypointBySymbol = new Map(waypoints.map((wp) => [wp.symbol, wp]));
  const shipX = ship.nav.route.destination.x;
  const shipY = ship.nav.route.destination.y;

  const stops = [...stopMap.values()].sort((a, b) => {
    const wpA = waypointBySymbol.get(a.waypointSymbol);
    const wpB = waypointBySymbol.get(b.waypointSymbol);
    const distA = wpA ? calcDistance(shipX, shipY, wpA.x, wpA.y) : Infinity;
    const distB = wpB ? calcDistance(shipX, shipY, wpB.x, wpB.y) : Infinity;
    return distA - distB;
  });

  return stops;
}

// ─── Main tick ────────────────────────────────────────────────────────────────

/**
 * Tick handler for the CONSTRUCT_JUMP_GATE task.
 *
 * COMMAND supplies construction materials to the home system's jump gate until
 * it is complete, at which point the task finishes and expansion logic takes over.
 *
 * State machine overview:
 *   CHECK_CONSTRUCTION → PLAN_PURCHASES → NAVIGATE_TO_MARKET → BUY_MATERIALS
 *   → NAVIGATE_TO_GATE → SUPPLY_MATERIALS → (SELL_EXCESS?) → CHECK_CONSTRUCTION
 *
 * When no materials are affordable per cached snapshot prices, the task completes
 * gracefully so COMMAND falls through to TRADE until credits recover.
 */
export async function tickConstructJumpGate(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as ConstructJumpGateTaskMeta;
  const { symbol: shipSymbol } = ship;
  const client = getMutatingApiClient(ctx);
  const resetDateStr = ctx.resetDate.toISOString().slice(0, 10);

  logger.info("CONSTRUCT_JUMP_GATE tick", {
    shipSymbol,
    step: meta.step,
    gateWaypointSymbol: meta.gateWaypointSymbol,
  });

  switch (meta.step) {

    // ── CHECK_CONSTRUCTION ────────────────────────────────────────────────────
    case "CHECK_CONSTRUCTION": {
      let site;
      try {
        site = await getConstructionSite(ctx.token, meta.systemSymbol, meta.gateWaypointSymbol);
      } catch (err) {
        logger.error("Failed to fetch construction site", { shipSymbol, gateWaypointSymbol: meta.gateWaypointSymbol }, err);
        return failedTick("Failed to fetch construction site");
      }

      if (site.isComplete) {
        logger.info("Jump gate construction complete — task finishing", { shipSymbol });
        return "complete";
      }

      const unmetMaterials = site.materials
        .filter((m) => m.fulfilled < m.required)
        .map((m) => ({
          tradeSymbol: m.tradeSymbol as string,
          remaining: m.required - m.fulfilled,
        }));

      if (unmetMaterials.length === 0) {
        logger.info("All construction materials fulfilled — task finishing", { shipSymbol });
        return "complete";
      }

      logger.info("Construction materials needed", { shipSymbol, unmetMaterials });

      return advance(task.id, meta, "PLAN_PURCHASES");
    }

    // ── PLAN_PURCHASES ────────────────────────────────────────────────────────
    case "PLAN_PURCHASES": {
      // Fetch current construction status to get latest fulfilled counts.
      let site;
      try {
        site = await getConstructionSite(ctx.token, meta.systemSymbol, meta.gateWaypointSymbol);
      } catch (err) {
        logger.error("Failed to fetch construction site for planning", { shipSymbol }, err);
        return failedTick("Failed to fetch construction site for planning");
      }

      if (site.isComplete) {
        logger.info("Jump gate already complete at PLAN_PURCHASES — finishing", { shipSymbol });
        return "complete";
      }

      const unmetMaterials = site.materials
        .filter((m) => m.fulfilled < m.required)
        .map((m) => ({
          tradeSymbol: m.tradeSymbol as string,
          remaining: m.required - m.fulfilled,
        }));

      // Fetch live credits to validate affordability.
      const { data: agentData } = await client.GET("/my/agent");
      const credits = agentData?.data.credits ?? 0;
      const jumpGateCreditFloor = ctx.settings.credits.jumpGateCreditFloor;

      const purchasePlan = planConstructionPurchases({
        ship,
        unmetMaterials,
        credits,
        jumpGateCreditFloor,
        resetDate: ctx.resetDate,
      });

      if (!purchasePlan) {
        logger.info("No construction materials affordable above credit floor — completing task for trade fallback", {
          shipSymbol,
          credits,
          jumpGateCreditFloor,
          unmetMaterials,
        });
        // Complete gracefully: COMMAND becomes idle, orchestrator assigns a TRADE
        // task. tryLaunchConstruction fires again once credits recover.
        return "complete";
      }

      logger.info("Construction purchase plan built", {
        shipSymbol,
        stops: purchasePlan.map((s) => ({
          waypointSymbol: s.waypointSymbol,
          items: s.items,
        })),
      });

      return advance(task.id, meta, "NAVIGATE_TO_MARKET", {
        purchasePlan,
        currentStopIndex: 0,
      });
    }

    // ── NAVIGATE_TO_MARKET ────────────────────────────────────────────────────
    case "NAVIGATE_TO_MARKET": {
      const purchasePlan = meta.purchasePlan ?? [];
      const stopIndex = meta.currentStopIndex ?? 0;
      const stop = purchasePlan[stopIndex];

      if (!stop) {
        // No stops left — go deliver what we have (should not normally happen).
        return advance(task.id, meta, "NAVIGATE_TO_GATE");
      }

      if (ship.nav.waypointSymbol === stop.waypointSymbol) {
        return advance(task.id, meta, "BUY_MATERIALS");
      }

      const routeStep = await executeTaskRouteStep({
        ship,
        client,
        ctx,
        taskId: task.id,
        meta,
        destinationWaypoint: stop.waypointSymbol,
        taskLabel: "CONSTRUCT_JUMP_GATE:NAVIGATE_TO_MARKET",
      });

      if (routeStep === "arrived") {
        return advance(task.id, meta, "BUY_MATERIALS");
      }
      return routeStep;
    }

    // ── BUY_MATERIALS ─────────────────────────────────────────────────────────
    case "BUY_MATERIALS": {
      const purchasePlan = meta.purchasePlan ?? [];
      const stopIndex = meta.currentStopIndex ?? 0;
      const stop = purchasePlan[stopIndex];

      if (!stop) {
        return advance(task.id, meta, "NAVIGATE_TO_GATE");
      }

      // Ensure docked at the market.
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: stop.waypointSymbol,
        desiredStatus: "DOCKED",
        taskLabel: "CONSTRUCT_JUMP_GATE:BUY_MATERIALS",
      });
      if (posture !== "arrived") return posture;

      // Fetch live market data and save snapshot.
      let market;
      try {
        market = await getMarket(ctx.token, meta.systemSymbol, stop.waypointSymbol);
      } catch (err) {
        logger.error("Failed to fetch market for construction buy", { shipSymbol, waypointSymbol: stop.waypointSymbol }, err);
        return failedTick("Failed to fetch market for construction buy");
      }

      // Get current credits for live affordability check.
      const { data: agentData } = await client.GET("/my/agent");
      const credits = agentData?.data.credits ?? 0;
      const jumpGateCreditFloor = ctx.settings.credits.jumpGateCreditFloor;
      let remainingBudget = Math.max(0, credits - jumpGateCreditFloor);
      let cargoFree = ship.cargo.capacity - ship.cargo.units;

      for (const plannedItem of stop.items) {
        if (cargoFree <= 0) break;
        if (remainingBudget <= 0) break;

        const liveGood = market.tradeGoods?.find(
          (g) =>
            g.symbol === plannedItem.tradeSymbol &&
            (g.type === "EXPORT" || g.type === "EXCHANGE")
        );

        if (!liveGood) {
          logger.warn("Planned construction material no longer available at market", {
            shipSymbol,
            tradeSymbol: plannedItem.tradeSymbol,
            waypointSymbol: stop.waypointSymbol,
          });
          continue;
        }

        const livePrice = liveGood.purchasePrice;
        const tradeVolume = liveGood.tradeVolume;
        const supply = liveGood.supply;
        let remaining = Math.min(plannedItem.units, cargoFree);

        if (remaining <= 0) continue;

        // Buy in tradeVolume-sized batches.  The API rejects any single
        // purchase exceeding tradeVolume (error 4604).  We use the
        // price-impact model to pre-check affordability for each batch
        // (price rises after every purchase), so we stop gracefully when the
        // credit floor would be breached rather than calling the API needlessly.
        let batchIndex = 0;
        while (remaining > 0 && cargoFree > 0) {
          const estimatedPrice = estimatePostBatchPurchasePrice(livePrice, supply, batchIndex);
          const maxByBudget = Math.floor(remainingBudget / estimatedPrice);
          const batchSize = Math.min(remaining, tradeVolume, maxByBudget, cargoFree);

          if (batchSize <= 0) {
            logger.info("Credit floor reached during construction buy — stopping early", {
              shipSymbol,
              tradeSymbol: plannedItem.tradeSymbol,
              batchIndex,
              remainingUnits: remaining,
              remainingBudget,
              estimatedPrice,
            });
            break;
          }

          const { data: buyData, error: buyError } = await client.POST(
            "/my/ships/{shipSymbol}/purchase",
            {
              params: { path: { shipSymbol } },
              body: { symbol: plannedItem.tradeSymbol as components["schemas"]["TradeSymbol"], units: batchSize },
            }
          );

          if (buyError) {
            const err = extractApiErrorMeta(buyError);
            logger.error("Failed to purchase construction material", {
              shipSymbol,
              tradeSymbol: plannedItem.tradeSymbol,
              batchSize,
              batchIndex,
            });
            return failedTick(`Failed to buy ${plannedItem.tradeSymbol}: ${err.message}`, err.code);
          }

          const agent = buyData.data.agent;
          const actualSpent = buyData.data.transaction.totalPrice;
          remainingBudget -= actualSpent;
          cargoFree -= batchSize;
          remaining -= batchSize;
          batchIndex++;

          recordCreditEvent({
            resetDate: resetDateStr,
            shipSymbol,
            eventType: "BUY",
            tradeSymbol: plannedItem.tradeSymbol,
            units: batchSize,
            creditDelta: -actualSpent,
            creditsAfter: agent.credits,
            waypointSymbol: stop.waypointSymbol,
          });

          updateTag("my-ships");
          updateTag("my-agent");

          logger.info("Purchased construction material batch", {
            shipSymbol,
            tradeSymbol: plannedItem.tradeSymbol,
            batchSize,
            batchIndex,
            remainingUnits: remaining,
            actualSpent,
            creditsAfter: agent.credits,
          });
        }
      }

      // Advance to next stop or navigate to gate.
      const nextStopIndex = stopIndex + 1;
      if (nextStopIndex < purchasePlan.length) {
        return advance(task.id, meta, "NAVIGATE_TO_MARKET", {
          currentStopIndex: nextStopIndex,
        });
      }

      return advance(task.id, meta, "NAVIGATE_TO_GATE");
    }

    // ── NAVIGATE_TO_GATE ──────────────────────────────────────────────────────
    case "NAVIGATE_TO_GATE": {
      if (ship.nav.waypointSymbol === meta.gateWaypointSymbol) {
        return advance(task.id, meta, "SUPPLY_MATERIALS");
      }

      const routeStep = await executeTaskRouteStep({
        ship,
        client,
        ctx,
        taskId: task.id,
        meta,
        destinationWaypoint: meta.gateWaypointSymbol,
        taskLabel: "CONSTRUCT_JUMP_GATE:NAVIGATE_TO_GATE",
      });

      if (routeStep === "arrived") {
        return advance(task.id, meta, "SUPPLY_MATERIALS");
      }
      return routeStep;
    }

    // ── SUPPLY_MATERIALS ──────────────────────────────────────────────────────
    case "SUPPLY_MATERIALS": {
      // Ensure docked at the gate.
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: meta.gateWaypointSymbol,
        desiredStatus: "DOCKED",
        taskLabel: "CONSTRUCT_JUMP_GATE:SUPPLY_MATERIALS",
      });
      if (posture !== "arrived") return posture;

      // Live re-check: another player may have completed some materials.
      let site;
      try {
        site = await getConstructionSite(ctx.token, meta.systemSymbol, meta.gateWaypointSymbol);
      } catch (err) {
        logger.error("Failed to fetch construction site for supply", { shipSymbol }, err);
        return failedTick("Failed to fetch construction site for supply");
      }

      if (site.isComplete) {
        logger.info("Jump gate completed (possibly by another player) — finishing task", { shipSymbol });
        return "complete";
      }

      // Build a set of still-needed materials.
      const stillNeeded = new Map<string, number>();
      for (const material of site.materials) {
        const remaining = material.required - material.fulfilled;
        if (remaining > 0) {
          stillNeeded.set(material.tradeSymbol as string, remaining);
        }
      }

      // Identify construction-material cargo items that can still be supplied.
      const supplyableItems = ship.cargo.inventory.filter(
        (item) => stillNeeded.has(item.symbol) && item.units > 0
      );

      const excessItems = ship.cargo.inventory.filter(
        (item) => !stillNeeded.has(item.symbol) && item.symbol !== "FUEL" && item.units > 0
      );

      // Supply each item that is still needed.
      for (const cargoItem of supplyableItems) {
        const remaining = stillNeeded.get(cargoItem.symbol) ?? 0;
        const unitsToSupply = Math.min(cargoItem.units, remaining);
        if (unitsToSupply <= 0) continue;

        try {
          const result = await supplyConstructionSite({
            token: ctx.token,
            systemSymbol: meta.systemSymbol,
            waypointSymbol: meta.gateWaypointSymbol,
            shipSymbol,
            tradeSymbol: cargoItem.symbol,
            units: unitsToSupply,
          });

          updateTag("my-ships");

          logger.info("Supplied construction material", {
            shipSymbol,
            tradeSymbol: cargoItem.symbol,
            units: unitsToSupply,
            isComplete: result.construction.isComplete,
          });

          if (result.construction.isComplete) {
            logger.info("Jump gate construction complete after supply!", { shipSymbol });
            return "complete";
          }
        } catch (err) {
          logger.error("Failed to supply construction material", {
            shipSymbol,
            tradeSymbol: cargoItem.symbol,
            units: unitsToSupply,
          }, err);
          // Non-fatal per item — continue with remaining items.
        }
      }

      // If there are excess items (completed by another player), sell them.
      if (excessItems.length > 0) {
        logger.info("Excess construction cargo to sell after supply", {
          shipSymbol,
          excessItems: excessItems.map((i) => ({ symbol: i.symbol, units: i.units })),
        });

        const excessCargo = excessItems.map((i) => ({
          symbol: i.symbol as components["schemas"]["TradeSymbol"],
          units: i.units,
        }));

        const bestSellMarket = getBestNetSellMarketForCargo({
          ship,
          cargo: excessCargo,
          resetDate: ctx.resetDate,
          returnWaypointSymbol: meta.gateWaypointSymbol,
          routingSettings: ctx.settings.routing,
        });

        if (bestSellMarket && bestSellMarket.netRevenue > 0) {
          return advance(task.id, meta, "SELL_EXCESS", {
            excessSellMarket: bestSellMarket.waypointSymbol,
          });
        } else {
          logger.warn("No profitable sell market for excess construction cargo — jettisoning", {
            shipSymbol,
            excessItems: excessItems.map((i) => i.symbol),
          });
          // Jettison each item to clear cargo before looping back.
          for (const item of excessItems) {
            await client.POST("/my/ships/{shipSymbol}/jettison", {
              params: { path: { shipSymbol } },
              body: { symbol: item.symbol as components["schemas"]["TradeSymbol"], units: item.units },
            });
          }
          updateTag("my-ships");
        }
      }

      // Loop back to check if more materials are needed.
      return advance(task.id, meta, "CHECK_CONSTRUCTION");
    }

    // ── SELL_EXCESS ───────────────────────────────────────────────────────────
    case "SELL_EXCESS": {
      const sellMarket = meta.excessSellMarket;
      if (!sellMarket) {
        // No sell market identified — skip back to the main loop.
        return advance(task.id, meta, "CHECK_CONSTRUCTION");
      }

      if (ship.nav.waypointSymbol !== sellMarket) {
        const routeStep = await executeTaskRouteStep({
          ship,
          client,
          ctx,
          taskId: task.id,
          meta,
          destinationWaypoint: sellMarket,
          taskLabel: "CONSTRUCT_JUMP_GATE:SELL_EXCESS",
        });
        if (routeStep === "arrived") {
          return persist(task.id, meta);
        }
        return routeStep;
      }

      // Dock and sell all non-fuel, non-construction-material cargo.
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: sellMarket,
        desiredStatus: "DOCKED",
        taskLabel: "CONSTRUCT_JUMP_GATE:SELL_EXCESS",
      });
      if (posture !== "arrived") return posture;

      const nonFuelCargo = ship.cargo.inventory.filter(
        (item) => item.symbol !== "FUEL" && item.units > 0
      );

      if (nonFuelCargo.length === 0) {
        return advance(task.id, meta, "CHECK_CONSTRUCTION", { excessSellMarket: undefined });
      }

      // Sell one item per tick (mirrors how the SELL task works).
      const item = nonFuelCargo[0];

      const { data: sellData, error: sellError } = await client.POST(
        "/my/ships/{shipSymbol}/sell",
        {
          params: { path: { shipSymbol } },
          body: { symbol: item.symbol as components["schemas"]["TradeSymbol"], units: item.units },
        }
      );

      if (sellError) {
        const err = extractApiErrorMeta(sellError);
        logger.warn("Failed to sell excess construction cargo", {
          shipSymbol,
          tradeSymbol: item.symbol,
          error: err.message,
        });
        // Skip this item on error — loop back to main construction cycle.
        return advance(task.id, meta, "CHECK_CONSTRUCTION", { excessSellMarket: undefined });
      }

      const agent = sellData.data.agent;
      const transaction = sellData.data.transaction;

      recordCreditEvent({
        resetDate: resetDateStr,
        shipSymbol,
        eventType: "SELL",
        tradeSymbol: item.symbol,
        units: transaction.units,
        creditDelta: transaction.totalPrice,
        creditsAfter: agent.credits,
        waypointSymbol: sellMarket,
      });

      updateTag("my-ships");
      updateTag("my-agent");

      logger.info("Sold excess construction cargo", {
        shipSymbol,
        tradeSymbol: item.symbol,
        units: transaction.units,
        totalPrice: transaction.totalPrice,
        creditsAfter: agent.credits,
      });

      // Stay in SELL_EXCESS — next tick will sell the next item or loop back.
      return persist(task.id, meta);
    }

    default: {
      const exhaustiveCheck: never = meta.step;
      logger.error("Unknown CONSTRUCT_JUMP_GATE step", {
        shipSymbol,
        step: String(exhaustiveCheck),
      });
      return "failed";
    }
  }
}
