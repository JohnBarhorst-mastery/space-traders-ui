import "server-only";

import type { TickContext } from "@/lib/automation/types";
import { getShipRoleRow } from "@/lib/db/fleet";

import type { GamePhase, Ship } from "@/lib/automation/fleet-orchestrator/types";

/**
 * Determine the current fleet phase.
 *
 * BOOTSTRAP — fewer than `haulerTransitionAt` SHUTTLE-class traders are active.
 *             Focus: buy probes, buy shuttles, get revenue flowing.
 *
 * GROWTH    — shuttle threshold met, fleet still growing (< maturePhaseAt).
 *             Focus: buy haulers, run expansion missions.
 *
 * MATURE    — fleet at or above maturePhaseAt.
 *             Focus: maintain and expand to new systems.
 */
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

  // Count SHUTTLE-class traders (FRAME_SHUTTLE + role TRADER, excluding COMMAND).
  // This is the graduation criterion for leaving BOOTSTRAP: once we have enough
  // cheap shuttle traders generating income, the fleet is ready to buy haulers
  // and send COMMAND on expansion missions.
  const shuttleTraders = automatedShips.filter((s) => {
    if (commandShipSymbol && s.symbol === commandShipSymbol) return false;
    if (s.frame.symbol !== "FRAME_SHUTTLE") return false;
    const row = getShipRoleRow(s.symbol);
    return row?.role === "TRADER";
  }).length;

  if (shuttleTraders < haulerTransitionAt) return "BOOTSTRAP";
  if (automatedShips.length < maturePhaseAt) return "GROWTH";
  return "MATURE";
}
