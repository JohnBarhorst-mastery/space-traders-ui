import type { TickContext } from "@/lib/automation/types";
import { getShipRoleRow } from "@/lib/db/fleet";

import type { GamePhase, Ship } from "@/lib/automation/fleet-orchestrator/types";

export function detectPhase(
  ships: Ship[],
  automatedSymbols: Set<string>,
  commandShipSymbol: string | null,
  ctxOrThresholds: TickContext | { haulerTransitionAt: number; maturePhaseAt: number }
): GamePhase {
  const { haulerTransitionAt, maturePhaseAt } =
    "settings" in ctxOrThresholds
      ? ctxOrThresholds.settings.purchase
      : ctxOrThresholds;

  const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
  if (automatedShips.length === 0) return "BOOTSTRAP";

  const dedicatedProducers = automatedShips.filter((s) => {
    if (commandShipSymbol && s.symbol === commandShipSymbol) return false;
    const row = getShipRoleRow(s.symbol);
    return row?.role === "MINER" || row?.role === "SIPHONER";
  }).length;

  if (dedicatedProducers < haulerTransitionAt) return "BOOTSTRAP";
  if (automatedShips.length < maturePhaseAt) return "GROWTH";
  return "MATURE";
}
