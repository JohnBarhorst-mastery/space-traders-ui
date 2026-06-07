import "server-only";

import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import type {
  FleetTask,
  TickContext,
  TickResult,
  TickFailureResult,
  MineTaskMeta,
  HaulTaskMeta,
  SellTaskMeta,
  JettisonTaskMeta,
  SiphonTaskMeta,
  SurveyTaskMeta,
  DeliverContractMeta,
  RefuelTaskMeta,
  RepairTaskMeta,
  AcquirePricingDataTaskMeta,
  LegacyScanMarketTaskMeta,
  PricingDataRouteTarget,
  PurchaseTaskMeta,
} from "@/lib/automation/types";
import { decideMineStep } from "@/lib/automation/tasks/mine-policy";
import { decideHaulStep } from "@/lib/automation/tasks/haul-policy";
import { decideRefuelStep } from "@/lib/automation/tasks/refuel-policy";
import { decideAcquirePricingDataStep } from "@/lib/automation/tasks/scan-market-policy";
import { decideSellStep } from "@/lib/automation/tasks/sell-policy";
import { decideSiphonStep } from "@/lib/automation/tasks/siphon-policy";
import { decideSurveyStep } from "@/lib/automation/tasks/survey-policy";
import { decideDeliverContractStep } from "@/lib/automation/tasks/deliver-contract-policy";
import { decidePurchaseStep } from "@/lib/automation/tasks/purchase-policy";
import { decideRepairStep } from "@/lib/automation/tasks/repair-policy";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  getCooldownRemaining,
  canSiphon,
  canSurvey,
  hasSurveyor,
  hasOreRefinery,
} from "@/lib/ship-capabilities";
import {
  siphonResources,
  createSurvey,
  jettisonCargo,
} from "@/lib/actions/ships";
import { purchaseShip } from "@/lib/actions/shipyard";
import {
  updateNextTickAt,
  recordCreditEvent,
  updateFleetTaskMetadata,
  getMinersAtWaypoint,
  getFleetTask,
} from "@/lib/db/fleet";
import { saveMarketSnapshot } from "@/lib/db/market";
import { getMarket } from "@/lib/api/queries/market";
import { getShipyard } from "@/lib/api/queries/shipyard";
import { pickBestSurvey, storedSurveyToApiSurvey } from "@/lib/mining-utils";
import {
  getSurveysForWaypoint,
  deleteSurveyBySignature,
  saveSurveys,
} from "@/lib/db/surveys";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { safeRevalidateTag } from "@/lib/cache/safe-revalidate-tag";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";
import { getNearestReachableFuelSource } from "@/lib/automation/market-intelligence";

type Ship = components["schemas"]["Ship"];

const tickShipLogger = createAutomationLogger("tickShip");
const tickHaulLogger = createAutomationLogger("tickHaul");
const tickJettisonLogger = createAutomationLogger("tickJettison");
const tickPurchaseLogger = createAutomationLogger("tickPurchase");

function updateTag(tag: string): void {
  safeRevalidateTag(tag);
}

const ORE_REFINING_RECIPES: Array<{
  raw: components["schemas"]["TradeSymbol"];
  produce: Extract<
    components["schemas"]["TradeSymbol"],
    "IRON" | "COPPER" | "SILVER" | "GOLD" | "ALUMINUM" | "PLATINUM" | "URANITE" | "MERITIUM"
  >;
}> = [
  { raw: "IRON_ORE", produce: "IRON" },
  { raw: "COPPER_ORE", produce: "COPPER" },
  { raw: "SILVER_ORE", produce: "SILVER" },
  { raw: "GOLD_ORE", produce: "GOLD" },
  { raw: "ALUMINUM_ORE", produce: "ALUMINUM" },
  { raw: "PLATINUM_ORE", produce: "PLATINUM" },
  { raw: "URANITE_ORE", produce: "URANITE" },
  { raw: "MERITIUM_ORE", produce: "MERITIUM" },
];

function pickRefineProduce(ship: Ship):
  | Extract<
      components["schemas"]["TradeSymbol"],
      "IRON" | "COPPER" | "SILVER" | "GOLD" | "ALUMINUM" | "PLATINUM" | "URANITE" | "MERITIUM"
    >
  | null {
  for (const recipe of ORE_REFINING_RECIPES) {
    const units = ship.cargo.inventory.find((i) => i.symbol === recipe.raw)?.units ?? 0;
    if (units >= 100) return recipe.produce;
  }
  return null;
}

function shouldRetrySellError(message: string): boolean {
  return message.includes("Rate limit");
}

function shouldJettisonAfterSellError(message: string): boolean {
  const msg = message.toLowerCase();
  return (
    msg.includes("market") ||
    msg.includes("trade volume") ||
    msg.includes("not accepted") ||
    msg.includes("cannot be sold")
  );
}

