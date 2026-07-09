import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { decideRepairStep } from "@/lib/automation/tasks/repair-policy";
import type {
  FleetTask,
  RepairTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { createAutomationLogger } from "@/lib/automation/logger";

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

export async function tickRepair(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as RepairTaskMeta;
  const client = getMutatingApiClient(ctx);
  const { symbol: shipSymbol } = ship;

  const decision = decideRepairStep({ ship, meta });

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
      taskLabel: "REPAIR",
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
