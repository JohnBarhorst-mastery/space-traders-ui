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
  ScanMarketTaskMeta,
  PurchaseTaskMeta,
} from "@/lib/automation/types";
import { decideMineStep } from "@/lib/automation/tasks/mine-policy";
import { decideRefuelStep } from "@/lib/automation/tasks/refuel-policy";
import { decideScanMarketStep } from "@/lib/automation/tasks/scan-market-policy";
import { decideSellStep } from "@/lib/automation/tasks/sell-policy";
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
import { saveMarketSnapshot, getMarketSnapshotAge } from "@/lib/db/market";
import { getMarket } from "@/lib/api/queries/market";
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

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  if (ship.nav.waypointSymbol === targetWaypoint) return "arrived";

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
      console.warn(
        `[tickShip] ${shipSymbol} fuel low (${Math.round(
          decision.fuelFraction * 100
        )}%) — failing MINE to trigger REFUEL`
      );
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

    case "ENSURE_ORBIT": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: "IN_ORBIT",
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
        console.error(`[tickShip] ${shipSymbol} extract/survey error:`, errMsg);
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
        console.error(`[tickShip] ${shipSymbol} survey error:`, formatApiError(error));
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
        console.error(`[tickShip] ${shipSymbol} extract error:`, formatApiError(error));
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

  const cargoFraction =
    ship.cargo.capacity > 0 ? ship.cargo.units / ship.cargo.capacity : 0;

  // Decide whether to head to sell market.
  const waitingMiners = getMinersAtWaypoint(meta.miningWaypoint, {
    waitingOnly: true,
  });
  const shouldSell =
    cargoFraction >= 0.8 || (waitingMiners.length === 0 && ship.cargo.units > 0);

  const destination = shouldSell ? meta.sellMarket : meta.miningWaypoint;

  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: destination,
    taskLabel: "HAUL",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: destination,
    desiredStatus: shouldSell ? "DOCKED" : "IN_ORBIT",
    taskLabel: "HAUL",
  });
  if (posture !== "arrived") return posture;

  // ── Mining waypoint behavior: collect from waiting miners ─────────────────
  if (!shouldSell) {
    // Transfer one cargo item from one waiting miner per tick.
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

      const transferable = minerShip.cargo.inventory.find((i) => i.units > 0);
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
        console.warn(
          `[tickHaul] ${shipSymbol} transfer from ${miner.shipSymbol} failed:`,
          formatApiError(transferErr)
        );
        continue;
      }

      if (singleRunMode && !meta.singleRunCollectedCargo) {
        updateFleetTaskMetadata(task.id, {
          ...meta,
          singleRunCollectedCargo: true,
        });
      }

      // Miner handed off cargo; clear waiting flag so it resumes mining next tick.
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

    if (singleRunMode && waitingMiners.length === 0 && nonFuelCargoUnits === 0) {
      return "complete";
    }

    return "continue";
  }

  // ── Sell-market behavior ───────────────────────────────────────────────────
  if (hasOreRefinery(ship)) {
    const produce = pickRefineProduce(ship);
    if (produce) {
      const { data: refineData, error: refineErr } = await client.POST(
        "/my/ships/{shipSymbol}/refine",
        {
          params: { path: { shipSymbol } },
          body: { produce },
        }
      );

      if (!refineErr && refineData) {
        updateTag("my-ships");
        return "continue";
      }
    }
  }

  // Sell one non-fuel item per tick.
  const sellItem = ship.cargo.inventory.find((i) => i.symbol !== "FUEL" && i.units > 0);
  if (!sellItem) {
    // Done selling.
    // Single-run command haul completes here so the orchestrator can re-evaluate
    // purchase and contract priorities on the next tick.
    if (singleRunMode && singleRunCollectedCargo) return "complete";
    return "continue";
  }

  const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
    params: { path: { shipSymbol } },
    body: { symbol: sellItem.symbol, units: sellItem.units },
  });
  if (error) {
    const message = formatApiError(error);
    if (shouldRetrySellError(message)) {
      console.warn(`[tickHaul] ${shipSymbol} sell retry: ${message}`);
      return "continue";
    }

    if (shouldJettisonAfterSellError(message)) {
      const jettison = await jettisonCargo(
        shipSymbol,
        sellItem.symbol,
        sellItem.units
      );
      if (!jettison.error) {
        console.warn(
          `[tickHaul] ${shipSymbol} jettison fallback after sell failure for ${sellItem.symbol}: ${message}`
        );
        return "continue";
      }
    }

    console.error(`[tickHaul] ${shipSymbol} sell error:`, message);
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

async function tickSiphon(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SiphonTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  // Waiting for transit to complete
  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // Fuel critically low — fail so the orchestrator can schedule a REFUEL task
  const fuelFraction =
    ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (fuelFraction < 0.15) {
    console.warn(
      `[tickShip] ${shipSymbol} fuel low (${Math.round(fuelFraction * 100)}%) — failing SIPHON to trigger REFUEL`
    );
    return "failed";
  }

  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: meta.targetWaypoint,
    taskLabel: "SIPHON",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: meta.targetWaypoint,
    desiredStatus: "IN_ORBIT",
    taskLabel: "SIPHON",
  });
  if (posture !== "arrived") return posture;

  // Now IN_ORBIT at targetWaypoint
  if (getCooldownRemaining(ship) > 0) return "continue";

  // Cargo full → orchestrator assigns SELL
  if (ship.cargo.units >= ship.cargo.capacity) {
    return "complete";
  }

  // ── Capability guard ─────────────────────────────────────────────────────
  // Check waypoint type from cache if available; otherwise trust the task assignment.
  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  if (currentWaypoint && !canSiphon(ship, currentWaypoint)) {
    console.error(
      `[tickShip] ${shipSymbol} cannot siphon at ${ship.nav.waypointSymbol} — wrong type or missing hardware`
    );
    return "failed";
  }

  // ── Siphon ───────────────────────────────────────────────────────────────
  // siphonResources is a server action that calls POST /my/ships/{s}/siphon
  // and returns { result, cooldown, error }.
  const response = await siphonResources(shipSymbol);
  if (response.error) {
    console.error(`[tickShip] ${shipSymbol} siphon error:`, response.error);
    return "failed";
  }

  // Schedule next tick at cooldown expiry
  const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
  if (cooldownSecs > 0) {
    updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
  }

  return "continue";
}