function extractApiErrorMeta(error: unknown): { message: string; code?: number } {
  if (
    typeof error === "object" &&
    error !== null &&
    "error" in error &&
    typeof (error as { error?: { message?: unknown } }).error?.message === "string"
  ) {
    const raw = error as { error: { message: string; code?: unknown } };
    const code = typeof raw.error.code === "number" ? raw.error.code : undefined;
    return { message: raw.error.message, code };
  }

  return { message: formatApiError(error) };
}

function failedTick(reason: string, code?: number) {
  return {
    status: "failed" as const,
    reason: code ? `${reason} code=${code}` : reason,
    failureKeyHint: code ? `API_${code}` : undefined,
  };
}

type DesiredNavStatus = Extract<components["schemas"]["ShipNavStatus"], "IN_ORBIT" | "DOCKED">;

type TravelPlan = {
  waypointSymbol: string;
  flightMode: components["schemas"]["ShipNavFlightMode"];
  kind: "TARGET" | "REFUEL_STOP";
};

function planSameSystemTravelLeg(
  ship: Ship,
  targetWaypoint: string,
  ctx: TickContext
): TravelPlan | { blockedReason: string } {
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);
  if (!waypoints) {
    return {
      waypointSymbol: targetWaypoint,
      flightMode: ship.nav.flightMode,
      kind: "TARGET",
    };
  }

  const target = waypoints.find((wp) => wp.symbol === targetWaypoint);
  if (!target) {
    return {
      blockedReason: `target waypoint ${targetWaypoint} not found in ${ship.nav.systemSymbol}`,
    };
  }

  const fuelToTarget = estimateFuelToWaypoint(
    ship,
    targetWaypoint,
    ctx,
    ship.nav.flightMode
  );
  if (fuelToTarget !== null && fuelToTarget <= ship.fuel.current) {
    return {
      waypointSymbol: targetWaypoint,
      flightMode: ship.nav.flightMode,
      kind: "TARGET",
    };
  }

  const fuelToTargetDrift = estimateFuelToWaypoint(
    ship,
    targetWaypoint,
    ctx,
    "DRIFT"
  );
  if (fuelToTargetDrift !== null && fuelToTargetDrift <= ship.fuel.current) {
    return {
      waypointSymbol: targetWaypoint,
      flightMode: "DRIFT",
      kind: "TARGET",
    };
  }

  const reachableFuel = getNearestReachableFuelSource(ship, waypoints, ctx.resetDate);
  if (!reachableFuel) {
    return {
      blockedReason:
        "insufficient fuel to reach destination and no reachable fuel source",
    };
  }

  const fuelToFuelCurrent = estimateFuelToWaypoint(
    ship,
    reachableFuel.symbol,
    ctx,
    ship.nav.flightMode
  );
  if (fuelToFuelCurrent !== null && fuelToFuelCurrent <= ship.fuel.current) {
    return {
      waypointSymbol: reachableFuel.symbol,
      flightMode: ship.nav.flightMode,
      kind: "REFUEL_STOP",
    };
  }

  const fuelToFuelDrift = estimateFuelToWaypoint(
    ship,
    reachableFuel.symbol,
    ctx,
    "DRIFT"
  );
  if (fuelToFuelDrift !== null && fuelToFuelDrift <= ship.fuel.current) {
    return {
      waypointSymbol: reachableFuel.symbol,
      flightMode: "DRIFT",
      kind: "REFUEL_STOP",
    };
  }

  return {
    blockedReason:
      "unable to route to destination or fuel source with available fuel",
  };
}

async function runInPlaceTravelRefuel(
  ship: Ship,
  client: ReturnType<typeof createApiClient>,
  taskLabel: string
): Promise<"continue" | TickFailureResult> {
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      const err = extractApiErrorMeta(error);
      return failedTick(
        `${taskLabel} dock for refuel stop failed: ${err.message}`,
        err.code
      );
    }
    updateTag("my-ships");
    return "continue";
  }

  const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    const hasFuelCargo = ship.cargo.inventory.some(
      (item) => item.symbol === "FUEL" && item.units > 0
    );

    if (hasFuelCargo) {
      const { error: cargoRefuelErr } = await client.POST(
        "/my/ships/{shipSymbol}/refuel",
        {
          params: { path: { shipSymbol } },
          body: { fromCargo: true },
        }
      );

      if (!cargoRefuelErr) {
        updateTag("my-ships");
        return "continue";
      }

      const cargoErr = extractApiErrorMeta(cargoRefuelErr);
      return failedTick(
        `${taskLabel} refuel stop failed: ${err.message}; ${cargoErr.message}`,
        cargoErr.code ?? err.code
      );
    }

    return failedTick(`${taskLabel} refuel stop failed: ${err.message}`, err.code);
  }

  updateTag("my-ships");
  updateTag("my-agent");
  return "continue";
}

