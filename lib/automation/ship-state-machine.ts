import "server-only";

import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import type {
  FleetTask,
  TickContext,
  TickResult,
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
import { MARKET_FRESHNESS_MS } from "@/lib/automation/fleet-config";
import { MINER_HANDOFF_THRESHOLD } from "@/lib/automation/fleet-config";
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
  orbitShip,
  dockShip,
  navigateShip,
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

  // Waiting for transit to complete
  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // Fuel critically low — fail so the orchestrator can schedule a REFUEL task
  const fuelFraction =
    ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
  if (fuelFraction < 0.15) {
    console.warn(
      `[tickShip] ${shipSymbol} fuel low (${Math.round(fuelFraction * 100)}%) — failing MINE to trigger REFUEL`
    );
    return "failed";
  }

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    } else {
      // IN_ORBIT → navigate
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} navigate error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — ensure IN_ORBIT ──────────────────────────────────
  if (ship.nav.status === "DOCKED") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
      return "failed";
    }
    updateTag("my-ships");
    return "continue";
  }

  // Now IN_ORBIT at targetWaypoint
  if (getCooldownRemaining(ship) > 0) return "continue";

  // Hauler handoff mode: once near-full, stay put and wait for pickup.
  if (meta.haulerSymbol) {
    if (meta.waitingForHauler) return "continue";

    const cargoFraction =
      ship.cargo.capacity > 0 ? ship.cargo.units / ship.cargo.capacity : 0;
    if (cargoFraction >= MINER_HANDOFF_THRESHOLD) {
      updateFleetTaskMetadata(task.id, { ...meta, waitingForHauler: true });
      return "continue";
    }
  }

  // Contract check: if contractId is set and cargo has target goods at capacity → deliver
  if (meta.contractId && meta.depositSymbol) {
    const heldUnits =
      ship.cargo.inventory.find((i) => i.symbol === meta.depositSymbol)
        ?.units ?? 0;
    if (heldUnits > 0 && ship.cargo.units >= ship.cargo.capacity) {
      return "complete"; // orchestrator will assign DELIVER_CONTRACT
    }
  }

  // Cargo full → orchestrator assigns SELL (or DELIVER_CONTRACT if contractId set)
  if (ship.cargo.units >= ship.cargo.capacity) {
    if (meta.haulerSymbol) {
      updateFleetTaskMetadata(task.id, { ...meta, waitingForHauler: true });
      return "continue";
    }
    return "complete";
  }

  // ── Extraction logic ─────────────────────────────────────────────────────
  if (meta.depositSymbol) {
    const currentWaypoint = getCurrentWaypoint(ship, ctx);
    const surveys = getSurveysForWaypoint(ship.nav.waypointSymbol);
    const bestSurvey = pickBestSurvey(surveys, meta.depositSymbol);

    if (bestSurvey) {
      // Use targeted survey for better yield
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
          // Survey exhausted or expired — remove it and try again next tick
          deleteSurveyBySignature(bestSurvey.signature);
          return "continue";
        }
        console.error(`[tickShip] ${shipSymbol} extract/survey error:`, errMsg);
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    } else if (currentWaypoint && canSurvey(ship, currentWaypoint)) {
      // No good survey available — create one
      const { data, error } = await client.POST(
        "/my/ships/{shipSymbol}/survey",
        { params: { path: { shipSymbol } } }
      );
      if (error) {
        console.error(`[tickShip] ${shipSymbol} survey error:`, formatApiError(error));
        return "failed";
      }
      saveSurveys(data.data.surveys);
      updateTag("my-ships");
      return "continue";
    } else {
      // No surveyor mount — plain extract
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
  } else {
    // No depositSymbol target — plain extract whatever comes out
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
}

