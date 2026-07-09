import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";

import { decideSellStep } from "@/lib/automation/tasks/sell-policy";
import type {
  FleetTask,
  SellTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { updateFleetTaskMetadata, updateNextTickAt } from "@/lib/db/fleet";
import { hasFuelRefinery, hasOreRefinery } from "@/lib/ship-capabilities";

import { failedTick } from "../shared/api-errors";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { pickRefineProduceForSymbols } from "../shared/refining";
import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { sellCargoAtCurrentWaypoint } from "../shared/sell-execution";
import { calcNextTickAt } from "../shared/timing";
import { handleUnsellableCargoStep } from "../shared/unsellable-cargo";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickSell(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as SellTaskMeta;
  const client = getMutatingApiClient(ctx);
  const { symbol: shipSymbol } = ship;

  const tradeSymbols = meta.tradeSymbols;

  const decision = decideSellStep({
    ship,
    targetMarket: meta.targetMarket,
    tradeSymbols,
    refineProduce: hasOreRefinery(ship) || hasFuelRefinery(ship)
      ? pickRefineProduceForSymbols(ship, undefined, {
          allowOre: hasOreRefinery(ship),
          allowFuel: hasFuelRefinery(ship),
        })
      : null,
  });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? meta.targetMarket
      : ship.nav.waypointSymbol === meta.targetMarket
      ? meta.targetMarket
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "SELL",
    });

    if (routeStep !== "arrived") {
      return routeStep;
    }
  } else if (decision.kind !== "WAIT_IN_TRANSIT") {
    clearTaskRouteStateIfPresent(task.id, meta);
  }

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "TRAVEL": {
      return "continue";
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
      const outcome = await sellCargoAtCurrentWaypoint({
        ship,
        client,
        ctx,
        taskId: task.id,
        taskLabel: "SELL",
        shipSymbol,
        tradeSymbol:
          decision.tradeSymbol as components["schemas"]["TradeSymbol"],
        unitsPlanned: decision.units,
      });

      switch (outcome.kind) {
        case "RETRY_LATER":
          tickShipLogger.warn("Sell retry (rate limit)", {
            shipSymbol,
            taskType: "SELL",
            tradeSymbol: decision.tradeSymbol,
          });
          return "continue";

        case "RETRY_SMALLER":
          tickShipLogger.info(
            "Sell batch capped by market tradeVolume — will resume next tick",
            {
              shipSymbol,
              taskType: "SELL",
              tradeSymbol: decision.tradeSymbol,
              suggestedUnits: outcome.suggestedUnits,
            }
          );
          return "continue";

        case "NOT_LISTED": {
          tickShipLogger.warn(
            "Market does not list this good; looking for alternative",
            {
              shipSymbol,
              taskType: "SELL",
              tradeSymbol: decision.tradeSymbol,
              waypointSymbol: ship.nav.waypointSymbol,
              reason: outcome.reason,
            }
          );

          const alt = await handleUnsellableCargoStep({
            ship,
            ctx,
            taskId: task.id,
            taskLabel: "SELL",
            shipSymbol,
            tradeSymbol: decision.tradeSymbol,
            units: decision.units,
            excludeWaypointSymbols: [ship.nav.waypointSymbol],
          });

          if (alt.kind === "REROUTE") {
            // Redirect the task to the new market and drop stale route
            // state so navigation replans on the next tick.
            const nextMeta: SellTaskMeta = {
              ...meta,
              targetMarket: alt.newWaypoint,
              routeState: undefined,
            };
            updateFleetTaskMetadata(task.id, nextMeta);
            return "continue";
          }

          // KEEP_PROTECTED / JETTISONED / JETTISON_FAILED — the offending
          // symbol is either no longer in cargo (jettisoned) or must be
          // preserved for a deliver-contract handoff. Either way, remove it
          // from tradeSymbols so decideSellStep advances to the next symbol
          // (or COMPLETE).
          const remainingSymbols = (
            meta.tradeSymbols ??
            ship.cargo.inventory
              .filter((item) => item.symbol !== "FUEL" && item.units > 0)
              .map((item) => item.symbol)
          ).filter((s) => s !== decision.tradeSymbol);

          const nextMeta: SellTaskMeta = {
            ...meta,
            tradeSymbols: remainingSymbols,
          };
          updateFleetTaskMetadata(task.id, nextMeta);
          updateTag("my-ships");
          return "continue";
        }

        case "FAILED":
          tickShipLogger.error("Sell error", {
            shipSymbol,
            taskType: "SELL",
            tradeSymbol: decision.tradeSymbol,
            message: outcome.message,
          });
          return failedTick(
            `SELL ${decision.tradeSymbol} failed: ${outcome.message}`,
            outcome.code
          );

        case "SOLD":
          if (outcome.unitsSold > 0) {
            tickShipLogger.info("Sold cargo", {
              shipSymbol,
              taskType: "SELL",
              tradeSymbol: decision.tradeSymbol,
              units: outcome.unitsSold,
              totalPrice: outcome.totalPrice,
              remainingUnits: outcome.remainingCargoUnits,
            });
          }
          updateTag("my-ships");
          updateTag("my-agent");
          return "continue";
      }
    }

    default:
      return "continue";
  }
}