async function advanceTravelToWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: TickContext;
  targetWaypoint: string;
  taskLabel: string;
}): Promise<"arrived" | "continue" | TickFailureResult> {
  const { ship, client, ctx, targetWaypoint, taskLabel } = params;
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

  if (ship.nav.waypointSymbol === targetWaypoint) return "arrived";

  const planned = planSameSystemTravelLeg(ship, targetWaypoint, ctx);
  if ("blockedReason" in planned) {
    return failedTick(`${taskLabel} travel blocked: ${planned.blockedReason}`);
  }

  if (
    planned.kind === "REFUEL_STOP" &&
    planned.waypointSymbol === ship.nav.waypointSymbol
  ) {
    return runInPlaceTravelRefuel(ship, client, taskLabel);
  }

  if (ship.nav.status === "DOCKED") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      const err = extractApiErrorMeta(error);
      return failedTick(`${taskLabel} orbit failed: ${err.message}`, err.code);
    }
    updateTag("my-ships");
    return "continue";
  }

  if (ship.nav.flightMode !== planned.flightMode) {
    const { error } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
      params: { path: { shipSymbol } },
      body: { flightMode: planned.flightMode },
    });
    if (error) {
      const err = extractApiErrorMeta(error);
      return failedTick(
        `${taskLabel} set flight mode ${planned.flightMode} failed: ${err.message}`,
        err.code
      );
    }
    updateTag("my-ships");
    return "continue";
  }

  const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
    params: { path: { shipSymbol } },
    body: { waypointSymbol: planned.waypointSymbol },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    return failedTick(
      `${taskLabel} navigate to ${planned.waypointSymbol} failed: ${err.message}`,
      err.code
    );
  }
  updateTag("my-ships");
  return "continue";
}

async function ensureShipStatusAtWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  targetWaypoint: string;
  desiredStatus: DesiredNavStatus;
  taskLabel: string;
}): Promise<"arrived" | "continue" | TickFailureResult> {
  const { ship, client, targetWaypoint, desiredStatus, taskLabel } = params;
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

  if (ship.nav.waypointSymbol !== targetWaypoint) {
    return failedTick(
      `${taskLabel} posture requires ${targetWaypoint} but ship is at ${ship.nav.waypointSymbol}`
    );
  }

  if (desiredStatus === "DOCKED") {
    if (ship.nav.status === "DOCKED") return "arrived";

    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      const err = extractApiErrorMeta(error);
      return failedTick(
        `${taskLabel} dock at ${targetWaypoint} failed: ${err.message}`,
        err.code
      );
    }
    updateTag("my-ships");
    return "continue";
  }

  if (ship.nav.status === "IN_ORBIT") return "arrived";

  const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    return failedTick(
      `${taskLabel} orbit at ${targetWaypoint} failed: ${err.message}`,
      err.code
    );
  }
  updateTag("my-ships");
  return "continue";
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Return the Waypoint object for the ship's current nav position using the
 * SQLite waypoint cache. Returns null when the system cache is not populated.
 */
function getCurrentWaypoint(ship: Ship, ctx: TickContext) {
  const waypoints = getCachedSystemWaypoints(
    ship.nav.systemSymbol,
    ctx.resetDate
  );
  if (!waypoints) return null;
  return waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol) ?? null;
}

function estimateFuelToWaypoint(
  ship: Ship,
  targetWaypoint: string,
  ctx: TickContext,
  mode: components["schemas"]["ShipNavFlightMode"]
): number | null {
  if (ship.nav.waypointSymbol === targetWaypoint) return 0;
  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);
  if (!waypoints) return null;

  const from = waypoints.find((wp) => wp.symbol === ship.nav.waypointSymbol);
  const to = waypoints.find((wp) => wp.symbol === targetWaypoint);
  if (!from || !to) return null;

  const dist = calcDistance(from.x, from.y, to.x, to.y);
  return calcFuelCost(dist, mode);
}

// ─── Task tick handlers ───────────────────────────────────────────────────────

/**
 * Returns the timestamp (ms) when the ship will next be ready for a tick.
 * Uses cooldown expiry or transit arrival from the already-fetched ship payload.
 * Zero = ready immediately.
 */
function calcNextTickAt(ship: Ship): number {
  const cooldownMs = getCooldownRemaining(ship) * 1000;
  if (ship.nav.status === "IN_TRANSIT") {
    const arrival = new Date(ship.nav.route.arrival).getTime();
    return Math.max(Date.now() + cooldownMs, arrival + 500);
  }
  return cooldownMs > 0 ? Date.now() + cooldownMs : 0;
}

