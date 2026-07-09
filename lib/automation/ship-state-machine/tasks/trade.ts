import "server-only";

import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getBestNetSellMarketForCargo } from "@/lib/automation/market-intelligence";
import { BUY_PRICE_TOLERANCE } from "@/lib/automation/tasks/trade-route-policy";
import type {
  FleetTask,
  TradeLeg,
  TradeGoodAction,
  TradeTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { getLatestMarketSnapshot } from "@/lib/db/market";
import { saveMarketSnapshot } from "@/lib/db/market";
import { recordCreditEvent, updateFleetTaskMetadata, updateNextTickAt } from "@/lib/db/fleet";

import {
  extractApiErrorMeta,
  failedTick,
} from "../shared/api-errors";
import { ensureShipStatusAtWaypoint, executeTaskRouteStep } from "../shared/navigation";
import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { sellCargoAtCurrentWaypoint } from "../shared/sell-execution";
import { handleUnsellableCargoStep } from "../shared/unsellable-cargo";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const logger = createAutomationLogger("tickTrade");

/** Duration of one automation tick in milliseconds. Used to compute yield wait times. */
const TRADE_TICK_INTERVAL_MS = 5_000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Persist updated legs + currentLegIndex back to the task metadata.
 * Called when we reroute a sell leg mid-flight.
 */
function persistTradeTaskMeta(
  taskId: number,
  meta: TradeTaskMeta
): void {
  updateFleetTaskMetadata(taskId, meta);
}

/**
 * Find the next BUY action in the current leg (used for resuming after partial buy).
 */
function nextPendingBuyAction(leg: TradeLeg, ship: Ship): TradeGoodAction | null {
  for (const action of leg.actions) {
    if (action.action !== "BUY") continue;
    // Skip if ship already has this good in cargo from this task
    const inCargo = ship.cargo.inventory.find((item) => item.symbol === action.tradeSymbol);
    if (!inCargo || inCargo.units < action.units) return action;
  }
  return null;
}

/**
 * Scan legs after currentLegIndex for the expected sell price of a given good.
 * Used at buy time to estimate partial-buy profitability against fuel cost.
 * Returns null if no matching SELL action is found in future legs.
 */
function findExpectedSellPrice(meta: TradeTaskMeta, tradeSymbol: string): number | null {
  for (let i = meta.currentLegIndex + 1; i < meta.legs.length; i++) {
    const sellAction = meta.legs[i].actions.find(
      (a) => a.action === "SELL" && a.tradeSymbol === tradeSymbol
    );
    if (sellAction) return sellAction.expectedPrice;
  }
  return null;
}

/**
 * Find the next pending SELL action in the current leg.
 * Returns null when all sellable goods in this leg are no longer in cargo.
 */
function nextPendingSellAction(leg: TradeLeg, ship: Ship): TradeGoodAction | null {
  for (const action of leg.actions) {
    if (action.action !== "SELL") continue;
    const inCargo = ship.cargo.inventory.find((item) => item.symbol === action.tradeSymbol);
    if (inCargo && inCargo.units > 0) return action;
  }
  return null;
}

// ─── Proactive refueling ──────────────────────────────────────────────────────

/**
 * Attempt to refuel at the ship's current docked waypoint by purchasing fuel
 * from the market. Returns "continue" on success so the task tick can return
 * immediately; the next tick will see full fuel and proceed normally.
 *
 * Returns null if refueling failed (e.g. stale snapshot, market error) so the
 * caller can fall through without failing the task.
 *
 * No credit-floor check is applied — fuel purchases are always permitted
 * regardless of operating floor (the floor exists to protect trade capital,
 * not fuel reserves).
 */
async function refuelAtCurrentWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  shipSymbol: string;
  taskId: number;
}): Promise<"continue" | null> {
  const { ship, client, ctx, shipSymbol, taskId } = params;

  const { data, error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
  });

  if (error) {
    logger.warn("Proactive refuel failed — will rely on navigation refuel stops", {
      shipSymbol,
      taskId,
      waypointSymbol: ship.nav.waypointSymbol,
      fuelCurrent: ship.fuel.current,
      fuelCapacity: ship.fuel.capacity,
    });
    return null;
  }

  recordCreditEvent({
    resetDate: ctx.resetDate.toISOString(),
    shipSymbol,
    eventType: "REFUEL",
    tradeSymbol: data.data.transaction.tradeSymbol,
    units: data.data.transaction.units,
    creditDelta: -data.data.transaction.totalPrice,
    creditsAfter: data.data.agent.credits,
    waypointSymbol: data.data.transaction.waypointSymbol,
  });

  logger.info("Proactive refuel at trade waypoint", {
    shipSymbol,
    taskId,
    waypointSymbol: ship.nav.waypointSymbol,
    units: data.data.transaction.units,
    totalCost: data.data.transaction.totalPrice,
    fuelBefore: ship.fuel.current,
    fuelCapacity: ship.fuel.capacity,
  });

  updateTag("my-ships");
  updateTag("my-agent");
  return "continue";
}