async function tickSurvey(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SurveyTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  // Waiting for transit to complete
  if (ship.nav.status === "IN_TRANSIT") return "continue";

  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: meta.targetWaypoint,
    taskLabel: "SURVEY",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: meta.targetWaypoint,
    desiredStatus: "IN_ORBIT",
    taskLabel: "SURVEY",
  });
  if (posture !== "arrived") return posture;

  // Now IN_ORBIT at targetWaypoint
  if (getCooldownRemaining(ship) > 0) return "continue";

  // ── Capability guard ─────────────────────────────────────────────────────
  if (!hasSurveyor(ship)) {
    console.error(`[tickShip] ${shipSymbol} has no surveyor mount — cannot SURVEY`);
    return "failed";
  }

  // Optionally validate waypoint type from cache
  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  if (currentWaypoint && !canSurvey(ship, currentWaypoint)) {
    console.error(
      `[tickShip] ${shipSymbol} cannot survey at ${ship.nav.waypointSymbol} — wrong waypoint type`
    );
    return "failed";
  }

  // ── Survey ───────────────────────────────────────────────────────────────
  // createSurvey is a server action that calls POST /my/ships/{s}/survey,
  // persists returned surveys to SQLite, and returns { result, cooldown, error }.
  const response = await createSurvey(shipSymbol);
  if (response.error) {
    console.error(`[tickShip] ${shipSymbol} survey error:`, response.error);
    return "failed";
  }

  // Schedule next tick at cooldown expiry
  const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
  if (cooldownSecs > 0) {
    updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
  }

  // Survey complete — return "complete" so the orchestrator re-assigns next tick.
  // assignIdleShips will assign a MINE task (or another SURVEY if surveys are still
  // low), depending on the heuristic in fleet-orchestrator.ts.
  return "complete";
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

    case "DOCK": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: "DOCKED",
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
          console.warn(`[tickShip] ${shipSymbol} sell retry: ${message}`);
          return "continue";
        }

        if (shouldJettisonAfterSellError(message)) {
          const jettison = await jettisonCargo(
            shipSymbol,
            decision.tradeSymbol,
            decision.units
          );
          if (!jettison.error) {
            console.warn(
              `[tickShip] ${shipSymbol} jettison fallback after sell failure for ${decision.tradeSymbol}: ${message}`
            );
            return "continue";
          }
        }

        console.error(`[tickShip] ${shipSymbol} sell error:`, message);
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
    console.error(`[tickJettison] ${ship.symbol} jettison error: ${result.error}`);
    return "failed";
  }

  console.log(
    `[tickJettison] ${ship.symbol} jettisoned ${nextItem.units} ${nextItem.symbol}`
  );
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

  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: meta.destinationWaypoint,
    taskLabel: "DELIVER_CONTRACT",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: meta.destinationWaypoint,
    desiredStatus: "DOCKED",
    taskLabel: "DELIVER_CONTRACT",
  });
  if (posture !== "arrived") return posture;

  // ── DOCKED at destination — deliver ──────────────────────────────────────
  const cargoItem = ship.cargo.inventory.find(
    (item) => item.symbol === meta.tradeSymbol
  );
  const units = cargoItem?.units ?? 0;

  if (units === 0) {
    console.error(
      `[tickShip] ${shipSymbol} has no ${meta.tradeSymbol} to deliver`
    );
    return "failed";
  }

  const { data, error } = await client.POST(
    "/my/contracts/{contractId}/deliver",
    {
      params: { path: { contractId: meta.contractId } },
      body: { shipSymbol, tradeSymbol: meta.tradeSymbol, units },
    }
  );
  if (error) {
    console.error(
      `[tickShip] ${shipSymbol} deliver contract error:`,
      formatApiError(error)
    );
    return "failed";
  }

  ctx.onContractStateChanged?.();

  updateTag("my-contracts");
  updateTag("my-ships"); // cargo changes after delivery

  // Check if all delivery terms are fulfilled
  const contract = data.data.contract;
  const isFulfilled =
    contract.terms.deliver?.every(
      (d) => d.unitsFulfilled >= d.unitsRequired
    ) ?? false;

  return isFulfilled ? "complete" : "continue";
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

    case "ORBIT_TO_TRAVEL": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(`REFUEL orbit failed: ${err.message}`, err.code);
      }
      updateTag("my-ships");
      return "continue";
    }

    case "SET_DRIFT_FOR_RANGE": {
      const { error: modeErr } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: "DRIFT" },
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

    case "NAVIGATE": {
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

    case "DOCK_AT_TARGET": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(`REFUEL dock failed: ${err.message}`, err.code);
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
          console.error(
            `[tickShip] ${shipSymbol} refuel error (market + cargo fallback):`,
            `${err.message}; ${fallbackErr.message}`
          );
          return failedTick(
            `REFUEL failed (market + cargo fallback): ${err.message}; ${fallbackErr.message}`,
            fallbackErr.code ?? err.code
          );
        }

        console.error(`[tickShip] ${shipSymbol} refuel error:`, err.message);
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

  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: meta.targetWaypoint,
    taskLabel: "REPAIR",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: meta.targetWaypoint,
    desiredStatus: "DOCKED",
    taskLabel: "REPAIR",
  });
  if (posture !== "arrived") return posture;

  // ── DOCKED — repair ──────────────────────────────────────────────────────
  const { error } = await client.POST("/my/ships/{shipSymbol}/repair", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    console.error(`[tickShip] ${shipSymbol} repair error:`, formatApiError(error));
    return "failed";
  }
  updateTag("my-ships");
  return "complete";
}