async function tickMine(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as MineTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const surveys = getSurveysForWaypoint(ship.nav.waypointSymbol);
  const bestSurvey = meta.depositSymbol
    ? pickBestSurvey(surveys, meta.depositSymbol)
    : null;

  const decision = decideMineStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    hasBestSurvey: Boolean(bestSurvey),
    canSurveyAtWaypoint: Boolean(currentWaypoint && canSurvey(ship, currentWaypoint)),
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "FAIL_LOW_FUEL":
      tickShipLogger.warn("Fuel low - failing MINE to trigger REFUEL", {
        shipSymbol,
        taskType: "MINE",
        fuelPercent: Math.round(decision.fuelFraction * 100),
      });
      return "failed";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "MINE",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "MINE",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
    case "WAIT_FOR_HAULER":
      return "continue";

    case "SET_WAITING_FOR_HAULER":
      updateFleetTaskMetadata(task.id, { ...meta, waitingForHauler: true });
      return "continue";

    case "COMPLETE":
      return "complete";

    case "EXTRACT_WITH_SURVEY": {
      if (!bestSurvey) return "continue";

      const { error } = await client.POST(
        "/my/ships/{shipSymbol}/extract/survey",
        {
          params: { path: { shipSymbol } },
          body: storedSurveyToApiSurvey(bestSurvey),
        }
      );
      if (error) {
        const errMsg = formatApiError(error);
        if (
          errMsg.toLowerCase().includes("exhaust") ||
          errMsg.toLowerCase().includes("expir")
        ) {
          deleteSurveyBySignature(bestSurvey.signature);
          return "continue";
        }
        tickShipLogger.error("Extract with survey error", {
          shipSymbol,
          taskType: "MINE",
          message: errMsg,
        });
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    }

    case "CREATE_SURVEY": {
      const { data, error } = await client.POST("/my/ships/{shipSymbol}/survey", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Survey error", {
          shipSymbol,
          taskType: "MINE",
          message: formatApiError(error),
        });
        return "failed";
      }
      saveSurveys(data.data.surveys);
      updateTag("my-ships");
      return "continue";
    }

    case "EXTRACT": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/extract", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Extract error", {
          shipSymbol,
          taskType: "MINE",
          message: formatApiError(error),
        });
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    }

    default:
      return "continue";
  }
}