// ─── Main export ─────────────────────────────────────────────────────────────

/**
 * Execute one tick of a TRADE task.
 *
 * A TRADE task encodes a full buy/sell route as an ordered list of legs.
 * Each tick either advances the ship toward the current leg's waypoint or
 * executes the next pending action at the current docked location.
 *
 * State machine per leg:
 *   TRAVEL_TO_LEG → DOCK → EXECUTE_ACTIONS (buy/sell loop) → ADVANCE_LEG
 *
 * Repricing:
 *   - BUY: if live price > expected × BUY_PRICE_TOLERANCE, skip this good
 *   - SELL: sell at whatever price is available (sunk cost once docked)
 *   - Mid-transit reroute: if we can find a better sell market en route, reroute
 *   - Post-sell fallback: if market won't buy, find best alternative; jettison
 *     only when net revenue ≤ 0 everywhere
 */
export async function tickTrade(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const result = await _tickTrade(params);
  if (result === "complete") {
    const { ship, ctx } = params;
    if (ship.nav.flightMode !== "CRUISE") {
      // A prior DRIFT-bootstrap trade or refuel task may have left the ship in
      // DRIFT mode. Restore CRUISE here so the next task doesn't inherit it.
      const client = getMutatingApiClient(ctx);
      await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol: ship.symbol } },
        body: { flightMode: "CRUISE" },
      });
      updateTag("my-ships");
      logger.info("Restored flight mode to CRUISE on TRADE task completion", {
        shipSymbol: ship.symbol,
        priorFlightMode: ship.nav.flightMode,
      });
    }
  }
  return result;
}

