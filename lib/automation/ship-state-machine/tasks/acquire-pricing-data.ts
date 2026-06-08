import { createApiClient } from "@/lib/api/client";
import { getMarket } from "@/lib/api/queries/market";
import { getLiveShipyard } from "@/lib/api/queries/shipyard";
import { decideAcquirePricingDataStep, shouldCompleteAcquirePricingDataSinglePass } from "@/lib/automation/tasks/scan-market-policy";
import type {
  AcquirePricingDataTaskMeta,
  FleetTask,
  LegacyScanMarketTaskMeta,
  PricingDataRouteTarget,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import {
  updateFleetTaskMetadata,
  updateNextTickAt,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { calcNextTickAt } from "../shared/timing";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

export async function tickAcquirePricingData(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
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

  const normalizedMeta: AcquirePricingDataTaskMeta = {
    route,
    routeIndex,
    singlePass:
      "singlePass" in rawMeta && typeof rawMeta.singlePass === "boolean"
        ? rawMeta.singlePass
        : undefined,
    routeState: "routeState" in rawMeta ? rawMeta.routeState : undefined,
  };

  const normalizedIndex =
    route.length > 0 ? ((routeIndex % route.length) + route.length) % route.length : 0;
  const activeRouteWaypoint = route[normalizedIndex]?.waypointSymbol;

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? normalizedMeta.routeState?.destinationWaypoint ?? activeRouteWaypoint ?? null
      : decision.kind === "ENSURE_POSTURE" || decision.kind === "ACQUIRE_PRICING_DATA"
      ? decision.targetWaypoint
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta: normalizedMeta,
      destinationWaypoint: routeDestination,
      taskLabel: "ACQUIRE_PRICING_DATA",
    });

    if (routeStep !== "arrived") {
      return routeStep;
    }
  } else if (decision.kind !== "WAIT_IN_TRANSIT") {
    clearTaskRouteStateIfPresent(task.id, normalizedMeta);
  }

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "SLEEP": {
      updateNextTickAt(ship.symbol, Date.now() + decision.sleepMs);
      return "continue";
    }

    case "TRAVEL": {
      return "continue";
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
      const target =
        route[normalizedIndex] ??
        route.find((item) => item.waypointSymbol === decision.targetWaypoint);

      if (target?.hasMarket) {
        await getMarket(ctx.token, ship.nav.systemSymbol, decision.targetWaypoint);
      }

      if (target?.hasShipyard) {
        await getLiveShipyard(
          ctx.token,
          ship.nav.systemSymbol,
          decision.targetWaypoint,
        );
      }

      if (shouldCompleteAcquirePricingDataSinglePass(normalizedMeta, decision.nextRouteIndex)) {
        return "complete";
      }

      updateFleetTaskMetadata(task.id, {
        ...normalizedMeta,
        routeIndex: decision.nextRouteIndex,
      });
      updateTag("my-ships");
      return "continue";
    }

    default:
      return "continue";
  }
}
