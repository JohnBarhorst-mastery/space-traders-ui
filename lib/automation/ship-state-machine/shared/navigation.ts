import type { components } from "@/lib/api/types";
import {
  computeNextReplanAttempts,
  decideRouteStep,
  isSameStateReplan,
} from "@/lib/automation/navigation/route-policy";
import type { TickFailureResult } from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import {
  buildSystemGraph,
  planRoute,
} from "@/lib/automation/routing";
import { unifiedRouteToTaskRouteState } from "@/lib/automation/routing/task-state-adapter";
import { createApiClient } from "@/lib/api/client";
import { createAutomationLogger } from "@/lib/automation/logger";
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

const logger = createAutomationLogger("taskRouteStep");

export async function executeTaskRouteStep<T extends RouteMetaCarrier>(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  ctx: ExecuteContext;
  taskId: number;
  meta: T;
  destinationWaypoint: string;
  taskLabel: string;
  /**
   * Override the flight mode used when planning a new route.
   *
   * When `"BURN"`, the unified planner is allowed to include BURN edges in
   * the route (in addition to CRUISE/DRIFT). Any other value only affects
   * the ship's flight-mode `PATCH` before navigating — the planner itself
   * always chooses the cheapest CRUISE/DRIFT combination available.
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
      // ── Replan-loop guard ─────────────────────────────────────────────────
      // If we've already replanned this same route N times from the same
      // ship state without any real progress, the planner is spinning on an
      // infeasible plan. Fail the task so the orchestrator can escalate
      // (SELL fallback, JETTISON, REFUEL, or manual rescue) instead of
      // silently ticking forever. See
      // `.opencode/plans/stalled-ships-diagnosis.md` root cause A.
      const sameStateReplan = isSameStateReplan({
        previousRouteState: meta.routeState,
        currentOriginWaypoint: ship.nav.waypointSymbol,
        currentFuel: ship.fuel.current,
        destinationWaypoint,
      });
      const nextReplanAttempts = computeNextReplanAttempts(
        meta.routeState?.replanAttempts,
        sameStateReplan
      );
      if (nextReplanAttempts > ctx.settings.routing.maxReplanAttempts) {
        logger.warn("route replan loop — failing task", {
          shipSymbol,
          destination: destinationWaypoint,
          replanAttempts: nextReplanAttempts,
          maxReplanAttempts: ctx.settings.routing.maxReplanAttempts,
          currentFuel: ship.fuel.current,
          currentWaypoint: ship.nav.waypointSymbol,
          plannedLeg:
            meta.routeState &&
            meta.routeState.legs[meta.routeState.legIndex],
          taskLabel,
        });
        return failedTick(
          `${taskLabel} route replan loop: no progress after ${nextReplanAttempts} attempts (dest=${destinationWaypoint}, at=${ship.nav.waypointSymbol}, fuel=${ship.fuel.current})`
        );
      }

      const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate);

      if (!waypoints) {
        updateTaskRouteState(taskId, meta, {
          destinationWaypoint,
          legs: [
            {
              waypointSymbol: destinationWaypoint,
              flightMode: ship.nav.flightMode,
              legType: "NAVIGATE",
              fuelCost: 0,
            },
          ],
          legIndex: 0,
          plannedAt: Date.now(),
          fuelAtPlanTime: ship.fuel.current,
          originWaypoint: ship.nav.waypointSymbol,
          replanAttempts: nextReplanAttempts,
        });
        return "continue";
      }

      const graph = buildSystemGraph({
        systemSymbol: ship.nav.systemSymbol,
        waypoints,
        resetDate: ctx.resetDate,
      });

      const allowedModes: components["schemas"]["ShipNavFlightMode"][] =
        preferredFlightMode === "BURN"
          ? ["BURN", "CRUISE", "DRIFT"]
          : ["CRUISE", "DRIFT"];

      const route = planRoute({
        ship: {
          originSymbol: ship.nav.waypointSymbol,
          fuelCurrent: ship.fuel.current,
          fuelCapacity: ship.fuel.capacity,
          engineSpeed: ship.engine.speed,
          allowedModes,
        },
        destinationSymbol: destinationWaypoint,
        graph,
        driftPenaltyMultiplier: ctx.settings.routing.driftPenaltyMultiplier,
        plausibleFuelCostMultiplier:
          ctx.settings.routing.plausibleFuelCostMultiplier,
      });

      if (route.kind === "BLOCKED") {
        return failedTick(`${taskLabel} travel blocked: ${route.reason}`);
      }

      const taskState = unifiedRouteToTaskRouteState({
        route,
        destinationWaypoint,
        fuelAtPlanTime: ship.fuel.current,
      });

      if (!taskState) {
        return failedTick(`${taskLabel} unified planner produced no route`);
      }

      // A zero-leg route means origin === destination; treat as arrived.
      if (taskState.legs.length === 0) {
        return "arrived";
      }

      updateTaskRouteState(taskId, meta, {
        ...taskState,
        originWaypoint: ship.nav.waypointSymbol,
        replanAttempts: nextReplanAttempts,
      });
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
        // Belt-and-suspenders diagnostic. After the preflight fuel guard in
        // decideRouteStep, 4203 (insufficient fuel) should be extremely rare
        // — every real occurrence means the plan-vs-execute reconciliation
        // let a bad leg slip through. Log everything we know so post-mortem
        // can trace it.
        if (err.code === 4203) {
          const plannedLeg =
            meta.routeState &&
            meta.routeState.legs[meta.routeState.legIndex];
          logger.error("navigate 4203 escaped preflight", {
            shipSymbol,
            destination: decision.waypointSymbol,
            currentFuel: ship.fuel.current,
            fuelCapacity: ship.fuel.capacity,
            flightMode: ship.nav.flightMode,
            plannedLeg,
            routeStatePlannedAt: meta.routeState?.plannedAt,
            routeStateFuelAtPlanTime: meta.routeState?.fuelAtPlanTime,
            taskLabel,
          });
        }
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

      // Advancing to the next leg is real progress — reset the replan
      // counter so a legitimate future PLAN_ROUTE (e.g. after a refuel
      // stop) doesn't inherit stale attempts.
      updateTaskRouteState(taskId, meta, {
        ...meta.routeState,
        legIndex: decision.nextLegIndex,
        replanAttempts: 0,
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
