import type { TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import {
  getNearestReachableFuelSource,
  getNearestShipyard,
} from "@/lib/automation/market-intelligence";
import {
  assignFleetTask,
  assignTaskToShip,
  createFleetTask,
  failFleetTask,
  getAutomatedShips,
  getFleetTask,
  getShipRoleRow,
} from "@/lib/db/fleet";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import type { RefuelTaskMeta, RepairTaskMeta } from "@/lib/automation/types";
import type { Ship } from "@/lib/automation/fleet-orchestrator/types";

const REFUEL_PRIORITY = 10;
const REPAIR_PRIORITY = 5;

const orchestratorLogger = createAutomationLogger("orchestrator");

export async function checkMaintenance(
  ctx: TickContext,
  ships: Ship[]
): Promise<void> {
  const automatedSymbols = new Set(getAutomatedShips());

  let processedShipIndex = 0;
  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;

    if (ship.nav.status === "IN_TRANSIT") continue;

    // Cooperative yield between ships that actually get maintenance checks.
    // Fuel and shipyard scans invoke market intelligence (which in turn runs
    // route planning) — small per ship but adds up across a full fleet.
    if (processedShipIndex > 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    processedShipIndex++;

    const systemWaypoints = getCachedSystemWaypoints(
      ship.nav.systemSymbol,
      ctx.resetDate
    );
    const shipX = ship.nav.route.destination.x;
    const shipY = ship.nav.route.destination.y;

    const fuelFraction =
      ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;

    if (fuelFraction < ctx.settings.maintenance.fuelLowThreshold) {
      if (!systemWaypoints) continue;

      const fuelSource = getNearestReachableFuelSource(
        ship,
        systemWaypoints,
        ctx.resetDate
      );

      const hasFuelCargo = ship.cargo.inventory.some(
        (item) => item.symbol === "FUEL" && item.units > 0
      );

      const refuelTarget =
        fuelSource?.symbol ?? (hasFuelCargo ? ship.nav.waypointSymbol : null);
      if (!refuelTarget) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (roleRow?.currentTaskId) {
        const currentTask = getFleetTask(roleRow.currentTaskId);
        if (currentTask?.type === "REFUEL") continue;
        failFleetTask(roleRow.currentTaskId);
      }

      const meta: RefuelTaskMeta = { targetWaypoint: refuelTarget };
      const task = createFleetTask({
        type: "REFUEL",
        metadata: meta,
        priority: REFUEL_PRIORITY,
      });
      assignFleetTask(task.id, ship.symbol);
      assignTaskToShip(ship.symbol, { taskId: task.id });

      orchestratorLogger.info("Maintenance assigned REFUEL task", {
        shipSymbol: ship.symbol,
        taskId: task.id,
        taskType: "REFUEL",
        fuelPercent: Math.round(fuelFraction * 100),
        targetWaypoint: refuelTarget,
      });
      continue;
    }

    const minCondition = Math.min(
      ship.frame.condition,
      ship.reactor.condition,
      ship.engine.condition
    );

    if (minCondition < ctx.settings.maintenance.conditionLowThreshold) {
      if (!systemWaypoints) continue;

      const shipyard = getNearestShipyard(systemWaypoints, shipX, shipY);
      if (!shipyard) continue;

      const roleRow = getShipRoleRow(ship.symbol);
      if (roleRow?.currentTaskId) {
        const currentTask = getFleetTask(roleRow.currentTaskId);
        if (currentTask?.type === "REPAIR") continue;
        failFleetTask(roleRow.currentTaskId);
      }

      const meta: RepairTaskMeta = { targetWaypoint: shipyard.symbol };
      const task = createFleetTask({
        type: "REPAIR",
        metadata: meta,
        priority: REPAIR_PRIORITY,
      });
      assignFleetTask(task.id, ship.symbol);
      assignTaskToShip(ship.symbol, { taskId: task.id });

      orchestratorLogger.info("Maintenance assigned REPAIR task", {
        shipSymbol: ship.symbol,
        taskId: task.id,
        taskType: "REPAIR",
        conditionPercent: Math.round(minCondition * 100),
        targetWaypoint: shipyard.symbol,
      });
    }
  }
}
