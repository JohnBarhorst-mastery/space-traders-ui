import "server-only";

import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import type {
  FleetTask,
  TickContext,
  TickResult,
  MineTaskMeta,
  HaulTaskMeta,
  SellTaskMeta,
  SiphonTaskMeta,
  DeliverContractMeta,
  RefuelTaskMeta,
  AcquirePricingDataTaskMeta,
  LegacyScanMarketTaskMeta,
  PricingDataRouteTarget,
} from "@/lib/automation/types";
import { decideMineStep } from "@/lib/automation/tasks/mine-policy";
import { decideHaulStep } from "@/lib/automation/tasks/haul-policy";
import { decideRefuelStep } from "@/lib/automation/tasks/refuel-policy";
import {
  decideAcquirePricingDataStep,
  shouldCompleteAcquirePricingDataSinglePass,
} from "@/lib/automation/tasks/scan-market-policy";
import { decideSellStep } from "@/lib/automation/tasks/sell-policy";
import { decideSiphonStep } from "@/lib/automation/tasks/siphon-policy";
import { decideDeliverContractStep } from "@/lib/automation/tasks/deliver-contract-policy";
import { classifyMinerTeamCargo } from "@/lib/automation/tasks/miner-team-policy";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  getCooldownRemaining,
  canSiphon,
  canSurvey,
  hasOreRefinery,
  hasFuelRefinery,
} from "@/lib/ship-capabilities";
import {
  siphonResources,
  jettisonCargo,
} from "@/lib/actions/ships";
import {
  updateNextTickAt,
  recordCreditEvent,
  updateFleetTaskMetadata,
  getMinersAtWaypoint,
  getSiphonersAtWaypoint,
  getFleetTask,
} from "@/lib/db/fleet";
import { saveMarketSnapshot } from "@/lib/db/market";
import { getMarket } from "@/lib/api/queries/market";
import { getLiveShipyard } from "@/lib/api/queries/shipyard";
import { pickBestSurvey, storedSurveyToApiSurvey } from "@/lib/mining-utils";
import {
  getSurveysForWaypoint,
  deleteSurveyBySignature,
  saveSurveys,
} from "@/lib/db/surveys";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  clearTaskRouteStateIfPresent,
} from "./shared/route-state";
import {
  extractApiErrorMeta,
  failedTick,
  shouldJettisonAfterSellError,
  shouldRetrySellError,
} from "./shared/api-errors";
import { calcNextTickAt } from "./shared/timing";
import { pickRefineProduceForSymbols } from "./shared/refining";
import {
  getOutstandingContractDemandByDestinationWaypoint,
  type OutstandingContractDemand,
  pickDeliverableCargo,
  toTeamPolicyContractTermMap,
} from "./shared/contracts";
import {
  advanceTravelToWaypoint,
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "./shared/navigation";
import {
  estimateFuelToWaypoint,
  getCurrentWaypoint,
} from "./shared/waypoints";
import { updateTag } from "./shared/update-tag";
import { tickJettison } from "./tasks/jettison";
import { tickPurchase } from "./tasks/purchase";
import { tickRepair } from "./tasks/repair";
import { tickSurvey } from "./tasks/survey";
import type { Ship } from "./types";

const tickShipLogger = createAutomationLogger("tickShip");
const tickHaulLogger = createAutomationLogger("tickHaul");

// ─── Task tick handlers ───────────────────────────────────────────────────────

async function tickMine(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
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

async function tickHaul(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as HaulTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const singleRunMode = meta.singleRun === true;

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
      tickHaulLogger.warn("Failed to fetch contracts for team HAUL policy", {
        shipSymbol,
        taskType: "HAUL",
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
        tickHaulLogger.warn("Failed to jettison non-team cargo", {
          shipSymbol,
          taskType: "HAUL",
          tradeSymbol: item.symbol,
          units: item.units,
          message: jettison.error,
        });
      } else {
        tickHaulLogger.info("Jettisoned non-team cargo", {
          shipSymbol,
          taskType: "HAUL",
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
        taskLabel: "HAUL_DELIVER_CONTRACT",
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
          taskLabel: "HAUL_DELIVER_CONTRACT",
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
        tickHaulLogger.error("Team contract delivery failed", {
          shipSymbol,
          taskType: "HAUL",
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
  const singleRunCollectedCargo =
    meta.singleRunCollectedCargo === true || nonFuelCargoUnits > 0;

  if (singleRunMode && singleRunCollectedCargo && !meta.singleRunCollectedCargo) {
    updateFleetTaskMetadata(task.id, {
      ...meta,
      singleRunCollectedCargo: true,
    });
  }

  const waitingMiners = getMinersAtWaypoint(meta.miningWaypoint, {
    waitingOnly: true,
  });
  const waitingSiphoners = getSiphonersAtWaypoint(meta.miningWaypoint, {
    waitingOnly: true,
  });

  const teamSellableSymbols = teamPolicy
    ? new Set([...teamPolicy.refineSellSymbols, ...teamPolicy.sellRawSymbols])
    : null;
  const sellItem = ship.cargo.inventory.find(
    (item) =>
      item.symbol !== "FUEL" &&
      item.units > 0 &&
      (!teamSellableSymbols || teamSellableSymbols.has(item.symbol))
  );

  const teamRefineSymbols = teamPolicy
    ? new Set(teamPolicy.refineThenSellSymbols)
    : undefined;
  const decision = decideHaulStep({
    ship,
    meta,
    waitingProducersCount: waitingMiners.length + waitingSiphoners.length,
    nonFuelCargoUnits,
    singleRunCollectedCargo,
    hasSellableCargo: Boolean(sellItem),
    refineProduce: hasOreRefinery(ship) || hasFuelRefinery(ship)
      ? pickRefineProduceForSymbols(ship, teamRefineSymbols, {
          allowOre: hasOreRefinery(ship),
          allowFuel: hasFuelRefinery(ship),
        })
      : null,
  });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? null
      : ship.nav.waypointSymbol === meta.sellMarket
      ? meta.sellMarket
      : ship.nav.waypointSymbol === meta.miningWaypoint
      ? meta.miningWaypoint
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "HAUL",
    });

    if (routeStep !== "arrived") {
      return routeStep;
    }
  } else if (decision.kind !== "WAIT_IN_TRANSIT") {
    clearTaskRouteStateIfPresent(task.id, meta);
  }

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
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
        taskLabel: "HAUL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "PICKUP_FROM_MINERS": {
      for (const miner of waitingMiners) {
        const { data: minerData, error: minerErr } = await client.GET(
          "/my/ships/{shipSymbol}",
          {
            params: { path: { shipSymbol: miner.shipSymbol } },
          }
        );
        if (minerErr || !minerData) continue;

        const minerShip = minerData.data;
        if (minerShip.nav.waypointSymbol !== meta.miningWaypoint) continue;
        if (minerShip.nav.status !== ship.nav.status) continue;

        const transferable = minerShip.cargo.inventory.find((item) => item.units > 0);
        if (!transferable) continue;

        const freeSpace = Math.max(0, ship.cargo.capacity - ship.cargo.units);
        if (freeSpace <= 0) break;

        const units = Math.min(transferable.units, freeSpace);
        const { error: transferErr } = await client.POST(
          "/my/ships/{shipSymbol}/transfer",
          {
            params: { path: { shipSymbol: miner.shipSymbol } },
            body: {
              tradeSymbol: transferable.symbol,
              units,
              shipSymbol,
            },
          }
        );
        if (transferErr) {
          tickHaulLogger.warn("Transfer from miner failed", {
            shipSymbol,
            taskType: "HAUL",
            sourceShipSymbol: miner.shipSymbol,
            message: formatApiError(transferErr),
          });
          continue;
        }

        if (singleRunMode && !meta.singleRunCollectedCargo) {
          updateFleetTaskMetadata(task.id, {
            ...meta,
            singleRunCollectedCargo: true,
          });
        }

        const minerTask = getFleetTask(miner.mineTaskId);
        if (minerTask) {
          const minerMeta = JSON.parse(minerTask.metadata) as MineTaskMeta;
          updateFleetTaskMetadata(minerTask.id, {
            ...minerMeta,
            waitingForHauler: false,
          });
        }

        updateTag("my-ships");
        return "continue";
      }

      for (const siphoner of waitingSiphoners) {
        const { data: siphonData, error: siphonErr } = await client.GET(
          "/my/ships/{shipSymbol}",
          {
            params: { path: { shipSymbol: siphoner.shipSymbol } },
          }
        );
        if (siphonErr || !siphonData) continue;

        const siphonShip = siphonData.data;
        if (siphonShip.nav.waypointSymbol !== meta.miningWaypoint) continue;
        if (siphonShip.nav.status !== ship.nav.status) continue;

        const transferable = siphonShip.cargo.inventory.find(
          (item) => item.symbol !== "FUEL" && item.units > 0
        );
        if (!transferable) continue;

        const freeSpace = Math.max(0, ship.cargo.capacity - ship.cargo.units);
        if (freeSpace <= 0) break;

        const units = Math.min(transferable.units, freeSpace);
        const { error: transferErr } = await client.POST(
          "/my/ships/{shipSymbol}/transfer",
          {
            params: { path: { shipSymbol: siphoner.shipSymbol } },
            body: {
              tradeSymbol: transferable.symbol,
              units,
              shipSymbol,
            },
          }
        );
        if (transferErr) {
          tickHaulLogger.warn("Transfer from siphoner failed", {
            shipSymbol,
            taskType: "HAUL",
            sourceShipSymbol: siphoner.shipSymbol,
            message: formatApiError(transferErr),
          });
          continue;
        }

        if (singleRunMode && !meta.singleRunCollectedCargo) {
          updateFleetTaskMetadata(task.id, {
            ...meta,
            singleRunCollectedCargo: true,
          });
        }

        const siphonerTask = getFleetTask(siphoner.siphonTaskId);
        if (siphonerTask) {
          const siphonMeta = JSON.parse(siphonerTask.metadata) as SiphonTaskMeta;
          updateFleetTaskMetadata(siphonerTask.id, {
            ...siphonMeta,
            waitingForHauler: false,
          });
        }

        updateTag("my-ships");
        return "continue";
      }

      return "continue";
    }

    case "REFINE": {
      const { data: refineData, error: refineErr } = await client.POST(
        "/my/ships/{shipSymbol}/refine",
        {
          params: { path: { shipSymbol } },
          body: { produce: decision.produce },
        }
      );

      if (!refineErr && refineData) {
        updateTag("my-ships");
      }

      return "continue";
    }

    case "SELL": {
      if (!sellItem) return "continue";

      const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
        params: { path: { shipSymbol } },
        body: { symbol: sellItem.symbol, units: sellItem.units },
      });
      if (error) {
        const message = formatApiError(error);
        if (shouldRetrySellError(message)) {
          tickHaulLogger.warn("Sell retry", {
            shipSymbol,
            taskType: "HAUL",
            message,
          });
          return "continue";
        }

        if (shouldJettisonAfterSellError(message)) {
          const jettison = await jettisonCargo(
            shipSymbol,
            sellItem.symbol,
            sellItem.units
          );
          if (!jettison.error) {
            tickHaulLogger.warn("Jettison fallback after sell failure", {
              shipSymbol,
              taskType: "HAUL",
              tradeSymbol: sellItem.symbol,
              message,
            });
            return "continue";
          }
        }

        tickHaulLogger.error("Sell error", {
          shipSymbol,
          taskType: "HAUL",
          message,
        });
        return "failed";
      }

      recordCreditEvent({
        resetDate: ctx.resetDate.toISOString(),
        shipSymbol,
        eventType: "SELL",
        tradeSymbol: sellItem.symbol,
        units: sellItem.units,
        creditDelta: data.data.transaction.totalPrice,
        creditsAfter: data.data.agent.credits,
        waypointSymbol: ship.nav.waypointSymbol,
      });

      updateTag("my-ships");
      updateTag("my-agent");
      return "continue";
    }

    case "COMPLETE":
      return "complete";

    case "WAIT":
    default:
      return "continue";
  }
}

async function tickSiphon(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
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

async function tickSell(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as SellTaskMeta;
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
      tickShipLogger.warn("Failed to fetch contracts for team SELL policy", {
        shipSymbol,
        taskType: "SELL",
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
          taskType: "SELL",
          tradeSymbol: item.symbol,
          units: item.units,
          message: jettison.error,
        });
      } else {
        tickShipLogger.info("Jettisoned non-team cargo", {
          shipSymbol,
          taskType: "SELL",
          tradeSymbol: item.symbol,
          units: item.units,
        });
      }
      return "continue";
    }
  }

  let tradeSymbols = meta.tradeSymbols;
  let teamRefineSymbols: Set<string> | undefined;
  if (teamPolicy) {
    const allowedSellSymbols = new Set([
      ...teamPolicy.refineSellSymbols,
      ...teamPolicy.sellRawSymbols,
    ]);
    const nextTradeSymbols = meta.tradeSymbols ?? [...allowedSellSymbols];
    tradeSymbols = nextTradeSymbols.filter((symbol) => allowedSellSymbols.has(symbol));
    teamRefineSymbols = new Set(teamPolicy.refineThenSellSymbols);

    if (
      tradeSymbols.length === 0 &&
      teamPolicy.deliverLocalSymbols.length > 0 &&
      teamPolicy.jettisonSymbols.length === 0
    ) {
      return "complete";
    }
  }

  const decision = decideSellStep({
    ship,
    targetMarket: meta.targetMarket,
    tradeSymbols,
    refineProduce: hasOreRefinery(ship) || hasFuelRefinery(ship)
      ? pickRefineProduceForSymbols(ship, teamRefineSymbols, {
          allowOre: hasOreRefinery(ship),
          allowFuel: hasFuelRefinery(ship),
        })
      : null,
  });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? meta.targetMarket
      : ship.nav.waypointSymbol === meta.targetMarket
      ? meta.targetMarket
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "SELL",
    });

    if (routeStep !== "arrived") {
      return routeStep;
    }
  } else if (decision.kind !== "WAIT_IN_TRANSIT") {
    clearTaskRouteStateIfPresent(task.id, meta);
  }

  switch (decision.kind) {
    case "WAIT_IN_TRANSIT":
      updateNextTickAt(ship.symbol, calcNextTickAt(ship));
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
        taskLabel: "SELL",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "REFINE": {
      const { data: refineData, error: refineErr } = await client.POST(
        "/my/ships/{shipSymbol}/refine",
        {
          params: { path: { shipSymbol } },
          body: { produce: decision.produce },
        }
      );

      if (!refineErr && refineData) {
        updateTag("my-ships");
        return "continue";
      }

      return "continue";
    }

    case "COMPLETE":
      return "complete";

    case "SELL": {
      const { data, error } = await client.POST("/my/ships/{shipSymbol}/sell", {
        params: { path: { shipSymbol } },
        body: { symbol: decision.tradeSymbol, units: decision.units },
      });
      if (error) {
        const err = extractApiErrorMeta(error);
        const message = err.message;
        if (shouldRetrySellError(message)) {
          tickShipLogger.warn("Sell retry", {
            shipSymbol,
            taskType: "SELL",
            message,
          });
          return "continue";
        }

        if (shouldJettisonAfterSellError(message)) {
          const jettison = await jettisonCargo(
            shipSymbol,
            decision.tradeSymbol,
            decision.units
          );
          if (!jettison.error) {
            tickShipLogger.warn("Jettison fallback after sell failure", {
              shipSymbol,
              taskType: "SELL",
              tradeSymbol: decision.tradeSymbol,
              message,
            });
            return "continue";
          }
        }

        tickShipLogger.error("Sell error", {
          shipSymbol,
          taskType: "SELL",
          message,
        });
        return failedTick(
          `SELL ${decision.tradeSymbol} failed: ${message}`,
          err.code
        );
      }

      if (data) {
        recordCreditEvent({
          resetDate: ctx.resetDate.toISOString(),
          shipSymbol,
          eventType: "SELL",
          tradeSymbol: decision.tradeSymbol,
          units: decision.units,
          creditDelta: data.data.transaction.totalPrice,
          creditsAfter: data.data.agent.credits,
          waypointSymbol: ship.nav.waypointSymbol,
        });

        if ("tradeGoods" in data.data && data.data.tradeGoods) {
          saveMarketSnapshot({
            symbol: ship.nav.waypointSymbol,
            exports: [],
            imports: [],
            exchange: [],
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            tradeGoods: (data.data as any).tradeGoods,
          });
        }
      }

      updateTag("my-ships");
      updateTag("my-agent");
      return "continue";
    }

    default:
      return "continue";
  }
}

