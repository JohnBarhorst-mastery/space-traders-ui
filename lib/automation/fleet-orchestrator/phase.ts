import {
  HAULER_TRANSITION_AT,
  MATURE_PHASE_AT,
} from "@/lib/automation/fleet-config";
import { getShipRoleRow } from "@/lib/db/fleet";

import type { GamePhase, Ship } from "@/lib/automation/fleet-orchestrator/types";

export function detectPhase(
  ships: Ship[],
  automatedSymbols: Set<string>,
  commandShipSymbol: string | null
): GamePhase {
  const automatedShips = ships.filter((s) => automatedSymbols.has(s.symbol));
  if (automatedShips.length === 0) return "BOOTSTRAP";

  const dedicatedMiners = automatedShips.filter((s) => {
    if (commandShipSymbol && s.symbol === commandShipSymbol) return false;
    const row = getShipRoleRow(s.symbol);
    return row?.role === "MINER";
  }).length;

  if (dedicatedMiners < HAULER_TRANSITION_AT) return "BOOTSTRAP";
  if (automatedShips.length < MATURE_PHASE_AT) return "GROWTH";
  return "MATURE";
}
