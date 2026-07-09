import "server-only";

import { jettisonCargo } from "@/lib/actions/ships";
import { getOutstandingNeeds } from "@/lib/automation/contract-state";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getBestNetSellMarketForCargo } from "@/lib/automation/market-intelligence";
import type { ExecuteContext } from "@/lib/automation/tick-context";

import type { Ship } from "../types";

const logger = createAutomationLogger("unsellableCargo");

// ─── Contract protection ─────────────────────────────────────────────────────

/**
 * Trade symbols currently owed to at least one accepted contract. Cargo
 * matching one of these must never be jettisoned — hand it back to the
 * caller as `KEEP` so the deliver-contract flow picks it up next tick.
 *
 * Cheap read (SQLite view of `contract_state`), suitable for use inside a
 * tick.
 */
export function getContractProtectedSymbols(): Set<string> {
  const needs = getOutstandingNeeds();
  const symbols = new Set<string>();
  for (const need of needs) symbols.add(need.tradeSymbol);
  return symbols;
}

/**
 * Convenience predicate for callers that already know the set of contract-
 * protected symbols. Shared by the fleet-orchestrator's JETTISON assigner
 * (which builds the map from live API terms at assignment time) and by
 * `handleUnsellableCargoStep` (which uses the DB view above).
 */
export function isContractProtected(
  tradeSymbol: string,
  protectedSymbols: Set<string>
): boolean {
  return protectedSymbols.has(tradeSymbol);
}

// ─── Reroute / jettison decision ─────────────────────────────────────────────

export type UnsellableCargoOutcome =
  | {
      kind: "REROUTE";
      newWaypoint: string;
      netRevenue: number;
      expectedSellPricePerUnit: number;
    }
  | {
      kind: "JETTISONED";
      units: number;
    }
  | {
      kind: "KEEP_PROTECTED";
      reason: "contract";
    }
  | {
      kind: "JETTISON_FAILED";
      message: string;
    };

/**
 * Standard "market rejected this good, what now?" handler shared by TRADE and
 * SELL task flows.
 *
 * Steps:
 *   1. Look for an alternative market that still yields positive net revenue
 *      after fuel cost via `getBestNetSellMarketForCargo`, excluding the
 *      current waypoint (and any others the caller has already tried).
 *   2. If found → return `REROUTE`; caller updates its own task metadata to
 *      redirect to that waypoint.
 *   3. Else if the good is contract-protected → return `KEEP_PROTECTED` so
 *      the caller can pause / hand off to deliver-contract flow.
 *   4. Else jettison the cargo and return `JETTISONED`.
 *
 * Never mutates task metadata directly — callers own their own state shape.
 */
export async function handleUnsellableCargoStep(params: {
  ship: Ship;
  ctx: ExecuteContext;
  taskId: number;
  taskLabel: "TRADE" | "SELL";
  shipSymbol: string;
  tradeSymbol: string;
  units: number;
  /** Waypoints already known to reject this good (at minimum, the current one). */
  excludeWaypointSymbols: string[];
  /**
   * Optional override — if the caller has fresher contract-protection info
   * (e.g. built once per orchestrator tick), pass it here. Falls back to a
   * DB read if omitted.
   */
  contractProtectedSymbols?: Set<string>;
}): Promise<UnsellableCargoOutcome> {
  const {
    ship,
    ctx,
    taskId,
    taskLabel,
    shipSymbol,
    tradeSymbol,
    units,
    excludeWaypointSymbols,
    contractProtectedSymbols,
  } = params;

  const altMarket = getBestNetSellMarketForCargo({
    ship,
    cargo: [
      {
        symbol:
          tradeSymbol as import("@/lib/api/types").components["schemas"]["TradeSymbol"],
        units,
      },
    ],
    resetDate: ctx.resetDate,
    returnWaypointSymbol: undefined,
    excludeWaypointSymbols,
    routingSettings: ctx.settings.routing,
  });

  if (altMarket && altMarket.netRevenue > 0) {
    const expectedSellPricePerUnit =
      units > 0 ? altMarket.grossRevenue / units : altMarket.grossRevenue;
    logger.info("Rerouting unsellable good to alternative market", {
      shipSymbol,
      taskId,
      taskLabel,
      tradeSymbol,
      newWaypoint: altMarket.waypointSymbol,
      netRevenue: altMarket.netRevenue,
    });
    return {
      kind: "REROUTE",
      newWaypoint: altMarket.waypointSymbol,
      netRevenue: altMarket.netRevenue,
      expectedSellPricePerUnit,
    };
  }

  // No net-positive alternative. Consider jettison — but never for contract
  // cargo.
  const protectedSymbols =
    contractProtectedSymbols ?? getContractProtectedSymbols();
  if (isContractProtected(tradeSymbol, protectedSymbols)) {
    logger.warn(
      "Cargo is contract-protected — refusing to jettison; caller should hand off",
      {
        shipSymbol,
        taskId,
        taskLabel,
        tradeSymbol,
        units,
      }
    );
    return { kind: "KEEP_PROTECTED", reason: "contract" };
  }

  logger.warn("Jettisoning unsellable good (no net-positive market found)", {
    shipSymbol,
    taskId,
    taskLabel,
    tradeSymbol,
    units,
  });

  const jettison = await jettisonCargo(shipSymbol, tradeSymbol, units);
  if (jettison.error) {
    logger.error("Jettison failed", {
      shipSymbol,
      taskId,
      taskLabel,
      tradeSymbol,
      units,
      message: jettison.error,
    });
    return { kind: "JETTISON_FAILED", message: jettison.error };
  }

  return { kind: "JETTISONED", units };
}