async function tickDeliverContract(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  const meta = JSON.parse(task.metadata) as DeliverContractMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;

  const decision = decideDeliverContractStep({ ship, meta });

  const routeDestination =
    decision.kind === "TRAVEL"
      ? decision.targetWaypoint
      : decision.kind === "WAIT_IN_TRANSIT"
      ? meta.routeState?.destinationWaypoint ?? meta.destinationWaypoint
      : ship.nav.waypointSymbol === meta.destinationWaypoint
      ? meta.destinationWaypoint
      : null;

  if (routeDestination) {
    const routeStep = await executeTaskRouteStep({
      ship,
      client,
      ctx,
      taskId: task.id,
      meta,
      destinationWaypoint: routeDestination,
      taskLabel: "DELIVER_CONTRACT",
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
        taskLabel: "DELIVER_CONTRACT",
      });
      return posture === "arrived" ? "continue" : posture;
    }

    case "FAIL_NO_CARGO":
      tickShipLogger.error("No cargo to deliver", {
        shipSymbol,
        taskType: "DELIVER_CONTRACT",
        tradeSymbol: meta.tradeSymbol,
        contractId: meta.contractId,
      });
      return "failed";

    case "DELIVER": {
      const { data, error } = await client.POST(
        "/my/contracts/{contractId}/deliver",
        {
          params: { path: { contractId: meta.contractId } },
          body: {
            shipSymbol,
            tradeSymbol: meta.tradeSymbol,
            units: decision.units,
          },
        }
      );
      if (error) {
        tickShipLogger.error("Deliver contract error", {
          shipSymbol,
          taskType: "DELIVER_CONTRACT",
          contractId: meta.contractId,
          tradeSymbol: meta.tradeSymbol,
          message: formatApiError(error),
        });
        return "failed";
      }

      ctx.onContractStateChanged?.();

      updateTag("my-contracts");
      updateTag("my-ships");

      const contract = data.data.contract;
      const isFulfilled =
        contract.terms.deliver?.every(
          (d) => d.unitsFulfilled >= d.unitsRequired
        ) ?? false;

      return isFulfilled ? "complete" : "continue";
    }

    default:
      return "continue";
  }
}

