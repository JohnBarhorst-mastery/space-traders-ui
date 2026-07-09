import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { decideScrapStep } from "@/lib/automation/tasks/scrap-policy";
import type {
  FleetTask,
  ScrapTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { createAutomationLogger } from "@/lib/automation/logger";
import { recordCreditEvent } from "@/lib/db/fleet";

import {
  clearTaskRouteStateIfPresent,
} from "../shared/route-state";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickScrap(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as ScrapTaskMeta;
  const client = getMutatingApiClient(ctx);
  const { symbol: shipSymbol } = ship;

  const decision = decideScrapStep({ ship, meta });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? meta.targetWaypoint
      : ship.nav.waypointSymbol === meta.targetWaypoint
      ? meta.targetWaypoint
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "SCRAP",
    });

    if (routeStep !== "arrived") {
      return routeStep;
    }
  } else if (decision.kind !== "WAIT_IN_TRANSIT") {
    clearTaskRouteStateIfPresent(task.id, meta);
  }

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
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
        taskLabel: "SCRAP",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "SCRAP": {
      const { data, error } = await client.POST("/my/ships/{shipSymbol}/scrap", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Scrap error", {
          shipSymbol,
          taskType: "SCRAP",
          message: formatApiError(error),
        });
        return "failed";
      }

      if (data?.data?.transaction) {
        const { transaction, agent } = data.data;
        recordCreditEvent({
          resetDate: ctx.resetDate.toISOString(),
          shipSymbol,
          eventType: "SCRAP",
          creditDelta: transaction.totalPrice,
          creditsAfter: agent.credits,
          waypointSymbol: ship.nav.waypointSymbol,
        });
      }

      updateTag("my-ships");
      updateTag("my-agent");

      tickShipLogger.info("Scrapped ship", {
        shipSymbol,
        taskType: "SCRAP",
        targetWaypoint: meta.targetWaypoint,
        scrapValue: data?.data?.transaction?.totalPrice,
      });

      return "complete";
    }

    default:
      return "continue";
  }
}