async function tickHaul(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as HaulTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const singleRunMode = meta.singleRun === true;

  const nonFuelCargoUnits = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL")
    .reduce((sum, item) => sum + item.units, 0);
  const singleRunCollectedCargo =
    meta.singleRunCollectedCargo === true || nonFuelCargoUnits > 0;

  if (singleRunMode && singleRunCollectedCargo && !meta.singleRunCollectedCargo) {
    updateFleetTaskMetadata(task.id, {
      ...meta,
      singleRunCollectedCargo: true,
    });
  }

  const waitingMiners = getMinersAtWaypoint(meta.miningWaypoint, {
    waitingOnly: true,
  });

  const sellItem = ship.cargo.inventory.find(
    (item) => item.symbol !== "FUEL" && item.units > 0
  );
  const decision = decideHaulStep({
    ship,
    meta,
    waitingMinersCount: waitingMiners.length,
    nonFuelCargoUnits,
    singleRunCollectedCargo,
    hasSellableCargo: Boolean(sellItem),
    refineProduce: hasOreRefinery(ship) ? pickRefineProduce(ship) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "HAUL",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "HAUL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "PICKUP_FROM_MINERS": {
      for (const miner of waitingMiners) {
        const { data: minerData, error: minerErr } = await client.GET(
          "/my/ships/{shipSymbol}",
          {
            params: { path: { shipSymbol: miner.shipSymbol } },
          }
        );
        if (minerErr || !minerData) continue;

        const minerShip = minerData.data;
        if (minerShip.nav.waypointSymbol !== meta.miningWaypoint) continue;
        if (minerShip.nav.status !== ship.nav.status) continue;

        const transferable = minerShip.cargo.inventory.find((item) => item.units > 0);
        if (!transferable) continue;

        const freeSpace = Math.max(0, ship.cargo.capacity - ship.cargo.units);
        if (freeSpace <= 0) break;

        const units = Math.min(transferable.units, freeSpace);
        const { error: transferErr } = await client.POST(
          "/my/ships/{shipSymbol}/transfer",
          {
            params: { path: { shipSymbol: miner.shipSymbol } },
            body: {
              tradeSymbol: transferable.symbol,
              units,
              shipSymbol,
            },
          }
        );
        if (transferErr) {
          tickHaulLogger.warn("Transfer from miner failed", {
            shipSymbol,
            taskType: "HAUL",
            sourceShipSymbol: miner.shipSymbol,
            message: formatApiError(transferErr),
          });
          continue;
        }

        if (singleRunMode && !meta.singleRunCollectedCargo) {
          updateFleetTaskMetadata(task.id, {
            ...meta,
            singleRunCollectedCargo: true,
          });
        }

        const minerTask = getFleetTask(miner.mineTaskId);
        if (minerTask) {
          const minerMeta = JSON.parse(minerTask.metadata) as MineTaskMeta;
          updateFleetTaskMetadata(minerTask.id, {
            ...minerMeta,
            waitingForHauler: false,
          });
        }

        updateTag("my-ships");
        return "continue";
      }

      return "continue";
    }

    case "REFINE": {
      const { data: refineData, error: refineErr } = await client.POST(
        "/my/ships/{shipSymbol}/refine",
        {
          params: { path: { shipSymbol } },
          body: { produce: decision.produce },
        }
      );

      if (!refineErr && refineData) {
        updateTag("my-ships");
      }

      return "continue";
    }

    case "SELL": {
      if (!sellItem) return "continue";

      const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
        params: { path: { shipSymbol } },
        body: { symbol: sellItem.symbol, units: sellItem.units },
      });
      if (error) {
        const message = formatApiError(error);
        if (shouldRetrySellError(message)) {
          tickHaulLogger.warn("Sell retry", {
            shipSymbol,
            taskType: "HAUL",
            message,
          });
          return "continue";
        }

        if (shouldJettisonAfterSellError(message)) {
          const jettison = await jettisonCargo(
            shipSymbol,
            sellItem.symbol,
            sellItem.units
          );
          if (!jettison.error) {
            tickHaulLogger.warn("Jettison fallback after sell failure", {
              shipSymbol,
              taskType: "HAUL",
              tradeSymbol: sellItem.symbol,
              message,
            });
            return "continue";
          }
        }

        tickHaulLogger.error("Sell error", {
          shipSymbol,
          taskType: "HAUL",
          message,
        });
        return "failed";
      }

      recordCreditEvent({
        resetDate: ctx.resetDate.toISOString(),
        shipSymbol,
        eventType: "SELL",
        tradeSymbol: sellItem.symbol,
        units: sellItem.units,
        creditDelta: data.data.transaction.totalPrice,
        creditsAfter: data.data.agent.credits,
        waypointSymbol: ship.nav.waypointSymbol,
      });

      updateTag("my-ships");
      updateTag("my-agent");
      return "continue";
    }

    case "COMPLETE":
      return "complete";

    case "WAIT":
    default:
      return "continue";
  }
}

async function tickSiphon(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SiphonTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const decision = decideSiphonStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    canSiphonAtWaypoint: currentWaypoint ? canSiphon(ship, currentWaypoint) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "FAIL_LOW_FUEL":
      tickShipLogger.warn("Fuel low - failing SIPHON to trigger REFUEL", {
        shipSymbol,
        taskType: "SIPHON",
        fuelPercent: Math.round(decision.fuelFraction * 100),
      });
      return "failed";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "SIPHON",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "SIPHON",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
      return "continue";

    case "COMPLETE":
      return "complete";

    case "FAIL_CANNOT_SIPHON":
      tickShipLogger.error("Cannot siphon at waypoint", {
        shipSymbol,
        taskType: "SIPHON",
        waypointSymbol: ship.nav.waypointSymbol,
      });
      return "failed";

    case "SIPHON": {
      const response = await siphonResources(shipSymbol);
      if (response.error) {
        tickShipLogger.error("Siphon error", {
          shipSymbol,
          taskType: "SIPHON",
          message: response.error,
        });
        return "failed";
      }

      const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
      if (cooldownSecs > 0) {
        updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
      }

      return "continue";
    }

    default:
      return "continue";
  }
}

async function tickSurvey(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SurveyTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const decision = decideSurveyStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    hasSurveyorMount: hasSurveyor(ship),
    canSurveyAtWaypoint: currentWaypoint ? canSurvey(ship, currentWaypoint) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "SURVEY",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "SURVEY",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
      return "continue";

    case "FAIL_NO_SURVEYOR":
      tickShipLogger.error("No surveyor mount - cannot SURVEY", {
        shipSymbol,
        taskType: "SURVEY",
      });
      return "failed";

    case "FAIL_CANNOT_SURVEY":
      tickShipLogger.error("Cannot survey at waypoint", {
        shipSymbol,
        taskType: "SURVEY",
        waypointSymbol: ship.nav.waypointSymbol,
      });
      return "failed";

    case "SURVEY": {
      const response = await createSurvey(shipSymbol);
      if (response.error) {
        tickShipLogger.error("Survey error", {
          shipSymbol,
          taskType: "SURVEY",
          message: response.error,
        });
        return "failed";
      }

      const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
      if (cooldownSecs > 0) {
        updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
      }

      return "complete";
    }

    default:
      return "continue";
  }
}