async function _tickTrade(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as TradeTaskMeta;
  const client = getMutatingApiClient(ctx);
  const { symbol: shipSymbol } = ship;

  // ── Guard: no legs left ────────────────────────────────────────────────────
  if (!meta.legs || meta.legs.length === 0) {
    logger.warn("TRADE task has no legs", { shipSymbol, taskId: task.id });
    return "complete";
  }

  if (meta.currentLegIndex >= meta.legs.length) {
    return "complete";
  }

  const currentLeg = meta.legs[meta.currentLegIndex];

  // ── Travel to current leg's waypoint ──────────────────────────────────────
  if (ship.nav.waypointSymbol !== currentLeg.waypointSymbol) {
    // Mid-transit sell-leg repricing: if this leg has sell actions, check whether
    // a better sell market exists for the primary good. Reroute if so.
    const hasSellActions = currentLeg.actions.some((a) => a.action === "SELL");
    if (hasSellActions && ship.nav.status !== "IN_TRANSIT") {
      const primarySellAction = currentLeg.actions.find(
        (a) => a.action === "SELL" && a.isPrimary
      );
      if (primarySellAction) {
        const cargoForCheck = ship.cargo.inventory
          .filter((item) => item.symbol !== "FUEL" && item.units > 0)
          .map((item) => ({ symbol: item.symbol as import("@/lib/api/types").components["schemas"]["TradeSymbol"], units: item.units }));

        if (cargoForCheck.length > 0) {
          const betterMarket = getBestNetSellMarketForCargo({
            ship,
            cargo: cargoForCheck,
            resetDate: ctx.resetDate,
            returnWaypointSymbol: undefined,
            routingSettings: ctx.settings.routing,
          });
          if (
            betterMarket &&
            betterMarket.waypointSymbol !== currentLeg.waypointSymbol &&
            betterMarket.netRevenue > 0
          ) {
            logger.info("Rerouting trade SELL leg to better market", {
              shipSymbol,
              taskId: task.id,
              fromWaypoint: currentLeg.waypointSymbol,
              toWaypoint: betterMarket.waypointSymbol,
              netRevenue: betterMarket.netRevenue,
            });
            meta.legs[meta.currentLegIndex].waypointSymbol = betterMarket.waypointSymbol;
            meta.routeState = undefined;
            persistTradeTaskMeta(task.id, meta);
          }
        }
      }
    }

    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: currentLeg.waypointSymbol,
      taskLabel: "TRADE",
      // Default to CRUISE when no stored flight mode — avoids inheriting a stale
      // DRIFT from a prior task. The route planner will fall back to DRIFT
      // automatically if the ship genuinely lacks fuel for CRUISE.
      preferredFlightMode: meta.flightMode ?? "CRUISE",
      // Phase 4: gate per-leg travel on the master flag. When on, Dijkstra
      // handles multi-hop refuel chains through CONFIRMED and PLAUSIBLE fuel
      // sources; DRIFT only appears when no CRUISE path exists at all.
    });
    return routeStep === "arrived" ? "continue" : routeStep;
  }

  // ── Arrived at leg waypoint — clear route state ────────────────────────────
  clearTaskRouteStateIfPresent(task.id, meta);

  // ── Ensure docked ─────────────────────────────────────────────────────────
  if (ship.nav.status !== "DOCKED") {
    const posture = await ensureShipStatusAtWaypoint({
      ship,
      client,
      targetWaypoint: currentLeg.waypointSymbol,
      desiredStatus: "DOCKED",
      taskLabel: "TRADE",
    });
    return posture === "arrived" ? "continue" : posture;
  }

  // ── Proactive refuel — top up before buying or selling ────────────────────
  // Refuel at every marketplace visit when the ship's fuel level drops below the
  // configured percentage threshold. This prevents maintenance from preempting
  // trade tasks due to low fuel by ensuring ships always depart well-fuelled.
  // Failure is non-fatal — navigation will insert a refuel stop if needed.
  const fuelPercent = ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (ship.fuel.capacity > 0 && fuelPercent < ctx.settings.maintenance.proactiveRefuelMinFuelPercent) {
    const snap = getLatestMarketSnapshot(ship.nav.waypointSymbol, ctx.resetDate);
    const waypointSellsFuel = snap?.tradeGoods?.some(
      (g) => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")
    );
    if (waypointSellsFuel) {
      const refuelResult = await refuelAtCurrentWaypoint({
        ship,
        client,
        ctx,
        shipSymbol,
        taskId: task.id,
      });
      if (refuelResult !== null) return refuelResult;
      // Refuel failed (stale snapshot or API error) — fall through and proceed
      // with current fuel; navigation will handle refuel stops as needed.
    }
  }

  // ── Execute BUY actions ───────────────────────────────────────────────────
  const pendingBuy = nextPendingBuyAction(currentLeg, ship);
  if (pendingBuy) {
    return await executeBuyAction({
      ship,
      task,
      meta,
      action: pendingBuy,
      client,
      ctx,
      shipSymbol,
    });
  }

  // ── Execute SELL actions ──────────────────────────────────────────────────
  const pendingSell = nextPendingSellAction(currentLeg, ship);
  if (pendingSell) {
    return await executeSellAction({
      ship,
      task,
      meta,
      action: pendingSell,
      client,
      ctx,
      shipSymbol,
    });
  }

  // ── Advance to next leg ───────────────────────────────────────────────────
  meta.currentLegIndex++;
  meta.routeState = undefined;
  persistTradeTaskMeta(task.id, meta);

  if (meta.currentLegIndex >= meta.legs.length) {
    logger.info("TRADE task complete", { shipSymbol, taskId: task.id });
    return "complete";
  }

  logger.info("Advancing to next trade leg", {
    shipSymbol,
    taskId: task.id,
    legIndex: meta.currentLegIndex,
    waypointSymbol: meta.legs[meta.currentLegIndex].waypointSymbol,
  });
  return "continue";
}