async function tickHaul(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as HaulTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  const cargoFraction =
    ship.cargo.capacity > 0 ? ship.cargo.units / ship.cargo.capacity : 0;

  // Decide whether to head to sell market.
  const waitingMiners = getMinersAtWaypoint(meta.miningWaypoint, {
    waitingOnly: true,
  });
  const shouldSell =
    cargoFraction >= 0.8 || (waitingMiners.length === 0 && ship.cargo.units > 0);

  const destination = shouldSell ? meta.sellMarket : meta.miningWaypoint;

  // ── Navigate to destination ───────────────────────────────────────────────
  if (ship.nav.waypointSymbol !== destination) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickHaul] ${shipSymbol} orbit error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: destination },
      });
      if (error) {
        console.error(
          `[tickHaul] ${shipSymbol} navigate(${destination}) error:`,
          formatApiError(error)
        );
        return "failed";
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── Mining waypoint behavior: collect from waiting miners ─────────────────
  if (!shouldSell) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
      return "continue";
    }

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

    return "continue";
  }

  // ── Sell-market behavior ───────────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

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
    // Done selling. Next tick will navigate back to mining waypoint.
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

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    } else {
      // IN_ORBIT → navigate
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} navigate error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — ensure IN_ORBIT ──────────────────────────────────
  if (ship.nav.status === "DOCKED") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
      return "failed";
    }
    updateTag("my-ships");
    return "continue";
  }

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

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    } else {
      // IN_ORBIT → navigate
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) {
        console.error(`[tickShip] ${shipSymbol} navigate error:`, formatApiError(error));
        return "failed";
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — ensure IN_ORBIT ──────────────────────────────────
  if (ship.nav.status === "DOCKED") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      console.error(`[tickShip] ${shipSymbol} orbit error:`, formatApiError(error));
      return "failed";
    }
    updateTag("my-ships");
    return "continue";
  }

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

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetMarket ─────────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetMarket) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(`SELL orbit failed: ${err.message}`, err.code);
      }
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetMarket },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `SELL navigate to ${meta.targetMarket} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetMarket — dock ───────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) {
      const err = extractApiErrorMeta(error);
      return failedTick(`SELL dock failed: ${err.message}`, err.code);
    }
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED at market — sell one item per tick ────────────────────────────
  // If the ship has an ore refinery, refine ore before selling when possible.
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

      // Refining is best-effort; if it fails, continue to normal sell flow.
    }
  }

  const sellable = meta.tradeSymbols
    ? ship.cargo.inventory.filter((item) =>
        meta.tradeSymbols!.includes(item.symbol)
      )
    : ship.cargo.inventory.filter((item) => item.symbol !== "FUEL");

  if (sellable.length === 0) return "complete";

  const item = sellable[0];
  const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
    params: { path: { shipSymbol } },
    body: { symbol: item.symbol, units: item.units },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    const message = err.message;
    if (shouldRetrySellError(message)) {
      console.warn(`[tickShip] ${shipSymbol} sell retry: ${message}`);
      return "continue";
    }

    if (shouldJettisonAfterSellError(message)) {
      const jettison = await jettisonCargo(shipSymbol, item.symbol, item.units);
      if (!jettison.error) {
        console.warn(
          `[tickShip] ${shipSymbol} jettison fallback after sell failure for ${item.symbol}: ${message}`
        );
        return "continue";
      }
    }

    console.error(`[tickShip] ${shipSymbol} sell error:`, message);
    return failedTick(`SELL ${item.symbol} failed: ${message}`, err.code);
  }

  // Record credit event for the sale.
  // The sell endpoint returns { agent, cargo, transaction } — no market tradeGoods
  // data — so we skip saveMarketSnapshot (best-effort, no extra API call).
  if (data) {
    recordCreditEvent({
      resetDate: ctx.resetDate.toISOString(),
      shipSymbol,
      eventType: "SELL",
      tradeSymbol: item.symbol,
      units: item.units,
      creditDelta: data.data.transaction.totalPrice,
      creditsAfter: data.data.agent.credits,
      waypointSymbol: ship.nav.waypointSymbol,
    });

    // If the response ever includes tradeGoods (live market data), persist it.
    // Currently the SpaceTraders sell endpoint does not return tradeGoods, so
    // this branch never executes — it is here for future-proofing.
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
  updateTag("my-agent"); // credits change when selling
  return "continue"; // sell remaining items one tick at a time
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

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to destinationWaypoint ─────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.destinationWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.destinationWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At destination — dock ────────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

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

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — dock ─────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

  // ── DOCKED — refuel from market ──────────────────────────────────────────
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
  updateTag("my-ships");
  updateTag("my-agent"); // credits change when buying fuel
  return "complete";
}

async function tickRepair(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as RepairTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") return "continue";

  // ── Navigate to targetWaypoint ───────────────────────────────────────────
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    if (ship.nav.status === "DOCKED") {
      const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
        params: { path: { shipSymbol } },
      });
      if (error) return "failed";
      updateTag("my-ships");
    } else {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: meta.targetWaypoint },
      });
      if (error) return "failed";
      updateTag("my-ships");
    }
    return "continue";
  }

  // ── At targetWaypoint — dock ─────────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await client.POST("/my/ships/{shipSymbol}/dock", {
      params: { path: { shipSymbol } },
    });
    if (error) return "failed";
    updateTag("my-ships");
    return "continue";
  }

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

  if (waypointRotation.length === 0) return "continue";

  // ── Find next stale waypoint in rotation ──────────────────────────────────
  let targetWaypoint: string | null = null;
  let earliestRefresh = Infinity; // ms until the soonest fresh waypoint goes stale

  for (let i = 0; i < waypointRotation.length; i++) {
    const idx = (rotationIndex + i) % waypointRotation.length;
    const wpSymbol = waypointRotation[idx];
    const age = getMarketSnapshotAge(wpSymbol, ctx.resetDate);

    if (age >= MARKET_FRESHNESS_MS) {
      // This waypoint is stale — target it
      targetWaypoint = wpSymbol;
      break;
    } else {
      // Fresh — record when it will become stale
      const timeUntilStale = MARKET_FRESHNESS_MS - age;
      earliestRefresh = Math.min(earliestRefresh, timeUntilStale);
    }
  }

  if (targetWaypoint === null) {
    // All waypoints are fresh — sleep until the earliest one needs a refresh
    updateNextTickAt(ship.symbol, Date.now() + earliestRefresh);
    return "continue";
  }

  // ── Navigate to stale waypoint ────────────────────────────────────────────
  if (ship.nav.waypointSymbol !== targetWaypoint) {
    if (ship.nav.status === "IN_TRANSIT") return "continue";
    if (ship.nav.status === "DOCKED") {
      const { error } = await orbitShip(ship.symbol);
      if (error) {
        console.error(`[tickScanMarket] ${ship.symbol} orbit error: ${error}`);
        return "failed";
      }
      return "continue";
    }
    // IN_ORBIT → navigate
    const { error } = await navigateShip(ship.symbol, targetWaypoint);
    if (error) {
      console.error(`[tickScanMarket] ${ship.symbol} navigate error: ${error}`);
      return "failed";
    }
    return "continue";
  }

  // ── At targetWaypoint — dock if in orbit ──────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await dockShip(ship.symbol);
    if (error) {
      console.error(`[tickScanMarket] ${ship.symbol} dock error: ${error}`);
      return "failed";
    }
    return "continue";
  }

  // ── DOCKED at targetWaypoint — scan the market ────────────────────────────
  if (ship.nav.status === "DOCKED") {
    // getMarket already calls saveMarketSnapshot internally
    await getMarket(ctx.token, ship.nav.systemSymbol, targetWaypoint);

    // Advance rotationIndex for next tick
    const newIndex = (rotationIndex + 1) % waypointRotation.length;
    updateFleetTaskMetadata(task.id, { ...meta, rotationIndex: newIndex });

    // Return to orbit so the next tick can navigate immediately
    const { error } = await orbitShip(ship.symbol);
    if (error) {
      // Non-fatal — we already scanned; just log and continue
      console.warn(`[tickScanMarket] ${ship.symbol} post-scan orbit error: ${error}`);
    }

    return "continue";
  }

  return "continue";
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

  // ── Navigate to shipyard ──────────────────────────────────────────────────
  if (ship.nav.waypointSymbol !== targetShipyard) {
    if (ship.nav.status === "IN_TRANSIT") return "continue";
    if (ship.nav.status === "DOCKED") {
      const { error } = await orbitShip(ship.symbol);
      if (error) {
        console.error(`[tickPurchase] ${ship.symbol} orbit error: ${error}`);
        return "failed";
      }
      return "continue";
    }
    // IN_ORBIT → navigate
    const { error } = await navigateShip(ship.symbol, targetShipyard);
    if (error) {
      console.error(`[tickPurchase] ${ship.symbol} navigate error: ${error}`);
      return "failed";
    }
    return "continue";
  }

  // ── At shipyard — dock if needed ──────────────────────────────────────────
  if (ship.nav.status === "IN_ORBIT") {
    const { error } = await dockShip(ship.symbol);
    if (error) {
      console.error(`[tickPurchase] ${ship.symbol} dock error: ${error}`);
      return "failed";
    }
    return "continue";
  }

  if (ship.nav.status !== "DOCKED") return "continue";

  // ── DOCKED at shipyard — purchase ─────────────────────────────────────────
  // ctx is passed for potential future use; purchase uses the env token directly
  void ctx; // suppress unused-variable lint if any
  const result = await purchaseShip(
    shipType as components["schemas"]["ShipType"],
    targetShipyard
  );
  if (result.error) {
    console.error(
      `[tickPurchase] ${ship.symbol} purchase failed: ${result.error}`
    );
    return "failed";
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