async function tickSell(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SellTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const decision = decideSellStep({
    ship,
    targetMarket: meta.targetMarket,
    tradeSymbols: meta.tradeSymbols,
    refineProduce: hasOreRefinery(ship) ? pickRefineProduce(ship) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "SELL",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "SELL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "REFINE": {
      const { data: refineData, error: refineErr } = await client.POST(
        "/my/ships/{shipSymbol}/refine",
        {
          params: { path: { shipSymbol } },
          body: { produce: decision.produce },
        }
      );

      if (!refineErr && refineData) {
        updateTag("my-ships");
        return "continue";
      }

      return "continue";
    }

    case "COMPLETE":
      return "complete";

    case "SELL": {
      const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
        params: { path: { shipSymbol } },
        body: { symbol: decision.tradeSymbol, units: decision.units },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        const message = err.message;
        if (shouldRetrySellError(message)) {
          tickShipLogger.warn("Sell retry", {
            shipSymbol,
            taskType: "SELL",
            message,
          });
          return "continue";
        }

        if (shouldJettisonAfterSellError(message)) {
          const jettison = await jettisonCargo(
            shipSymbol,
            decision.tradeSymbol,
            decision.units
          );
          if (!jettison.error) {
            tickShipLogger.warn("Jettison fallback after sell failure", {
              shipSymbol,
              taskType: "SELL",
              tradeSymbol: decision.tradeSymbol,
              message,
            });
            return "continue";
          }
        }

        tickShipLogger.error("Sell error", {
          shipSymbol,
          taskType: "SELL",
          message,
        });
        return failedTick(
          `SELL ${decision.tradeSymbol} failed: ${message}`,
          err.code
        );
      }

      if (data) {
        recordCreditEvent({
          resetDate: ctx.resetDate.toISOString(),
          shipSymbol,
          eventType: "SELL",
          tradeSymbol: decision.tradeSymbol,
          units: decision.units,
          creditDelta: data.data.transaction.totalPrice,
          creditsAfter: data.data.agent.credits,
          waypointSymbol: ship.nav.waypointSymbol,
        });

        if ("tradeGoods" in data.data && data.data.tradeGoods) {
          saveMarketSnapshot({
            symbol: ship.nav.waypointSymbol,
            exports: [],
            imports: [],
            exchange: [],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            tradeGoods: (data.data as any).tradeGoods,
          });
        }
      }

      updateTag("my-ships");
      updateTag("my-agent");
      return "continue";
    }

    default:
      return "continue";
  }
}

async function tickJettison(
  ship: Ship,
  task: FleetTask,
  _ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as JettisonTaskMeta;
  const targetSet =
    meta.tradeSymbols && meta.tradeSymbols.length > 0
      ? new Set(meta.tradeSymbols)
      : null;
  const keepSet = new Set(meta.keepSymbols ?? []);

  const nextItem = ship.cargo.inventory.find((item) => {
    if (item.symbol === "FUEL") return false;
    if (keepSet.has(item.symbol)) return false;
    if (targetSet && !targetSet.has(item.symbol)) return false;
    return item.units > 0;
  });

  if (!nextItem) return "complete";

  const result = await jettisonCargo(ship.symbol, nextItem.symbol, nextItem.units);
  if (result.error) {
    tickJettisonLogger.error("Jettison error", {
      shipSymbol: ship.symbol,
      taskType: "JETTISON",
      tradeSymbol: nextItem.symbol,
      units: nextItem.units,
      message: result.error,
    });
    return "failed";
  }

  tickJettisonLogger.info("Jettisoned cargo", {
    shipSymbol: ship.symbol,
    taskType: "JETTISON",
    tradeSymbol: nextItem.symbol,
    units: nextItem.units,
  });
  return "continue";
}

