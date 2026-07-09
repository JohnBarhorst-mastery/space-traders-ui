import { purchaseShip } from "@/lib/actions/shipyard";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { decidePurchaseStep } from "@/lib/automation/tasks/purchase-policy";
import type {
  FleetTask,
  PurchaseTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";

import {
  clearTaskRouteStateIfPresent,
} from "../shared/route-state";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { failedTick } from "../shared/api-errors";
import type { Ship } from "../types";

const tickPurchaseLogger = createAutomationLogger("tickPurchase");

export async function tickPurchase(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as PurchaseTaskMeta;
  const { targetShipyard, shipType } = meta;
  const client = getMutatingApiClient(ctx);

  const decision = decidePurchaseStep({ ship, meta });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? meta.targetShipyard
      : ship.nav.waypointSymbol === meta.targetShipyard
      ? meta.targetShipyard
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "PURCHASE",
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
