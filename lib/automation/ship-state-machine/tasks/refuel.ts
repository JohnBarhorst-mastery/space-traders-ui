import { createApiClient } from "@/lib/api/client";
import { createAutomationLogger } from "@/lib/automation/logger";
import { decideRefuelStep } from "@/lib/automation/tasks/refuel-policy";
import type {
  FleetTask,
  RefuelTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import { getServerResetDate } from "@/lib/api/queries/server-status";
import { recordCreditEvent } from "@/lib/db/fleet";

import {
  extractApiErrorMeta,
  failedTick,
} from "../shared/api-errors";
import { ensureShipStatusAtWaypoint } from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import { estimateFuelToWaypoint } from "../shared/waypoints";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickRefuel(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as RefuelTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const fuelNeededCurrent = estimateFuelToWaypoint(
    ship,
    meta.targetWaypoint,
    ctx,
    ship.nav.flightMode
  );

  const decision = decideRefuelStep({
    ship,
    targetWaypoint: meta.targetWaypoint,
    fuelNeededInCurrentMode: fuelNeededCurrent,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "REFUEL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "SET_FLIGHT_MODE": {
      const { error: modeErr } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
        params: { path: { shipSymbol } },
        body: { flightMode: decision.flightMode },
      });
      if (!modeErr) {
        updateTag("my-ships");
        return "continue";
      }

      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: decision.targetWaypoint },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `REFUEL navigate to ${decision.targetWaypoint} failed: ${err.message}`,
          err.code
        );
      }
      updateTag("my-ships");
      return "continue";
    }

    case "TRAVEL": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/navigate", {
        params: { path: { shipSymbol } },
        body: { waypointSymbol: decision.targetWaypoint },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        return failedTick(
          `REFUEL navigate to ${decision.targetWaypoint} failed: ${err.message}`,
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
        if (ship.nav.flightMode !== "CRUISE") {
          await client.PATCH("/my/ships/{shipSymbol}/nav", {
            params: { path: { shipSymbol } },
            body: { flightMode: "CRUISE" },
          });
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

      updateTag("my-ships");
      updateTag("my-agent");
      return "complete";
    }

    default:
      return "continue";
  }
}