async function tickDeliverContract(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as DeliverContractMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const decision = decideDeliverContractStep({ ship, meta });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "DELIVER_CONTRACT",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "DELIVER_CONTRACT",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "FAIL_NO_CARGO":
      tickShipLogger.error("No cargo to deliver", {
        shipSymbol,
        taskType: "DELIVER_CONTRACT",
        tradeSymbol: meta.tradeSymbol,
        contractId: meta.contractId,
      });
      return "failed";

    case "DELIVER": {
      const { data, error } = await client.POST(
        "/my/contracts/{contractId}/deliver",
        {
          params: { path: { contractId: meta.contractId } },
          body: {
            shipSymbol,
            tradeSymbol: meta.tradeSymbol,
            units: decision.units,
          },
        }
      );
      if (error) {
        tickShipLogger.error("Deliver contract error", {
          shipSymbol,
          taskType: "DELIVER_CONTRACT",
          contractId: meta.contractId,
          tradeSymbol: meta.tradeSymbol,
          message: formatApiError(error),
        });
        return "failed";
      }

      ctx.onContractStateChanged?.();

      updateTag("my-contracts");
      updateTag("my-ships");

      const contract = data.data.contract;
      const isFulfilled =
        contract.terms.deliver?.every(
          (d) => d.unitsFulfilled >= d.unitsRequired
        ) ?? false;

      return isFulfilled ? "complete" : "continue";
    }

    default:
      return "continue";
  }
}

async function tickRefuel(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as RefuelTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const fuelNeededCurrent = estimateFuelToWaypoint(
    ship,
    meta.targetWaypoint,
    ctx,
    ship.nav.flightMode
  );

  const decision = decideRefuelStep({
    ship,
    targetWaypoint: meta.targetWaypoint,
    fuelNeededInCurrentMode: fuelNeededCurrent,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "REFUEL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "SET_FLIGHT_MODE": {
      const { error: modeErr } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: decision.flightMode },
      });
      if (!modeErr) {
        updateTag("my-ships");
        return "continue";
      }

      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: decision.targetWaypoint },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `REFUEL navigate to ${decision.targetWaypoint} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
      return "continue";
    }

    case "TRAVEL": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: decision.targetWaypoint },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `REFUEL navigate to ${decision.targetWaypoint} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
      return "continue";
    }

    case "REFUEL": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        const hasFuelCargo = ship.cargo.inventory.some(
          (item) => item.symbol === "FUEL" && item.units > 0
        );

        if (hasFuelCargo) {
          const { error: cargoRefuelErr } = await client.POST(
            "/my/ships/{shipSymbol}/refuel",
            {
              params: { path: { shipSymbol } },
              body: { fromCargo: true },
            }
          );

          if (!cargoRefuelErr) {
            if (ship.nav.flightMode !== "CRUISE") {
              await client.PATCH("/my/ships/{shipSymbol}/nav", {
                params: { path: { shipSymbol } },
                body: { flightMode: "CRUISE" },
              });
            }
            updateTag("my-ships");
            return "complete";
          }

          const fallbackErr = extractApiErrorMeta(cargoRefuelErr);
          tickShipLogger.error("Refuel error (market + cargo fallback)", {
            shipSymbol,
            taskType: "REFUEL",
            message: `${err.message}; ${fallbackErr.message}`,
          });
          return failedTick(
            `REFUEL failed (market + cargo fallback): ${err.message}; ${fallbackErr.message}`,
            fallbackErr.code ?? err.code
          );
        }

        tickShipLogger.error("Refuel error", {
          shipSymbol,
          taskType: "REFUEL",
          message: err.message,
        });
        return failedTick(`REFUEL failed: ${err.message}`, err.code);
      }

      if (ship.nav.flightMode !== "CRUISE") {
        await client.PATCH("/my/ships/{shipSymbol}/nav", {
          params: { path: { shipSymbol } },
          body: { flightMode: "CRUISE" },
        });
      }

      updateTag("my-ships");
      updateTag("my-agent");
      return "complete";
    }

    default:
      return "continue";
  }
}

async function tickRepair(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as RepairTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const decision = decideRepairStep({ ship, meta });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "REPAIR",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "REPAIR",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "REPAIR": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/repair", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Repair error", {
          shipSymbol,
          taskType: "REPAIR",
          message: formatApiError(error),
        });
        return "failed";
      }
      updateTag("my-ships");
      return "complete";
    }

    default:
      return "continue";
  }
}

// ─── ACQUIRE_PRICING_DATA tick ───────────────────────────────────────────────

/**
 * Patrol a deterministic pricing route, collecting market/shipyard snapshots.
 *
 * For each waypoint in the route, gathers both data sources when present.
 * Legacy SCAN_MARKET metadata is supported and upgraded in-place on first scan.
 */
