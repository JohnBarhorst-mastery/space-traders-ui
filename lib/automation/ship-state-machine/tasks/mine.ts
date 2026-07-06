import { jettisonCargo } from "@/lib/actions/ships";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type { components } from "@/lib/api/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { classifyMinerTeamCargo } from "@/lib/automation/tasks/miner-team-policy";
import { decideMineStep } from "@/lib/automation/tasks/mine-policy";
import type {
  FleetTask,
  MineTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import { updateFleetTaskMetadata } from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  deleteSurveyBySignature,
  getSurveysForWaypoint,
  saveSurveys,
} from "@/lib/db/surveys";
import { calcDistance, calcFuelCost } from "@/lib/nav-estimates";
import { pickBestSurvey, storedSurveyToApiSurvey } from "@/lib/mining-utils";
import { canSurvey, getCooldownRemaining } from "@/lib/ship-capabilities";

import {
  getOutstandingContractDemandByDestinationWaypoint,
  type OutstandingContractDemand,
  toTeamPolicyContractTermMap,
} from "../shared/contracts";
import { extractApiErrorMeta, failedTick } from "../shared/api-errors";
import {
  advanceTravelToWaypoint,
  ensureShipStatusAtWaypoint,
} from "../shared/navigation";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

type GetCurrentWaypoint = (
  ship: Ship,
  ctx: TickContext
) => components["schemas"]["Waypoint"] | null;

