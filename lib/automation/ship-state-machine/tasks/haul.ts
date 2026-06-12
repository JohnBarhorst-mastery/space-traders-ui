import { jettisonCargo } from "@/lib/actions/ships";
import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getBestNetSellMarketForCargo } from "@/lib/automation/market-intelligence";
import { classifyMinerTeamCargo } from "@/lib/automation/tasks/miner-team-policy";
import { decideHaulStep } from "@/lib/automation/tasks/haul-policy";
import type {
  FleetTask,
  HaulTaskMeta,
  MineTaskMeta,
  SiphonTaskMeta,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import {
  getFleetTask,
  getMinersAtWaypoint,
  getSiphonersAtWaypoint,
  recordCreditEvent,
  updateFleetTaskMetadata,
  updateNextTickAt,
} from "@/lib/db/fleet";
import { hasFuelRefinery, hasOreRefinery } from "@/lib/ship-capabilities";

import {
  shouldJettisonAfterSellError,
  shouldRetrySellError,
} from "../shared/api-errors";
import {
  getOutstandingContractDemandByDestinationWaypoint,
  type OutstandingContractDemand,
  pickDeliverableCargo,
  toTeamPolicyContractTermMap,
} from "../shared/contracts";
import {
  ensureShipStatusAtWaypoint,
  executeTaskRouteStep,
} from "../shared/navigation";
import { pickRefineProduceForSymbols } from "../shared/refining";
import { clearTaskRouteStateIfPresent } from "../shared/route-state";
import { calcNextTickAt } from "../shared/timing";
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickHaulLogger = createAutomationLogger("tickHaul");

export async function tickHaul(params: {
  ship: Ship;
  task: FleetTask;
  ctx: TickContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as HaulTaskMeta;
  const client = createApiClient(ctx.token);
  const { symbol: shipSymbol } = ship;
  const singleRunMode = meta.singleRun === true;
  // Query ALL producers at the mining waypoint (not just those that have
  // signalled waitingForHauler). The hauler proactively collects from every
  // miner/siphoner at the location rather than waiting for a full-cargo signal.
  const allMiners = getMinersAtWaypoint(meta.miningWaypoint);
  const allSiphoners = getSiphonersAtWaypoint(meta.miningWaypoint);
  const shouldCollectBeforeDelivery =
    ship.cargo.units < ship.cargo.capacity &&
    allMiners.length + allSiphoners.length > 0;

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

  // Jettison non-team cargo when:
  // - cargo is full (no collection benefit) OR there are no active producers, OR
  // - ship is already IN_ORBIT at the sell market — jettison before docking so
  //   we don't get stuck at sell market when all remaining cargo is non-sellable.
  // Use meta.sellMarket here (not the dynamic bestNetSellMarket, which is
  // computed later and only covers sellable cargo anyway).
  // Jettison is only attempted in orbit; never while DOCKED (game rule).
  const canJettisonHere =
    ship.nav.status === "IN_ORBIT" &&
    (!shouldCollectBeforeDelivery || ship.nav.waypointSymbol === meta.sellMarket);
  if (canJettisonHere) {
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
  }

  if (meta.teamBaseContractWaypoint && !shouldCollectBeforeDelivery) {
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

  const teamSellableSymbols = teamPolicy
    ? new Set([...teamPolicy.refineSellSymbols, ...teamPolicy.sellRawSymbols])
    : null;
  const sellItem = ship.cargo.inventory.find(
    (item) =>
      item.symbol !== "FUEL" &&
      item.units > 0 &&
      (!teamSellableSymbols || teamSellableSymbols.has(item.symbol))
  );

  const pricingCargo = ship.cargo.inventory
    .filter((item) => item.symbol !== "FUEL" && item.units > 0)
    .filter((item) => !teamSellableSymbols || teamSellableSymbols.has(item.symbol))
    .map((item) => ({
      symbol: item.symbol,
      units: item.units,
    }));

  const bestNetSellMarket =
    pricingCargo.length > 0
      ? getBestNetSellMarketForCargo({
          ship,
          cargo: pricingCargo,
          resetDate: ctx.resetDate,
          returnWaypointSymbol: meta.miningWaypoint,
        })
      : null;
  const sellMarket = bestNetSellMarket?.waypointSymbol ?? meta.sellMarket;

  const teamRefineSymbols = teamPolicy
    ? new Set(teamPolicy.refineThenSellSymbols)
    : undefined;
  const decision = decideHaulStep({
    ship,
    meta,
    sellMarket,
    waitingProducersCount: allMiners.length + allSiphoners.length,
    nonFuelCargoUnits,
    singleRunCollectedCargo,
    hasSellableCargo: Boolean(sellItem),
    lastPickupTransferred: meta.lastPickupTransferred,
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
      : ship.nav.waypointSymbol === sellMarket
      ? sellMarket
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
      let remainingCapacity = Math.max(0, ship.cargo.capacity - ship.cargo.units);
      if (remainingCapacity <= 0) return "continue";

      let transferredAny = false;

      const collectFromProducer = async (params: {
        sourceShipSymbol: string;
        sourceTaskId: number;
        sourceType: "miner" | "siphoner";
      }) => {
        const { sourceShipSymbol, sourceTaskId, sourceType } = params;

        const clearWaitingForHauler = () => {
          const sourceTask = getFleetTask(sourceTaskId);
          if (!sourceTask) return;

          if (sourceType === "miner") {
            const sourceMeta = JSON.parse(sourceTask.metadata) as MineTaskMeta;
            updateFleetTaskMetadata(sourceTask.id, {
              ...sourceMeta,
              waitingForHauler: false,
            });
            return;
          }

          const sourceMeta = JSON.parse(sourceTask.metadata) as SiphonTaskMeta;
          updateFleetTaskMetadata(sourceTask.id, {
            ...sourceMeta,
            waitingForHauler: false,
          });
        };

        const { data, error } = await client.GET("/my/ships/{shipSymbol}", {
          params: { path: { shipSymbol: sourceShipSymbol } },
        });
        if (error || !data) return;

        const sourceShip = data.data;
        if (sourceShip.nav.waypointSymbol !== meta.miningWaypoint) return;
        if (sourceShip.nav.status !== ship.nav.status) return;

        const transferableInventory = sourceShip.cargo.inventory.filter((item) => {
          if (item.units <= 0) return false;
          if (sourceType === "siphoner" && item.symbol === "FUEL") return false;
          return true;
        });
        if (transferableInventory.length === 0) {
          clearWaitingForHauler();
          return;
        }

        let remainingSourceUnits = transferableInventory.reduce(
          (sum, item) => sum + item.units,
          0
        );

        for (const transferable of transferableInventory) {
          if (remainingCapacity <= 0) break;

          const units = Math.min(transferable.units, remainingCapacity);
          if (units <= 0) continue;

          const { error: transferErr } = await client.POST(
            "/my/ships/{shipSymbol}/transfer",
            {
              params: { path: { shipSymbol: sourceShipSymbol } },
              body: {
                tradeSymbol: transferable.symbol,
                units,
                shipSymbol,
              },
            }
          );
          if (transferErr) {
            tickHaulLogger.warn(`Transfer from ${sourceType} failed`, {
              shipSymbol,
              taskType: "HAUL",
              sourceShipSymbol,
              tradeSymbol: transferable.symbol,
              units,
              message: formatApiError(transferErr),
            });
            continue;
          }

          remainingCapacity -= units;
          remainingSourceUnits -= units;
          transferredAny = true;
        }

        if (remainingSourceUnits > 0) return;

        clearWaitingForHauler();
      };

      for (const miner of allMiners) {
        if (remainingCapacity <= 0) break;
        await collectFromProducer({
          sourceShipSymbol: miner.shipSymbol,
          sourceTaskId: miner.mineTaskId,
          sourceType: "miner",
        });
      }

      for (const siphoner of allSiphoners) {
        if (remainingCapacity <= 0) break;
        await collectFromProducer({
          sourceShipSymbol: siphoner.shipSymbol,
          sourceTaskId: siphoner.siphonTaskId,
          sourceType: "siphoner",
        });
      }

      if (transferredAny && singleRunMode && !meta.singleRunCollectedCargo) {
        updateFleetTaskMetadata(task.id, {
          ...meta,
          singleRunCollectedCargo: true,
          lastPickupTransferred: true,
        });
      } else {
        // Persist whether this pass transferred any cargo so decideHaulStep
        // knows whether to proceed to sell on the next tick.
        updateFleetTaskMetadata(task.id, {
          ...meta,
          lastPickupTransferred: transferredAny,
        });
      }

      if (transferredAny) {
        updateTag("my-ships");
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
