import "server-only";

import type { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getLatestMarketSnapshot, saveMarketSnapshot } from "@/lib/db/market";
import { recordCreditEvent } from "@/lib/db/fleet";

import { extractApiErrorMeta } from "./api-errors";
import type { Ship } from "../types";

const logger = createAutomationLogger("sellExecution");

// ─── Error classification ────────────────────────────────────────────────────

/**
 * Classify a `/my/ships/{sym}/sell` API error into an outcome the caller can
 * react to. Narrowed so common retriable errors (rate limit, trade-volume cap)
 * don't get lumped together with "market doesn't accept this good" — which
 * previously triggered spurious jettisons every time a per-transaction limit
 * was exceeded.
 *
 * Real error strings we've observed in the wild:
 *   - "Rate limit exceeded" → RETRY_LATER
 *   - "Market transaction failed. Trade good X has a limit of 60 units per transaction."
 *       → RETRY_SMALLER (with suggestedUnits=60 when parseable)
 *   - "Market sell failed. Trade good X is not listed at market Y." → NOT_LISTED
 */
export type SellErrorClass =
  | { kind: "RETRY_LATER" }
  | { kind: "RETRY_SMALLER"; suggestedUnits?: number }
  | { kind: "NOT_LISTED" }
  | { kind: "FAILED"; message: string; code?: number };

export function classifySellError(
  message: string,
  code?: number
): SellErrorClass {
  const msg = message.toLowerCase();

  if (msg.includes("rate limit")) return { kind: "RETRY_LATER" };

  // "limit of 60 units per transaction" — per-transaction trade volume cap.
  const limitMatch = msg.match(/limit of (\d+)\s+units?/);
  if (limitMatch) {
    const n = Number(limitMatch[1]);
    return {
      kind: "RETRY_SMALLER",
      suggestedUnits: Number.isFinite(n) && n > 0 ? n : undefined,
    };
  }
  if (msg.includes("trade volume")) {
    return { kind: "RETRY_SMALLER" };
  }

  // Market genuinely doesn't buy this good.
  if (
    msg.includes("not listed at market") ||
    msg.includes("not accepted") ||
    msg.includes("cannot be sold") ||
    msg.includes("is not sold")
  ) {
    return { kind: "NOT_LISTED" };
  }

  return { kind: "FAILED", message, code };
}

// ─── Sell primitive ──────────────────────────────────────────────────────────

/**
 * Outcome of a single attempt to sell one cargo good at the ship's current
 * docked waypoint. Callers dispatch on `kind` to decide what to do next:
 *
 *   SOLD           — record the sale; if `remainingCargoUnits > 0`, call again
 *                    next tick to continue draining the stack in tradeVolume-
 *                    sized batches.
 *   RETRY_LATER    — rate-limited; return "continue" and try next tick.
 *   RETRY_SMALLER  — the market accepts this good but not this batch size;
 *                    return "continue" so the next tick sees the fresh
 *                    tradeVolume and retries.
 *   NOT_LISTED     — this market doesn't buy this good; look for an alt via
 *                    `handleUnsellableCargoStep`.
 *   FAILED         — unrecoverable API error; propagate to failedTick.
 */
export type SellOutcome =
  | {
      kind: "SOLD";
      unitsSold: number;
      totalPrice: number;
      remainingCargoUnits: number;
    }
  | { kind: "RETRY_LATER" }
  | { kind: "RETRY_SMALLER"; suggestedUnits?: number }
  | { kind: "NOT_LISTED"; reason: "not-on-market" | "wrong-type" | "api-rejected" }
  | { kind: "FAILED"; message: string; code?: number };

/**
 * Sell one good at the ship's current docked waypoint, safely.
 *
 * Fetches the live market first so we know whether the good is listed and
 * what the per-transaction volume cap is. Caps `unitsPlanned` to
 * `min(cargoUnits, liveTradeVolume, snapshotTradeVolume)` before POSTing.
 * On error, classifies via `classifySellError` and returns a structured
 * `SellOutcome` so the caller decides between retry / reroute / fail.
 *
 * Shared by `tickTrade`'s executeSellAction and `tickSell`'s SELL step so
 * the two flows behave identically when it comes to hitting the sell API.
 */