// ─── BUY action ───────────────────────────────────────────────────────────────

async function executeBuyAction(params: {
  ship: Ship;
  task: FleetTask;
  meta: TradeTaskMeta;
  action: TradeGoodAction;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  shipSymbol: string;
}): Promise<TickResult> {
  const { ship, task, meta, action, client, ctx, shipSymbol } = params;

  // Fetch live market data to validate price before committing
  const { data: marketData, error: marketErr } = await client.GET(
    "/systems/{systemSymbol}/waypoints/{waypointSymbol}/market",
    {
      params: {
        path: {
          systemSymbol: ship.nav.systemSymbol,
          waypointSymbol: ship.nav.waypointSymbol,
        },
      },
    }
  );

  if (marketErr || !marketData) {
    logger.warn("Failed to fetch live market data for buy price check", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
    });
    // Proceed anyway — avoid being stuck if market fetch fails; use expected price as estimate
    return await executeBuyOrder({ ship, task, meta, action, client, ctx, shipSymbol, unitPrice: action.expectedPrice, liveMarketGoods: [] });
  }

  // Save the fresh snapshot we just fetched
  if (marketData.data) {
    saveMarketSnapshot(marketData.data);
  }

  const liveGood = marketData.data?.tradeGoods?.find(
    (g) => g.symbol === action.tradeSymbol
  );

  if (!liveGood) {
    // Market no longer trades this good — skip it
    logger.warn("Good no longer available at buy market, skipping", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      waypointSymbol: ship.nav.waypointSymbol,
    });
    // Mark as "bought" with 0 units by removing it from the leg so we advance
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
    );
    // Also remove corresponding sell actions for this good from future legs
    removeGoodFromFutureLegs(meta, meta.currentLegIndex, action.tradeSymbol, "SELL");
    persistTradeTaskMeta(task.id, meta);
    return "continue";
  }

  const livePurchasePrice = Number(liveGood.purchasePrice);

  // Price gate: if price rose more than BUY_PRICE_TOLERANCE above expected, skip
  if (livePurchasePrice > action.expectedPrice * BUY_PRICE_TOLERANCE) {
    const msg = action.isPrimary
      ? `Primary good price moved too much: expected ≤${Math.round(action.expectedPrice * BUY_PRICE_TOLERANCE)}, got ${livePurchasePrice}`
      : `Supplemental good price moved too much, skipping`;

    logger.info(msg, {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      expectedPrice: action.expectedPrice,
      livePurchasePrice,
    });

    if (action.isPrimary) {
      // Primary good is too expensive — abort the entire trade
      return "complete";
    }

    // Supplemental — just skip this good and remove its sell actions
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
    );
    removeGoodFromFutureLegs(meta, meta.currentLegIndex, action.tradeSymbol, "SELL");
    persistTradeTaskMeta(task.id, meta);
    return "continue";
  }

  return await executeBuyOrder({ ship, task, meta, action, client, ctx, shipSymbol, unitPrice: livePurchasePrice, liveMarketGoods: marketData.data?.tradeGoods ?? [] });
}