async function tickAcquirePricingData(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const rawMeta = JSON.parse(task.metadata) as
    | AcquirePricingDataTaskMeta
    | LegacyScanMarketTaskMeta;

  const route: PricingDataRouteTarget[] =
    "route" in rawMeta && Array.isArray(rawMeta.route)
      ? rawMeta.route
      : (("waypointRotation" in rawMeta &&
            Array.isArray(rawMeta.waypointRotation)
            ? rawMeta.waypointRotation
            : []) as string[]).map((waypointSymbol) => {
          const waypoint = getCachedSystemWaypoints(
            ship.nav.systemSymbol,
            ctx.resetDate
          )?.find((wp) => wp.symbol === waypointSymbol);

          return {
            waypointSymbol,
            hasMarket: waypoint
              ? waypoint.traits.some((t) => t.symbol === "MARKETPLACE")
              : true,
            hasShipyard: waypoint
              ? waypoint.traits.some((t) => t.symbol === "SHIPYARD")
              : false,
          };
        });

  const routeIndex =
    "routeIndex" in rawMeta && typeof rawMeta.routeIndex === "number"
      ? rawMeta.routeIndex
      : "rotationIndex" in rawMeta && typeof rawMeta.rotationIndex === "number"
      ? rawMeta.rotationIndex
      : 0;

  const client = createApiClient(ctx.token);

  const decision = decideAcquirePricingDataStep({
    route,
    routeIndex,
    shipWaypointSymbol: ship.nav.waypointSymbol,
    shipNavStatus: ship.nav.status,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "SLEEP": {
      updateNextTickAt(ship.symbol, Date.now() + decision.sleepMs);
      return "continue";
    }

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "ACQUIRE_PRICING_DATA",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "ACQUIRE_PRICING_DATA",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "ACQUIRE_PRICING_DATA": {
      const normalizedIndex =
        route.length > 0 ? ((routeIndex % route.length) + route.length) % route.length : 0;
      const target =
        route[normalizedIndex] ??
        route.find((item) => item.waypointSymbol === decision.targetWaypoint);

      if (target?.hasMarket) {
        await getMarket(ctx.token, ship.nav.systemSymbol, decision.targetWaypoint);
      }

      if (target?.hasShipyard) {
        await getShipyard(ctx.token, ship.nav.systemSymbol, decision.targetWaypoint);
      }

      updateFleetTaskMetadata(task.id, {
        route,
        routeIndex: decision.nextRouteIndex,
      });
      updateTag("my-ships");
      return "continue";
    }

    default:
      return "continue";
  }
}

// ─── PURCHASE tick ────────────────────────────────────────────────────────────

/**
 * Travel to a shipyard and purchase a specific ship type.
 * Completes once the purchase succeeds; fails on API error.
 */
async function tickPurchase(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as PurchaseTaskMeta;
  const { targetShipyard, shipType } = meta;
  const client = createApiClient(ctx.token);

  const decision = decidePurchaseStep({ ship, meta });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "PURCHASE",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "PURCHASE",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "PURCHASE": {
      const result = await purchaseShip(
        shipType as components["schemas"]["ShipType"],
        targetShipyard
      );
      if (result.error) {
        return failedTick(`PURCHASE ${shipType} failed: ${result.error}`);
      }

      tickPurchaseLogger.info("Purchased ship", {
        shipSymbol: ship.symbol,
        taskType: "PURCHASE",
        shipType,
        targetWaypoint: targetShipyard,
      });
      return "complete";
    }

    default:
      return "continue";
  }
}

// ─── Main export ───────────────────────────────────────────────────────────────

/**
 * Execute one tick for a ship against its current task.
 *
 * Performs at most one API action per call, then returns.
 * The automation loop calls this every tick for each automated ship.
 */
export async function tickShip(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

  try {
    switch (task.type) {
      case "MINE":
        return await tickMine(ship, task, ctx);
      case "HAUL":
        return await tickHaul(ship, task, ctx);
      case "SIPHON":
        return await tickSiphon(ship, task, ctx);
      case "SURVEY":
        return await tickSurvey(ship, task, ctx);
      case "SELL":
        return await tickSell(ship, task, ctx);
      case "JETTISON":
        return await tickJettison(ship, task, ctx);
      case "DELIVER_CONTRACT":
        return await tickDeliverContract(ship, task, ctx);
      case "REFUEL":
        return await tickRefuel(ship, task, ctx);
      case "REPAIR":
        return await tickRepair(ship, task, ctx);
      case "ACQUIRE_PRICING_DATA":
      case "SCAN_MARKET":
        return await tickAcquirePricingData(ship, task, ctx);
      case "PURCHASE":
        return await tickPurchase(ship, task, ctx);
      default: {
        const exhaustiveCheck: never = task.type;
        tickShipLogger.error("Unknown task type", {
          shipSymbol: ship.symbol,
          taskType: String(exhaustiveCheck),
        });
        return "failed";
      }
    }
  } catch (err) {
    tickShipLogger.error(
      "Unexpected ship tick error",
      { shipSymbol: ship.symbol, taskType: task.type },
      err
    );
    return "failed";
  }
}