export async function sellCargoAtCurrentWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  taskId: number;
  taskLabel: "TRADE" | "SELL";
  shipSymbol: string;
  tradeSymbol: components["schemas"]["TradeSymbol"];
  /** Upper bound on how many units the caller wants to sell this tick. */
  unitsPlanned: number;
  /**
   * When true (default), if the pre-check live market says this good isn't
   * listed here, skip the POST entirely and return NOT_LISTED. When false,
   * fall through and POST anyway (used by callers that want the API to be
   * the source of truth even if snapshots disagree).
   */
  skipIfNotListed?: boolean;
}): Promise<SellOutcome> {
  const {
    ship,
    client,
    ctx,
    taskId,
    taskLabel,
    shipSymbol,
    tradeSymbol,
    unitsPlanned,
    skipIfNotListed = true,
  } = params;

  const cargoItem = ship.cargo.inventory.find((item) => item.symbol === tradeSymbol);
  const cargoUnits = cargoItem?.units ?? 0;
  if (cargoUnits <= 0) {
    return {
      kind: "SOLD",
      unitsSold: 0,
      totalPrice: 0,
      remainingCargoUnits: 0,
    };
  }

  // ── Pre-flight: fetch live market data ──────────────────────────────────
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

  if (marketErr || !marketData?.data) {
    logger.warn("Failed to fetch live market data before sell", {
      shipSymbol,
      taskId,
      taskLabel,
      tradeSymbol,
      waypointSymbol: ship.nav.waypointSymbol,
    });
    // Fall through — POST anyway; API will reject if truly unavailable and
    // classifySellError will steer us to the right outcome.
  } else {
    saveMarketSnapshot(marketData.data);
  }

  const liveGood = marketData?.data?.tradeGoods?.find(
    (g) => g.symbol === tradeSymbol
  );

  const listedAsBuyer =
    liveGood && (liveGood.type === "IMPORT" || liveGood.type === "EXCHANGE");

  if (skipIfNotListed && marketData?.data && !marketErr) {
    if (!liveGood) {
      return { kind: "NOT_LISTED", reason: "not-on-market" };
    }
    if (!listedAsBuyer) {
      return { kind: "NOT_LISTED", reason: "wrong-type" };
    }
  }

  // ── Determine batch size ────────────────────────────────────────────────
  // Prefer live tradeVolume; fall back to snapshot; last resort is unlimited
  // (server will cap it and we'll re-batch via RETRY_SMALLER).
  let tradeVolume: number | undefined =
    liveGood && Number.isFinite(liveGood.tradeVolume) && liveGood.tradeVolume > 0
      ? liveGood.tradeVolume
      : undefined;
  if (tradeVolume === undefined) {
    const snapshot = getLatestMarketSnapshot(ship.nav.waypointSymbol, ctx.resetDate);
    const snapGood = snapshot?.tradeGoods?.find((g) => g.symbol === tradeSymbol);
    const snapVolume = snapGood ? Number(snapGood.tradeVolume) : undefined;
    if (snapVolume !== undefined && Number.isFinite(snapVolume) && snapVolume > 0) {
      tradeVolume = snapVolume;
    }
  }

  const unitsToSell = Math.min(
    cargoUnits,
    unitsPlanned,
    tradeVolume ?? unitsPlanned
  );

  if (unitsToSell <= 0) {
    return {
      kind: "SOLD",
      unitsSold: 0,
      totalPrice: 0,
      remainingCargoUnits: cargoUnits,
    };
  }

  // ── POST /sell ──────────────────────────────────────────────────────────
  const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
    params: { path: { shipSymbol } },
    body: { symbol: tradeSymbol, units: unitsToSell },
  });

  if (error) {
    const meta = extractApiErrorMeta(error);
    const cls = classifySellError(meta.message, meta.code);
    logger.warn("Sell POST rejected", {
      shipSymbol,
      taskId,
      taskLabel,
      tradeSymbol,
      unitsAttempted: unitsToSell,
      classified: cls.kind,
      message: meta.message,
      code: meta.code,
    });

    if (cls.kind === "NOT_LISTED") {
      return { kind: "NOT_LISTED", reason: "api-rejected" };
    }
    if (cls.kind === "RETRY_LATER") return { kind: "RETRY_LATER" };
    if (cls.kind === "RETRY_SMALLER") {
      return {
        kind: "RETRY_SMALLER",
        suggestedUnits: cls.suggestedUnits,
      };
    }
    return { kind: "FAILED", message: cls.message, code: cls.code };
  }

  if (!data) {
    return {
      kind: "FAILED",
      message: "sell API returned no data",
    };
  }

  // ── Success: persist ────────────────────────────────────────────────────
  recordCreditEvent({
    resetDate: ctx.resetDate.toISOString(),
    shipSymbol,
    eventType: "SELL",
    tradeSymbol,
    units: unitsToSell,
    creditDelta: data.data.transaction.totalPrice,
    creditsAfter: data.data.agent.credits,
    waypointSymbol: ship.nav.waypointSymbol,
  });

  // Some sell responses include an updated tradeGoods list — save it so we
  // pick up the post-transaction price and supply level for future ranking.
  if ("tradeGoods" in data.data && (data.data as { tradeGoods?: unknown }).tradeGoods) {
    saveMarketSnapshot({
      symbol: ship.nav.waypointSymbol,
      exports: [],
      imports: [],
      exchange: [],
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      tradeGoods: (data.data as any).tradeGoods,
    });
  }

  return {
    kind: "SOLD",
    unitsSold: unitsToSell,
    totalPrice: data.data.transaction.totalPrice,
    remainingCargoUnits: cargoUnits - unitsToSell,
  };
}