async function tickRefuel(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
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

      const { error } = await client.POST("/my/ships/{shipSymbol}/refuel", {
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

// ─── ACQUIRE_PRICING_DATA tick ───────────────────────────────────────────────

/**
 * Patrol a deterministic pricing route, collecting market/shipyard snapshots.
 *
 * For each waypoint in the route, gathers both data sources when present.
 * Legacy SCAN_MARKET metadata is supported and upgraded in-place on first scan.
 */
async function tickAcquirePricingData(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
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

// ─── PURCHASE tick ────────────────────────────────────────────────────────────

/**
 * Travel to a shipyard and purchase a specific ship type.
 * Completes once the purchase succeeds; fails on API error.
 */
// ─── Main export ───────────────────────────────────────────────────────────────

/**
 * Execute one tick for a ship against its current task.
 *
 * Performs at most one API action per call, then returns.
 * The automation loop calls this every tick for each automated ship.
 */
export async function tickShip(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<TickResult> {
  if (ship.nav.status === "IN_TRANSIT") {
    updateNextTickAt(ship.symbol, calcNextTickAt(ship));
    return "continue";
  }

  try {
    switch (task.type) {
      case "MINE":
        return await tickMine(ship, task, ctx);
      case "HAUL":
        return await tickHaul(ship, task, ctx);
      case "SIPHON":
        return await tickSiphon(ship, task, ctx);
      case "SURVEY":
        return await tickSurvey({ ship, task, ctx, getCurrentWaypoint });
      case "SELL":
        return await tickSell(ship, task, ctx);
      case "JETTISON":
        return await tickJettison(ship, task, ctx);
      case "DELIVER_CONTRACT":
        return await tickDeliverContract(ship, task, ctx);
      case "REFUEL":
        return await tickRefuel(ship, task, ctx);
      case "REPAIR":
        return await tickRepair({ ship, task, ctx });
      case "ACQUIRE_PRICING_DATA":
      case "SCAN_MARKET":
        return await tickAcquirePricingData(ship, task, ctx);
      case "PURCHASE":
        return await tickPurchase({ ship, task, ctx });
      default: {
        const exhaustiveCheck: never = task.type;
        tickShipLogger.error("Unknown task type", {
          shipSymbol: ship.symbol,
          taskType: String(exhaustiveCheck),
        });
        return "failed";
      }
    }
  } catch (err) {
    tickShipLogger.error(
      "Unexpected ship tick error",
      { shipSymbol: ship.symbol, taskType: task.type },
      err
    );
    return "failed";
  }
}