// ─── SCAN_MARKET tick ─────────────────────────────────────────────────────────

/**
 * Patrol a rotation of marketplace waypoints, refreshing market snapshots.
 *
 * Walks `waypointRotation` starting at `rotationIndex`, wrapping around.
 * Skips waypoints whose snapshot is still within MARKET_FRESHNESS_MS.
 * When all are fresh, sets nextTickAt and sleeps until the earliest stale time.
 */
async function tickScanMarket(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as ScanMarketTaskMeta;
  const { waypointRotation, rotationIndex } = meta;
  const client = createApiClient(ctx.token);

  const decision = decideScanMarketStep({
    waypointRotation,
    rotationIndex,
    shipWaypointSymbol: ship.nav.waypointSymbol,
    shipNavStatus: ship.nav.status,
    getSnapshotAge: (waypointSymbol) =>
      getMarketSnapshotAge(waypointSymbol, ctx.resetDate),
  });

  switch (decision.kind) {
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
        taskLabel: "SCAN_MARKET",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "DOCK": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: "DOCKED",
        taskLabel: "SCAN_MARKET",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "SCAN": {
      await getMarket(ctx.token, ship.nav.systemSymbol, decision.targetWaypoint);
      updateFleetTaskMetadata(task.id, {
        ...meta,
        rotationIndex: decision.nextRotationIndex,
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
  const travel = await advanceTravelToWaypoint({
    ship,
    client,
    ctx,
    targetWaypoint: targetShipyard,
    taskLabel: "PURCHASE",
  });
  if (travel !== "arrived") return travel;

  const posture = await ensureShipStatusAtWaypoint({
    ship,
    client,
    targetWaypoint: targetShipyard,
    desiredStatus: "DOCKED",
    taskLabel: "PURCHASE",
  });
  if (posture !== "arrived") return posture;

  // ── DOCKED at shipyard — purchase ─────────────────────────────────────────
  const result = await purchaseShip(
    shipType as components["schemas"]["ShipType"],
    targetShipyard
  );
  if (result.error) {
    return failedTick(`PURCHASE ${shipType} failed: ${result.error}`);
  }

  console.log(
    `[tickPurchase] ${ship.symbol} purchased ${shipType} at ${targetShipyard}`
  );
  return "complete";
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
      case "SCAN_MARKET":
        return await tickScanMarket(ship, task, ctx);
      case "PURCHASE":
        return await tickPurchase(ship, task, ctx);
      default: {
        const exhaustiveCheck: never = task.type;
        console.error(`[tickShip] Unknown task type: ${exhaustiveCheck}`);
        return "failed";
      }
    }
  } catch (err) {
    console.error(`[tickShip] ${ship.symbol} unexpected error:`, err);
    return "failed";
  }
}