async function executeBuyOrder(params: {
  ship: Ship;
  task: FleetTask;
  meta: TradeTaskMeta;
  action: TradeGoodAction;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  shipSymbol: string;
  /** Live (or estimated) purchase price per unit — used for credit affordability checks. */
  unitPrice: number;
  /** Live trade goods at the current market. Used for DRIFT-mode cargo enrichment. */
  liveMarketGoods: components["schemas"]["MarketTradeGood"][];
}): Promise<TickResult> {
  const { ship, task, meta, action, client, ctx, shipSymbol, unitPrice, liveMarketGoods } = params;

  // Look up the live tradeVolume for this good — the market caps each purchase
  // call to this many units. If unavailable, fall back to full planned units.
  const liveGood = liveMarketGoods.find((g) => g.symbol === action.tradeSymbol);
  const tradeVolume: number | undefined =
    liveGood && Number.isFinite(liveGood.tradeVolume) && liveGood.tradeVolume > 0
      ? liveGood.tradeVolume
      : undefined;

  const availableCargo = ship.cargo.capacity - ship.cargo.units;
  let unitsToBuy = Math.min(action.units, availableCargo, tradeVolume ?? action.units);

  if (unitsToBuy <= 0) {
    // No cargo space — skip this buy
    logger.warn("No cargo space for buy action, skipping", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      cargoCapacity: ship.cargo.capacity,
      cargoUnits: ship.cargo.units,
    });
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
    );
    persistTradeTaskMeta(task.id, meta);
    return "continue";
  }

  // ─── Credit floor + profitability guard ───────────────────────────────────────
  // Fetch current credits and ensure we stay above the operating floor.
  // If we can only afford a reduced quantity, check that the partial trade is
  // still profitable enough to cover the round-trip fuel cost.
  //
  // When credits are too low for a profitable primary BUY, the ship yields for
  // a configurable number of ticks rather than permanently switching to DRIFT
  // or immediately completing. Credits typically recover quickly once other
  // ships finish their sell legs. After lowCreditMaxRetries consecutive
  // low-credit yields, the task completes gracefully (no failure penalty).
  {
    const { data: agentData } = await client.GET("/my/agent");
    if (agentData) {
      const creditFloor = ctx.settings.credits.tradeCreditFloor;
      const maxAffordableUnits = Math.floor(
        Math.max(0, agentData.data.credits - creditFloor) / unitPrice
      );

      if (maxAffordableUnits <= 0) {
        if (action.isPrimary) {
          // Yield and retry — credits may recover quickly once other ships finish selling.
          const retries = (meta.lowCreditRetries ?? 0) + 1;
          if (retries <= ctx.settings.credits.lowCreditMaxRetries) {
            meta.lowCreditRetries = retries;
            persistTradeTaskMeta(task.id, meta);
            const waitMs = ctx.settings.credits.lowCreditRetryTicks * TRADE_TICK_INTERVAL_MS;
            updateNextTickAt(shipSymbol, Date.now() + waitMs);
            logger.warn("Cannot afford any units — yielding for credit recovery", {
              shipSymbol,
              taskId: task.id,
              tradeSymbol: action.tradeSymbol,
              credits: agentData.data.credits,
              creditFloor,
              unitPrice,
              retries,
              maxRetries: ctx.settings.credits.lowCreditMaxRetries,
              waitMs,
            });
            return "continue";
          }
          // Max retries reached — complete gracefully, no failure streak penalty
          meta.lowCreditRetries = 0;
          persistTradeTaskMeta(task.id, meta);
          logger.warn("Cannot afford any units — max retries reached, completing task gracefully", {
            shipSymbol,
            taskId: task.id,
            tradeSymbol: action.tradeSymbol,
            credits: agentData.data.credits,
            creditFloor,
            unitPrice,
            retries,
          });
          return "complete";
        }
        // Supplemental: skip and remove its sell legs
        logger.warn("Cannot afford supplemental units — skipping", {
          shipSymbol,
          taskId: task.id,
          tradeSymbol: action.tradeSymbol,
          credits: agentData.data.credits,
          creditFloor,
          unitPrice,
        });
        meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
          (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
        );
        removeGoodFromFutureLegs(meta, meta.currentLegIndex, action.tradeSymbol, "SELL");
        persistTradeTaskMeta(task.id, meta);
        return "continue";
      }

      if (maxAffordableUnits < unitsToBuy) {
        // Partial buy — check that reduced quantity still covers fuel cost (primary only).
        // Supplementals have zero or minimal marginal fuel overhead, so any positive
        // per-unit margin is acceptable for them.
        if (action.isPrimary) {
          const fuelCostCredits = meta.fuelCostCredits ?? 0;
          if (fuelCostCredits > 0) {
            const expectedSellPrice = findExpectedSellPrice(meta, action.tradeSymbol);
            if (expectedSellPrice !== null) {
              const partialProfit = (expectedSellPrice - unitPrice) * maxAffordableUnits;
              if (partialProfit <= fuelCostCredits) {
                // CRUISE is not profitable at this capital level. Yield and retry rather
                // than permanently switching to DRIFT (which locks a ship for ~1 hour).
                // Credits typically recover within a few ticks as other ships sell cargo.
                const retries = (meta.lowCreditRetries ?? 0) + 1;
                if (retries <= ctx.settings.credits.lowCreditMaxRetries) {
                  meta.lowCreditRetries = retries;
                  persistTradeTaskMeta(task.id, meta);
                  const waitMs = ctx.settings.credits.lowCreditRetryTicks * TRADE_TICK_INTERVAL_MS;
                  updateNextTickAt(shipSymbol, Date.now() + waitMs);
                  logger.info(
                    "Partial buy not profitable in CRUISE — yielding for credit recovery",
                    {
                      shipSymbol,
                      taskId: task.id,
                      tradeSymbol: action.tradeSymbol,
                      affordableUnits: maxAffordableUnits,
                      partialProfit,
                      fuelCostCredits,
                      credits: agentData.data.credits,
                      creditFloor,
                      retries,
                      maxRetries: ctx.settings.credits.lowCreditMaxRetries,
                      waitMs,
                    }
                  );
                  return "continue";
                }
                // Max retries reached — complete gracefully, no failure streak penalty
                meta.lowCreditRetries = 0;
                persistTradeTaskMeta(task.id, meta);
                logger.info("Partial buy not profitable after fuel — max retries reached, completing task", {
                  shipSymbol,
                  taskId: task.id,
                  tradeSymbol: action.tradeSymbol,
                  affordableUnits: maxAffordableUnits,
                  partialProfit,
                  fuelCostCredits,
                  credits: agentData.data.credits,
                  creditFloor,
                  retries,
                });
                return "complete";
              }
            }
          }
        }

        logger.warn("Partial buy: capping units to stay above credit floor", {
          shipSymbol,
          taskId: task.id,
          tradeSymbol: action.tradeSymbol,
          planned: unitsToBuy,
          buying: maxAffordableUnits,
          credits: agentData.data.credits,
          creditFloor,
          isPrimary: action.isPrimary,
        });
        unitsToBuy = maxAffordableUnits;
      }
    }
  }

  const { data, error } = await client.POST("/my/ships/{shipSymbol}/purchase", {
    params: { path: { shipSymbol } },
    body: { symbol: action.tradeSymbol as import("@/lib/api/types").components["schemas"]["TradeSymbol"], units: unitsToBuy },
  });

  if (error) {
    const err = extractApiErrorMeta(error);
    logger.error("Buy failed", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      units: unitsToBuy,
      message: err.message,
    });
    if (action.isPrimary) {
      return failedTick(`TRADE BUY ${action.tradeSymbol} failed: ${err.message}`, err.code);
    }
    // Supplemental buy failure — skip it, remove sell legs for it
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
    );
    removeGoodFromFutureLegs(meta, meta.currentLegIndex, action.tradeSymbol, "SELL");
    persistTradeTaskMeta(task.id, meta);
    return "continue";
  }

  if (data) {
    recordCreditEvent({
      resetDate: ctx.resetDate.toISOString(),
      shipSymbol,
      eventType: "BUY",
      tradeSymbol: action.tradeSymbol,
      units: unitsToBuy,
      creditDelta: -data.data.transaction.totalPrice,
      creditsAfter: data.data.agent.credits,
      waypointSymbol: ship.nav.waypointSymbol,
    });

    // Market snapshot is already saved from the pre-buy live price fetch
    // (the GET /market call before this purchase). No additional save needed here.

    logger.info("Purchased trade goods", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      units: unitsToBuy,
      totalPrice: data.data.transaction.totalPrice,
      isPrimary: action.isPrimary,
    });
  }

  meta.lowCreditRetries = 0;

  const remainingUnits = action.units - unitsToBuy;
  if (remainingUnits > 0) {
    // Partial buy — market tradeVolume limit capped this batch.
    // Update the action's remaining units in place so the next tick picks it
    // up again.  nextPendingBuyAction returns this action as long as
    // inCargo.units < action.units, which will be true until fully purchased.
    const legActions = meta.legs[meta.currentLegIndex].actions;
    const idx = legActions.findIndex(
      (a) => a.action === "BUY" && a.tradeSymbol === action.tradeSymbol
    );
    if (idx !== -1) {
      legActions[idx] = { ...legActions[idx], units: remainingUnits };
    }
    logger.info("Partial buy — will continue next tick", {
      shipSymbol,
      taskId: task.id,
      tradeSymbol: action.tradeSymbol,
      boughtThisBatch: unitsToBuy,
      remainingUnits,
      tradeVolume,
    });
  } else {
    // Fully purchased — remove the BUY action from the leg.
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "BUY" && a.tradeSymbol === action.tradeSymbol)
    );
  }
  persistTradeTaskMeta(task.id, meta);

  updateTag("my-ships");
  updateTag("my-agent");
  return "continue";
}

