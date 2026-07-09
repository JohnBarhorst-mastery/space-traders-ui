import { createApiClient } from "@/lib/api/client";
import { formatApiError } from "@/lib/api/error";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  recordDelivery as recordDeliveryState,
  recordFulfill as recordFulfillState,
} from "@/lib/automation/contract-state";
import { decideDeliverContractStep } from "@/lib/automation/tasks/deliver-contract-policy";
import type {
  DeliverContractMeta,
  FleetTask,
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
import { updateTag } from "../shared/update-tag";
import type { Ship } from "../types";

const tickShipLogger = createAutomationLogger("tickShip");

export async function tickDeliverContract(params: {
  ship: Ship;
  task: FleetTask;
  ctx: ExecuteContext;
}): Promise<TickResult> {
  const { ship, task, ctx } = params;
  const meta = JSON.parse(task.metadata) as DeliverContractMeta;
  const client = getMutatingApiClient(ctx);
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
      // Persist per-term unitsFulfilled from the server response.
      try {
        recordDeliveryState(contract);
      } catch (err) {
        tickShipLogger.warn("Failed to persist local delivery state", {
          shipSymbol,
          taskType: "DELIVER_CONTRACT",
          contractId: meta.contractId,
          message: err instanceof Error ? err.message : String(err),
        });
      }

      const isFulfilled =
        contract.terms.deliver?.every((d) => d.unitsFulfilled >= d.unitsRequired) ??
        false;

      if (isFulfilled) {
        const { data: fulfillData, error: fulfillError } = await client.POST(
          "/my/contracts/{contractId}/fulfill",
          { params: { path: { contractId: meta.contractId } } }
        );
        if (fulfillError) {
          tickShipLogger.warn(
            "Delivered final units but fulfill call failed; sweep will retry",
            {
              shipSymbol,
              taskType: "DELIVER_CONTRACT",
              contractId: meta.contractId,
              tradeSymbol: meta.tradeSymbol,
              message: formatApiError(fulfillError),
            }
          );
        } else {
          const onFulfilledCredits =
            fulfillData?.data.contract.terms.payment.onFulfilled ?? 0;
          tickShipLogger.info("Fulfilled contract", {
            shipSymbol,
            taskType: "DELIVER_CONTRACT",
            contractId: meta.contractId,
            tradeSymbol: meta.tradeSymbol,
            onFulfilledCredits,
          });
          if (fulfillData?.data.contract) {
            try {
              recordFulfillState(fulfillData.data.contract);
            } catch (err) {
              tickShipLogger.warn("Failed to persist local fulfill state", {
                shipSymbol,
                taskType: "DELIVER_CONTRACT",
                contractId: meta.contractId,
                message: err instanceof Error ? err.message : String(err),
              });
            }
          }
          ctx.onContractStateChanged?.();
          updateTag("my-contracts");
          updateTag("my-agent");
        }
      }

      return isFulfilled ? "complete" : "continue";
    }

    default:
      return "continue";
  }
}