export async function tickMine(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
  getCurrentWaypoint: GetCurrentWaypoint;
}): Promise<TickResult> {
  const { ship, task, ctx, getCurrentWaypoint } = params;
  const meta = JSON.parse(task.metadata) as MineTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const cargoTradeSymbols = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL" && item.units > 0)
    .map((item) => item.symbol);

  let teamPolicy: ReturnType<typeof classifyMinerTeamCargo> | null = null;
  if (meta.teamBaseMarket && cargoTradeSymbols.length > 0) {
    let contractDemandBySymbol = new Map<string, OutstandingContractDemand[]>();

    if (meta.teamBaseContractWaypoint) {
      const demand = await getOutstandingContractDemandByDestinationWaypoint({
        client,
        destinationWaypoint: meta.teamBaseContractWaypoint,
      });

      if (demand.error) {
        tickShipLogger.warn("Failed to fetch contracts for team MINE policy", {
          shipSymbol,
          taskType: "MINE",
          message: demand.error,
        });
      } else {
        contractDemandBySymbol = demand.demandBySymbol;
      }
    }

    teamPolicy = classifyMinerTeamCargo({
      tradeSymbols: cargoTradeSymbols,
      baseMarketWaypoint: meta.teamBaseMarket,
      localDeliverableTermsBySymbol:
        toTeamPolicyContractTermMap(contractDemandBySymbol),
      resetDate: ctx.resetDate,
    });
  }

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
          taskType: "MINE",
          tradeSymbol: item.symbol,
          units: item.units,
          message: jettison.error,
        });
      } else {
        tickShipLogger.info("Jettisoned non-team cargo", {
          shipSymbol,
          taskType: "MINE",
          tradeSymbol: item.symbol,
          units: item.units,
        });
      }

      return "continue";
    }
  }

  const currentWaypoint = getCurrentWaypoint(ship, ctx);
  const surveys = getSurveysForWaypoint(ship.nav.waypointSymbol);
  const bestSurvey = meta.depositSymbol
    ? pickBestSurvey(surveys, meta.depositSymbol)
    : null;

  const decision = decideMineStep({
    ship,
    meta,
    cooldownRemaining: getCooldownRemaining(ship),
    hasBestSurvey: Boolean(bestSurvey),
    canSurveyAtWaypoint: Boolean(currentWaypoint && canSurvey(ship, currentWaypoint)),
    handoffThreshold: ctx.settings.maintenance.minerHandoffThreshold,
  });

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      return "continue";

    case "FAIL_LOW_FUEL":
      tickShipLogger.warn("Fuel low - failing MINE to trigger REFUEL", {
        shipSymbol,
        taskType: "MINE",
        fuelPercent: Math.round(decision.fuelFraction * 100),
      });
      return "failed";

    case "TRAVEL": {
      // Mining drones have only 80 fuel capacity. A freshly-purchased drone may
      // be farther from the team's primary mining waypoint than it can reach in
      // CRUISE mode. When that's the case, switch to DRIFT (fuel cost = 1
      // regardless of distance) so the initial positioning leg always succeeds.
      if (ship.nav.flightMode !== "DRIFT") {
        const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate) ?? [];
        const targetWp = waypoints.find((wp) => wp.symbol === decision.targetWaypoint);
        if (targetWp) {
          const dist = calcDistance(
            ship.nav.route.destination.x,
            ship.nav.route.destination.y,
            targetWp.x,
            targetWp.y
          );
          const cruiseFuelNeeded = calcFuelCost(dist, ship.nav.flightMode);
          if (cruiseFuelNeeded > ship.fuel.capacity) {
            const { error } = await client.PATCH("/my/ships/{shipSymbol}/nav", {
              params: { path: { shipSymbol } },
              body: { flightMode: "DRIFT" },
            });
            if (error) {
              const err = extractApiErrorMeta(error);
              return failedTick(`MINE set flight mode DRIFT failed: ${err.message}`, err.code);
            }
            tickShipLogger.info("Switched to DRIFT for initial positioning leg", {
              shipSymbol,
              taskType: "MINE",
              targetWaypoint: decision.targetWaypoint,
              distanceUnits: Math.round(dist),
              fuelCapacity: ship.fuel.capacity,
              cruiseFuelNeeded: Math.round(cruiseFuelNeeded),
            });
            updateTag("my-ships");
            return "continue";
          }
        }
      }
      const travel = await advanceTravelToWaypoint({
        ship,
        client,
        ctx,
        targetWaypoint: decision.targetWaypoint,
        taskLabel: "MINE",
      });
      return travel === "arrived" ? "continue" : travel;
    }

    case "ENSURE_POSTURE": {
      const posture = await ensureShipStatusAtWaypoint({
        ship,
        client,
        targetWaypoint: decision.targetWaypoint,
        desiredStatus: decision.desiredStatus,
        taskLabel: "MINE",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "WAIT_COOLDOWN":
    case "WAIT_FOR_HAULER":
      return "continue";

    case "SET_WAITING_FOR_HAULER":
      updateFleetTaskMetadata(task.id, { ...meta, waitingForHauler: true });
      return "continue";

    case "COMPLETE":
      return "complete";

    case "EXTRACT_WITH_SURVEY": {
      if (!bestSurvey) return "continue";

      const { error } = await client.POST(
        "/my/ships/{shipSymbol}/extract/survey",
        {
          params: { path: { shipSymbol } },
          body: storedSurveyToApiSurvey(bestSurvey),
        }
      );
      if (error) {
        const errMsg = formatApiError(error);
        if (
          errMsg.toLowerCase().includes("exhaust") ||
          errMsg.toLowerCase().includes("expir")
        ) {
          deleteSurveyBySignature(bestSurvey.signature);
          return "continue";
        }
        tickShipLogger.error("Extract with survey error", {
          shipSymbol,
          taskType: "MINE",
          message: errMsg,
        });
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    }

    case "CREATE_SURVEY": {
      const { data, error } = await client.POST("/my/ships/{shipSymbol}/survey", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Survey error", {
          shipSymbol,
          taskType: "MINE",
          message: formatApiError(error),
        });
        return "failed";
      }
      saveSurveys(data.data.surveys);
      updateTag("my-ships");
      return "continue";
    }

    case "EXTRACT": {
      const { error } = await client.POST("/my/ships/{shipSymbol}/extract", {
        params: { path: { shipSymbol } },
      });
      if (error) {
        tickShipLogger.error("Extract error", {
          shipSymbol,
          taskType: "MINE",
          message: formatApiError(error),
        });
        return "failed";
      }
      updateTag("my-ships");
      return "continue";
    }

    default:
      return "continue";
  }
}