// ─── SELL action ──────────────────────────────────────────────────────────────

async function executeSellAction(params: {
  ship: Ship;
  task: FleetTask;
  meta: TradeTaskMeta;
  action: TradeGoodAction;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  shipSymbol: string;
}): Promise<TickResult> {
  const { ship, task, meta, action, client, ctx, shipSymbol } = params;

  const cargoItem = ship.cargo.inventory.find((item) => item.symbol === action.tradeSymbol);
  if (!cargoItem || cargoItem.units <= 0) {
    // Already sold or never bought — remove from leg
    meta.legs[meta.currentLegIndex].actions = meta.legs[meta.currentLegIndex].actions.filter(
      (a) => !(a.action === "SELL" && a.tradeSymbol === action.tradeSymbol)
    );
    persistTradeTaskMeta(task.id, meta);
    return "continue";
  }

  const outcome = await sellCargoAtCurrentWaypoint({
    ship,
    client,
    ctx,
    taskId: task.id,
    taskLabel: "TRADE",
    shipSymbol,
    tradeSymbol: action.tradeSymbol as components["schemas"]["TradeSymbol"],
    unitsPlanned: cargoItem.units,
  });

  switch (outcome.kind) {
    case "RETRY_LATER":
      logger.warn("Sell rate limited, retrying next tick", {
        shipSymbol,
        taskId: task.id,
        tradeSymbol: action.tradeSymbol,
      });
      return "continue";

    case "RETRY_SMALLER":
      // The market accepted the good but not our batch size. Next tick fetches
      // fresh live tradeVolume and caps automatically — no state change here.
      logger.info(
        "Sell batch capped by market tradeVolume — will resume next tick",
        {
          shipSymbol,
          taskId: task.id,
          tradeSymbol: action.tradeSymbol,
          suggestedUnits: outcome.suggestedUnits,
        }
      );
      return "continue";

    case "NOT_LISTED":
      logger.warn("Market no longer accepts this good for selling, rerouting", {
        shipSymbol,
        taskId: task.id,
        tradeSymbol: action.tradeSymbol,
        waypointSymbol: ship.nav.waypointSymbol,
        reason: outcome.reason,
      });
      return handleUnsellableGood({
        ship,
        task,
        meta,
        action,
        ctx,
        shipSymbol,
        units: cargoItem.units,
      });

    case "FAILED":
      logger.error("Sell error in TRADE task", {
        shipSymbol,
        taskId: task.id,
        tradeSymbol: action.tradeSymbol,
        message: outcome.message,
      });
      return failedTick(
        `TRADE SELL ${action.tradeSymbol} failed: ${outcome.message}`,
        outcome.code
      );

    case "SOLD": {
      if (outcome.unitsSold > 0) {
        logger.info("Sold trade goods", {
          shipSymbol,
          taskId: task.id,
          tradeSymbol: action.tradeSymbol,
          units: outcome.unitsSold,
          totalPrice: outcome.totalPrice,
          isPrimary: action.isPrimary,
          remainingUnits: outcome.remainingCargoUnits,
        });
      }

      // Only remove the sell action once all cargo for this good has been sold.
      // Otherwise leave it in place so the next tick continues selling in batches.
      if (outcome.remainingCargoUnits <= 0) {
        meta.legs[meta.currentLegIndex].actions = meta.legs[
          meta.currentLegIndex
        ].actions.filter(
          (a) => !(a.action === "SELL" && a.tradeSymbol === action.tradeSymbol)
        );
      }
      persistTradeTaskMeta(task.id, meta);

      updateTag("my-ships");
      updateTag("my-agent");
      return "continue";
    }
  }
}

