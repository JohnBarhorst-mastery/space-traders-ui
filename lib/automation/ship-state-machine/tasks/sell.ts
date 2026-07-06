import { jettisonCargo } from "@/lib/actions/ships";
import { createApiClient } from "@/lib/api/client";
import { createAutomationLogger } from "@/lib/automation/logger";

import { decideSellStep } from "@/lib/automation/tasks/sell-policy";
import type {
  FleetTask,
  SellTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import { saveMarketSnapshot } from "@/lib/db/market";
import { recordCreditEvent, updateNextTickAt } from "@/lib/db/fleet";
import { hasFuelRefinery, hasOreRefinery } from "@/lib/ship-capabilities";

import {
  extractApiErrorMeta,
  failedTick,
  shouldJettisonAfterSellError,
  shouldRetrySellError,
} from "../shared/api-errors";
import {
  getOutstandingContractDemandByDestinationWaypoint,
  type OutstandingContractDemand,
} from "../shared/contracts";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { pickRefineProduceForSymbols } from "../shared/refining";
import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { calcNextTickAt } from "../shared/timing";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickSell(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as SellTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const cargoTradeSymbols = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL" && item.units > 0)
    .map((item) => item.symbol);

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
