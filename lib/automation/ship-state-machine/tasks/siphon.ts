import { jettisonCargo, siphonResources } from "@/lib/actions/ships";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { classifyMinerTeamCargo } from "@/lib/automation/tasks/miner-team-policy";
import { decideSiphonStep } from "@/lib/automation/tasks/siphon-policy";
import type {
  FleetTask,
  SiphonTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import {
  getSiphonersAtWaypoint,
  updateFleetTaskMetadata,
  updateNextTickAt,
} from "@/lib/db/fleet";
import { canSiphon, getCooldownRemaining } from "@/lib/ship-capabilities";

import {
  clearTaskRouteStateIfPresent,
} from "../shared/route-state";
import {
  getOutstandingContractDemandByDestinationWaypoint,
  type OutstandingContractDemand,
  pickDeliverableCargo,
  toTeamPolicyContractTermMap,
} from "../shared/contracts";
import {
  advanceTravelToWaypoint,
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

type GetCurrentWaypoint = (
  ship: Ship,
  ctx: TickContext
) => components["schemas"]["Waypoint"] | null;

export async function tickSiphon(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
  getCurrentWaypoint: GetCurrentWaypoint;
}): Promise<TickResult> {
  const { ship, task, ctx, getCurrentWaypoint } = params;
  const meta = JSON.parse(task.metadata) as SiphonTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const cargoTradeSymbols = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL" && item.units > 0)
    .map((item) => item.symbol);

  let contractDemandBySymbol = new Map<string, OutstandingContractDemand[]>();
  if (meta.teamBaseContractWaypoint && cargoTradeSymbols.length > 0) {
    const demand = await getOutstandingContractDemandByDestinationWaypoint({
      client,
      destinationWaypoint: meta.teamBaseContractWaypoint,
    });
    if (demand.error) {
      tickShipLogger.warn("Failed to fetch contracts for team SIPHON policy", {
        shipSymbol,
        taskType: "SIPHON",
        message: demand.error,
      });
      return "continue";
    }
    contractDemandBySymbol = demand.demandBySymbol;
  }

  const teamPolicy =
    meta.teamBaseMarket && cargoTradeSymbols.length > 0
      ? classifyMinerTeamCargo({
          tradeSymbols: cargoTradeSymbols,
          baseMarketWaypoint: meta.teamBaseMarket,
          localDeliverableTermsBySymbol:
            toTeamPolicyContractTermMap(contractDemandBySymbol),
          resetDate: ctx.resetDate,
        })
      : null;

  const jettisonTeamCargoSymbol = teamPolicy?.jettisonSymbols.find((symbol) =>
    ship.cargo.inventory.some((item) => item.symbol === symbol && item.units > 0)
  );
  if (jettisonTeamCargoSymbol) {
    const item = ship.cargo.inventory.find(
      (cargoItem) =>
        cargoItem.symbol === jettisonTeamCargoSymbol && cargoItem.units > 0
    );
    if (item) {
      const jettison = await jettisonCargo(shipSymbol, item.symbol, item.units);
      if (jettison.error) {
        tickShipLogger.warn("Failed to jettison non-team cargo", {
          shipSymbol,
          taskType: "SIPHON",
          tradeSymbol: item.symbol,
          units: item.units,
          message: jettison.error,
        });
      } else {
        tickShipLogger.info("Jettisoned non-team cargo", {
          shipSymbol,
          taskType: "SIPHON",
          tradeSymbol: item.symbol,
          units: item.units,
        });
      }
      return "continue";
    }
  }

  if (meta.teamBaseContractWaypoint) {
    const deliverable = pickDeliverableCargo({
      inventory: ship.cargo.inventory,
      demandBySymbol: contractDemandBySymbol,
    });

    if (deliverable) {
      const routeStep = await executeTaskRouteStep({
        ship,
        client,
        ctx,
        taskId: task.id,
        meta,
        destinationWaypoint: meta.teamBaseContractWaypoint,
        taskLabel: "SIPHON_DELIVER_CONTRACT",
      });

      if (routeStep !== "arrived") {
        return routeStep;
      }

      clearTaskRouteStateIfPresent(task.id, meta);

      if (ship.nav.status !== "DOCKED") {
        const posture = await ensureShipStatusAtWaypoint({
          ship,
          client,
          targetWaypoint: meta.teamBaseContractWaypoint,
          desiredStatus: "DOCKED",
          taskLabel: "SIPHON_DELIVER_CONTRACT",
        });
        return posture === "arrived" ? "continue" : posture;
      }

      const { error } = await client.POST("/my/contracts/{contractId}/deliver", {
        params: { path: { contractId: deliverable.contractId } },
        body: {
          shipSymbol,
          tradeSymbol: deliverable.tradeSymbol,
          units: deliverable.units,
        },
      });
      if (error) {
        tickShipLogger.error("Team contract delivery failed", {
          shipSymbol,
          taskType: "SIPHON",
          contractId: deliverable.contractId,
          tradeSymbol: deliverable.tradeSymbol,
          units: deliverable.units,
          message: formatApiError(error),
        });
        return "failed";
      }

      ctx.onContractStateChanged?.();
      updateTag("my-contracts");
      updateTag("my-ships");
      return "continue";
    }
  }

  const nonFuelCargoUnits = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL")
    .reduce((sum, item) => sum + item.units, 0);
  const waitingSiphoners = getSiphonersAtWaypoint(meta.targetWaypoint, {
    waitingOnly: true,
  });

  const canHoldForHauler =
    Boolean(meta.haulerSymbol) &&
    ((meta.haulerSymbol !== "PENDING_HAULER" && waitingSiphoners.length > 0) ||
      nonFuelCargoUnits >= ship.cargo.capacity);
  if (canHoldForHauler && !meta.waitingForHauler) {
    updateFleetTaskMetadata(task.id, {
      ...meta,
      waitingForHauler: true,
    });
    return "continue";
  }

  if (meta.waitingForHauler) {
    if (meta.haulerSymbol === "PENDING_HAULER" && nonFuelCargoUnits < ship.cargo.capacity) {
      return "complete";
    }
    return "continue";
  }

  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const decision = decideSiphonStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    canSiphonAtWaypoint: currentWaypoint ? canSiphon(ship, currentWaypoint) : null,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "FAIL_LOW_FUEL":
      tickShipLogger.warn("Fuel low - failing SIPHON to trigger REFUEL", {
        shipSymbol,
        taskType: "SIPHON",
        fuelPercent: Math.round(decision.fuelFraction * 100),
      });
      return "failed";

    case "TRAVEL": {
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "SIPHON",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "SIPHON",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
      return "continue";

    case "COMPLETE":
      return "complete";

    case "FAIL_CANNOT_SIPHON":
      tickShipLogger.error("Cannot siphon at waypoint", {
        shipSymbol,
        taskType: "SIPHON",
        waypointSymbol: ship.nav.waypointSymbol,
      });
      return "failed";

    case "SIPHON": {
      const response = await siphonResources(shipSymbol);
      if (response.error) {
        tickShipLogger.error("Siphon error", {
          shipSymbol,
          taskType: "SIPHON",
          message: response.error,
        });
        return "failed";
      }

      const cooldownSecs = response.cooldown?.remainingSeconds ?? 0;
      if (cooldownSecs > 0) {
        updateNextTickAt(shipSymbol, Date.now() + cooldownSecs * 1000);
      }

      return "continue";
    }

    default:
      return "continue";
  }
}
