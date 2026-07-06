import "server-only";

import type {
  FleetTask,
  TickContext,
  TickResult,
} from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  updateNextTickAt,
} from "@/lib/db/fleet";
import { calcNextTickAt } from "./shared/timing";
import {
  getCurrentWaypoint,
} from "./shared/waypoints";
import { tickJettison } from "./tasks/jettison";
import { tickPurchase } from "./tasks/purchase";
import { tickRepair } from "./tasks/repair";
import { tickScrap } from "./tasks/scrap";
import { tickDeliverContract } from "./tasks/deliver-contract";
import { tickRefuel } from "./tasks/refuel";
import { tickSurvey } from "./tasks/survey";
import { tickAcquirePricingData } from "./tasks/acquire-pricing-data";
import { tickSell } from "./tasks/sell";
import { tickSiphon } from "./tasks/siphon";
import { tickHaul } from "./tasks/haul";
import { tickMine } from "./tasks/mine";
import { tickTrade } from "./tasks/trade";
import { tickEstablishSystem } from "./tasks/establish-system";
import type { Ship } from "./types";

const tickShipLogger = createAutomationLogger("tickShip");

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
        return await tickMine({ ship, task, ctx, getCurrentWaypoint });
      case "HAUL":
        return await tickHaul({ ship, task, ctx });
      case "SIPHON":
        return await tickSiphon({ ship, task, ctx, getCurrentWaypoint });
      case "SURVEY":
        return await tickSurvey({ ship, task, ctx, getCurrentWaypoint });
      case "SELL":
        return await tickSell({ ship, task, ctx });
      case "JETTISON":
        return await tickJettison(ship, task, ctx);
      case "DELIVER_CONTRACT":
        return await tickDeliverContract({ ship, task, ctx });
      case "REFUEL":
        return await tickRefuel({ ship, task, ctx });
      case "REPAIR":
        return await tickRepair({ ship, task, ctx });
      case "SCRAP":
        return await tickScrap({ ship, task, ctx });
      case "ACQUIRE_PRICING_DATA":
      case "SCAN_MARKET":
        return await tickAcquirePricingData({ ship, task, ctx });
      case "PURCHASE":
        return await tickPurchase({ ship, task, ctx });
      case "TRADE":
        return await tickTrade({ ship, task, ctx });
      case "ESTABLISH_SYSTEM":
        return await tickEstablishSystem({ ship, task, ctx });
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
