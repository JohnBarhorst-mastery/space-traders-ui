import { jettisonCargo } from "@/lib/actions/ships";
import { createAutomationLogger } from "@/lib/automation/logger";
import type {
  FleetTask,
  JettisonTaskMeta,
  TickResult,
} from "@/lib/automation/types";
import type { ExecuteContext } from "@/lib/automation/tick-context";

import type { Ship } from "../types";

const tickJettisonLogger = createAutomationLogger("tickJettison");

export async function tickJettison(
  ship: Ship,
  task: FleetTask,
  _ctx: ExecuteContext
): Promise<TickResult> {
  void _ctx;
  const meta = JSON.parse(task.metadata) as JettisonTaskMeta;
  const targetSet =
    meta.tradeSymbols && meta.tradeSymbols.length > 0
      ? new Set(meta.tradeSymbols)
      : null;
  const keepSet = new Set(meta.keepSymbols ?? []);

  const nextItem = ship.cargo.inventory.find((item) => {
    if (item.symbol === "FUEL") return false;
    if (keepSet.has(item.symbol)) return false;
    if (targetSet && !targetSet.has(item.symbol)) return false;
    return item.units > 0;
  });

  if (!nextItem) return "complete";

  const result = await jettisonCargo(ship.symbol, nextItem.symbol, nextItem.units);
  if (result.error) {
    tickJettisonLogger.error("Jettison error", {
      shipSymbol: ship.symbol,
      taskType: "JETTISON",
      tradeSymbol: nextItem.symbol,
      units: nextItem.units,
      message: result.error,
    });
    return "failed";
  }

  tickJettisonLogger.info("Jettisoned cargo", {
    shipSymbol: ship.symbol,
    taskType: "JETTISON",
    tradeSymbol: nextItem.symbol,
    units: nextItem.units,
  });
  return "continue";
}