// ─── Unsellable good fallback ─────────────────────────────────────────────────

async function handleUnsellableGood(params: {
  ship: Ship;
  task: FleetTask;
  meta: TradeTaskMeta;
  action: TradeGoodAction;
  ctx: ExecuteContext;
  shipSymbol: string;
  units: number;
}): Promise<TickResult> {
  const { ship, task, meta, action, ctx, shipSymbol, units } = params;

  const outcome = await handleUnsellableCargoStep({
    ship,
    ctx,
    taskId: task.id,
    taskLabel: "TRADE",
    shipSymbol,
    tradeSymbol: action.tradeSymbol,
    units,
    excludeWaypointSymbols: [ship.nav.waypointSymbol],
  });

  switch (outcome.kind) {
    case "REROUTE": {
      // Cap sellUnits to the target market's snapshot trade volume so the new
      // sell leg is sized correctly. executeSellAction handles any remaining
      // units in subsequent ticks.
      const altSnapshot = getLatestMarketSnapshot(
        outcome.newWaypoint,
        ctx.resetDate
      );
      const altGood = altSnapshot?.tradeGoods?.find(
        (g) =>
          g.symbol === action.tradeSymbol &&
          (g.type === "IMPORT" || g.type === "EXCHANGE")
      );
      const altTradeVolume = altGood ? Number(altGood.tradeVolume) : undefined;
      const sellUnits =
        Number.isFinite(altTradeVolume) && (altTradeVolume ?? 0) > 0
          ? Math.min(units, altTradeVolume!)
          : units;

      const newSellLeg: TradeLeg = {
        waypointSymbol: outcome.newWaypoint,
        actions: [
          {
            tradeSymbol: action.tradeSymbol,
            units: sellUnits,
            action: "SELL",
            expectedPrice: outcome.expectedSellPricePerUnit,
            isPrimary: action.isPrimary,
          },
        ],
      };

      meta.legs[meta.currentLegIndex].actions = meta.legs[
        meta.currentLegIndex
      ].actions.filter(
        (a) => !(a.action === "SELL" && a.tradeSymbol === action.tradeSymbol)
      );
      meta.legs.splice(meta.currentLegIndex + 1, 0, newSellLeg);
      persistTradeTaskMeta(task.id, meta);
      return "continue";
    }

    case "KEEP_PROTECTED": {
      // Contract cargo — remove the sell action so this trade task advances;
      // the deliver-contract assigner will pick the cargo up next idle tick.
      meta.legs[meta.currentLegIndex].actions = meta.legs[
        meta.currentLegIndex
      ].actions.filter(
        (a) => !(a.action === "SELL" && a.tradeSymbol === action.tradeSymbol)
      );
      persistTradeTaskMeta(task.id, meta);
      logger.info(
        "Retained contract-protected cargo; skipping sell for deliver handoff",
        {
          shipSymbol,
          taskId: task.id,
          tradeSymbol: action.tradeSymbol,
          units,
        }
      );
      updateTag("my-ships");
      return "continue";
    }

    case "JETTISONED":
    case "JETTISON_FAILED": {
      meta.legs[meta.currentLegIndex].actions = meta.legs[
        meta.currentLegIndex
      ].actions.filter(
        (a) => !(a.action === "SELL" && a.tradeSymbol === action.tradeSymbol)
      );
      persistTradeTaskMeta(task.id, meta);
      updateTag("my-ships");
      return "continue";
    }
  }
}

// ─── Utility ─────────────────────────────────────────────────────────────────

/**
 * Remove all actions of a given type for a trade symbol from legs after the
 * current one. Used when a BUY is skipped to clean up orphaned SELL legs.
 */
function removeGoodFromFutureLegs(
  meta: TradeTaskMeta,
  currentLegIndex: number,
  tradeSymbol: string,
  actionType: "BUY" | "SELL"
): void {
  for (let i = currentLegIndex + 1; i < meta.legs.length; i++) {
    meta.legs[i].actions = meta.legs[i].actions.filter(
      (a) => !(a.action === actionType && a.tradeSymbol === tradeSymbol)
    );
  }
  // Remove now-empty legs (but keep the last sell leg even if empty to avoid skipping)
  meta.legs = meta.legs.filter((leg, i) => {
    if (i <= currentLegIndex) return true;
    return leg.actions.length > 0;
  });
}
