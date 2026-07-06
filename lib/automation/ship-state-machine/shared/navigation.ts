import type { components } from "@/lib/api/types";
import { planSameSystemRoute } from "@/lib/automation/navigation/route-planner";
import { decideRouteStep } from "@/lib/automation/navigation/route-policy";
import type { TickContext, TickFailureResult } from "@/lib/automation/types";
import { getFuelSourcesInSystem } from "@/lib/automation/market-intelligence";
import { createApiClient } from "@/lib/api/client";
import { updateNextTickAt } from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { recordCreditEvent } from "@/lib/db/fleet";

import type { Ship } from "../types";
import {
  extractApiErrorMeta,
  failedTick,
} from "./api-errors";
import {
  type RouteMetaCarrier,
  updateTaskRouteState,
} from "./route-state";
import { calcNextTickAt } from "./timing";
import { updateTag } from "./update-tag";

type DesiredNavStatus = Extract<components["schemas"]["ShipNavStatus"], "IN_ORBIT" | "DOCKED">;

export async function advanceTravelToWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: TickContext;
  targetWaypoint: string;
  taskLabel: string;
}): Promise<"arrived" | "continue" | TickFailureResult> {
  const { ship, client, targetWaypoint, taskLabel } = params;
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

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

  const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
    params: { path: { shipSymbol } },
    body: { waypointSymbol: targetWaypoint },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    return failedTick(
      `${taskLabel} navigate to ${targetWaypoint} failed: ${err.message}`,
      err.code
    );
  }
  updateTag("my-ships");
  return "continue";
}

export async function executeTaskRouteStep<T extends RouteMetaCarrier>(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: TickContext;
  taskId: number;
  meta: T;
  destinationWaypoint: string;
  taskLabel: string;
  /**
   * Override the flight mode used when planning a new route.
   * When set (e.g. "DRIFT" for bootstrap trades), the route planner will prefer
   * this mode instead of the ship's current flight mode. The ship's mode will
   * be updated via SET_FLIGHT_MODE before navigating if it differs.
   */
  preferredFlightMode?: components["schemas"]["ShipNavFlightMode"];
}): Promise<"arrived" | "continue" | TickFailureResult> {
  const {
    ship,
    client,
    ctx,
    taskId,
    meta,
    destinationWaypoint,
    taskLabel,
    preferredFlightMode,
  } = params;
  const { symbol: shipSymbol } = ship;

  const decision = decideRouteStep({
    shipWaypointSymbol: ship.nav.waypointSymbol,
    shipNavStatus: ship.nav.status,
    shipFlightMode: ship.nav.flightMode,
    shipFuelCurrent: ship.fuel.current,
    shipFuelCapacity: ship.fuel.capacity,
    destinationWaypoint,
    routeState: meta.routeState,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
      return "continue";

    case "PLAN_ROUTE": {
      const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);

      if (!waypoints) {
        updateTaskRouteState(taskId, meta, {
          destinationWaypoint,
          legs: [
            {
              waypointSymbol: destinationWaypoint,
              flightMode: ship.nav.flightMode,
              legType: "NAVIGATE",
            },
          ],
          legIndex: 0,
          plannedAt: Date.now(),
        });
        return "continue";
      }

      const fuelSourceWaypointSymbols = getFuelSourcesInSystem(
        waypoints,
        ctx.resetDate
      ).map((waypoint) => waypoint.symbol);

      const planned = planSameSystemRoute({
        shipWaypointSymbol: ship.nav.waypointSymbol,
        shipFlightMode: preferredFlightMode ?? ship.nav.flightMode,
        shipFuelCurrent: ship.fuel.current,
        shipFuelCapacity: ship.fuel.capacity,
        destinationWaypoint,
        waypoints,
        fuelSourceWaypointSymbols,
      });

      if (planned.kind === "BLOCKED") {
        return failedTick(`${taskLabel} travel blocked: ${planned.reason}`);
      }

      updateTaskRouteState(taskId, meta, planned.routeState);
      return "continue";
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel,
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "SET_FLIGHT_MODE": {
      const { error } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: decision.flightMode },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `${taskLabel} set flight mode ${decision.flightMode} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
      return "continue";
    }

    case "NAVIGATE": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: decision.waypointSymbol },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `${taskLabel} navigate to ${decision.waypointSymbol} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
      return "continue";
    }

    case "REFUEL": {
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

      const { data: refuelData, error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
        params: { path: { shipSymbol } },
      });

      if (!error) {
        const { resetDate } = await getServerResetDate();
        recordCreditEvent({
          resetDate: resetDate.toISOString(),
          shipSymbol,
          eventType: "REFUEL",
          tradeSymbol: refuelData.data.transaction.tradeSymbol,
          units: refuelData.data.transaction.units,
          creditDelta: -refuelData.data.transaction.totalPrice,
          creditsAfter: refuelData.data.agent.credits,
          waypointSymbol: refuelData.data.transaction.waypointSymbol,
        });
        updateTag("my-ships");
        updateTag("my-agent");
        return "continue";
      }

      const err = extractApiErrorMeta(error);
      return failedTick(
        `${taskLabel} refuel failed: ${cargoErr.message}; ${err.message}`,
        err.code ?? cargoErr.code
      );
    }

    case "ARRIVED": {
      if (decision.atDestination) {
        return "arrived";
      }

      if (!meta.routeState || decision.nextLegIndex === null) {
        return failedTick(`${taskLabel} route progression error`);
      }

      updateTaskRouteState(taskId, meta, {
        ...meta.routeState,
        legIndex: decision.nextLegIndex,
      });
      return "continue";
    }

    case "FAIL_BLOCKED":
      return failedTick(`${taskLabel} travel blocked: ${decision.reason}`);

    default:
      return "continue";
  }
}

export async function ensureShipStatusAtWaypoint(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  targetWaypoint: string;
  desiredStatus: DesiredNavStatus;
  taskLabel: string;
}): Promise<"arrived" | "continue" | TickFailureResult> {
  const { ship, client, targetWaypoint, desiredStatus, taskLabel } = params;
  const { symbol: shipSymbol } = ship;

  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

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
