import { createApiClient } from "@/lib/api/client";
import { createAutomationLogger } from "@/lib/automation/logger";
import type {
  FleetTask,
  RefuelTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";
import { getMutatingApiClient } from "@/lib/automation/tick-context";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { recordCreditEvent } from "@/lib/db/fleet";
import { updateFleetTaskMetadata } from "@/lib/db/fleet";

import {
  extractApiErrorMeta,
  failedTick,
} from "../shared/api-errors";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickRefuel(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as RefuelTaskMeta;
  const client = getMutatingApiClient(ctx);
  const { symbol: shipSymbol } = ship;

  // REFUEL travel goes through `executeTaskRouteStep`. Dijkstra finds a
  // multi-hop CRUISE chain when it exists (including PLAUSIBLE marketplaces)
  // and only DRIFTs when literally no other path exists. Refueling logic
  // (the actual /refuel API call) is handled below once we've arrived.
  //
  // Ships already IN_TRANSIT deferring to the state machine is handled by
  // executeTaskRouteStep's WAIT_IN_TRANSIT branch — no separate check needed.
  if (ship.nav.waypointSymbol !== meta.targetWaypoint) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: meta.targetWaypoint,
      taskLabel: "REFUEL",
      // Restore CRUISE preference: prior task may have left the ship in
      // DRIFT. The unified planner will still emit a DRIFT leg if no
      // CRUISE-viable chain exists.
      preferredFlightMode: "CRUISE",
    });
    return routeStep === "arrived" ? "continue" : routeStep;
  }

  // Arrived at the refuel target — dock if not already, then refuel.
  if (ship.nav.status !== "DOCKED") {
    const posture = await ensureShipStatusAtWaypoint({
      ship,
      client,
      targetWaypoint: meta.targetWaypoint,
      desiredStatus: "DOCKED",
      taskLabel: "REFUEL",
    });
    return posture === "arrived" ? "continue" : posture;
  }

  return performRefuel({
    ship,
    client,
    shipSymbol,
    taskId: task.id,
    metaBeforeCompletion: meta,
  });
}

// ─── Refuel action ────────────────────────────────────────────────────────────

/**
 * Execute the actual /refuel API call and complete the task.
 *
 * Restores CRUISE flight mode on success so a prior DRIFT doesn't leak into
 * the next task, and clears the persisted routeState so the next REFUEL
 * task assignment starts fresh.
 */
async function performRefuel(params: {
  ship: Ship;
  client: ReturnType<typeof createApiClient>;
  shipSymbol: string;
  taskId: number;
  metaBeforeCompletion: RefuelTaskMeta;
}): Promise<TickResult> {
  const {
    ship,
    client,
    shipSymbol,
    taskId,
    metaBeforeCompletion,
  } = params;

  // Short-circuit when the tank is already full. The route planner can insert
  // REFUEL_STOP legs mid-route, so a ship can arrive at `meta.targetWaypoint`
  // already at capacity. Without this guard, both refuel API calls below fail
  // with error 4217 ("ship fuel tank is already full") → the task is marked
  // FAILED → failure tracking gets an unrelated REFUEL:4217 key that pollutes
  // the SELL:MEDICINE backoff. Treat "already full" as trivially complete.
  if (ship.fuel.capacity > 0 && ship.fuel.current >= ship.fuel.capacity) {
    if (ship.nav.flightMode !== "CRUISE") {
      await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: "CRUISE" },
      });
    }
    if (metaBeforeCompletion.routeState) {
      const cleared: RefuelTaskMeta = {
        ...metaBeforeCompletion,
        routeState: undefined,
      };
      updateFleetTaskMetadata(taskId, cleared);
    }
    return "complete";
  }

  const { error: cargoRefuelErr } = await client.POST(
    "/my/ships/{shipSymbol}/refuel",
    {
      params: { path: { shipSymbol } },
      body: { fromCargo: true },
    }
  );

  if (!cargoRefuelErr) {
    if (ship.nav.flightMode !== "CRUISE") {
      await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: "CRUISE" },
      });
    }
    if (metaBeforeCompletion.routeState) {
      const cleared: RefuelTaskMeta = {
        ...metaBeforeCompletion,
        routeState: undefined,
      };
      updateFleetTaskMetadata(taskId, cleared);
    }
    updateTag("my-ships");
    return "complete";
  }

  const cargoErr = extractApiErrorMeta(cargoRefuelErr);

  const { data: refuelData, error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
    params: { path: { shipSymbol } },
  });
  if (error) {
    const err = extractApiErrorMeta(error);
    tickShipLogger.error("Refuel error", {
      shipSymbol,
      taskType: "REFUEL",
      message: `${cargoErr.message}; ${err.message}`,
    });
    return failedTick(
      `REFUEL failed: ${cargoErr.message}; ${err.message}`,
      err.code ?? cargoErr.code
    );
  }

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

  if (ship.nav.flightMode !== "CRUISE") {
    await client.PATCH("/my/ships/{shipSymbol}/nav", {
      params: { path: { shipSymbol } },
      body: { flightMode: "CRUISE" },
    });
  }

  if (metaBeforeCompletion.routeState) {
    const cleared: RefuelTaskMeta = {
      ...metaBeforeCompletion,
      routeState: undefined,
    };
    updateFleetTaskMetadata(taskId, cleared);
  }

  updateTag("my-ships");
  updateTag("my-agent");
  return "complete";
}
