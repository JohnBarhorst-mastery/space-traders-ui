import type { TickContext, ShipRole } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  assignFleetTask,
  createFleetTask,
  getShipRoleRow,
  upsertShipRole,
} from "@/lib/db/fleet";

import { buildPricingDataTargets, partitionPricingRoute } from "@/lib/automation/fleet-orchestrator/pricing-route";
import type { Ship } from "@/lib/automation/fleet-orchestrator/types";
import type { AcquirePricingDataTaskMeta } from "@/lib/automation/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

// Only non-producer roles can be repurposed as scouts. MINER and SIPHONER ships
// must never be assigned ACQUIRE_PRICING_DATA — they have dedicated mining tasks
// and falling back to scout work indicates a misconfiguration, not a normal idle.
const ASSIGNABLE_SCOUT_ROLES: ShipRole[] = [
  "SURVEYOR",
  "SCOUT",
  "COMMAND",
];

interface AssignPricingDataToScoutsParams {
  ctx: TickContext;
  ships: Ship[];
  automatedSymbols: Set<string>;
}

export async function assignPricingDataToScouts({
  ctx,
  ships,
  automatedSymbols,
}: AssignPricingDataToScoutsParams): Promise<void> {
  const eligibleBySystem = new Map<string, Ship[]>();

  for (const ship of ships) {
    if (!automatedSymbols.has(ship.symbol)) continue;

    const roleRow = getShipRoleRow(ship.symbol);
    const isProbeFrame = ship.frame.symbol.includes("PROBE");
    const isScout = roleRow?.role === "SCOUT" || isProbeFrame;
    if (!isScout) continue;
    if (roleRow?.currentTaskId != null) continue;

    const list = eligibleBySystem.get(ship.nav.systemSymbol) ?? [];
    list.push(ship);
    eligibleBySystem.set(ship.nav.systemSymbol, list);
  }

  for (const [systemSymbol, scouts] of eligibleBySystem.entries()) {
    const waypoints = getCachedSystemWaypoints(systemSymbol, ctx.resetDate) ?? [];
    const fullRoute = buildPricingDataTargets(waypoints);
    if (fullRoute.length === 0) continue;

    const sortedScouts = [...scouts].sort((a, b) => a.symbol.localeCompare(b.symbol));
    const partitions = partitionPricingRoute(fullRoute, sortedScouts.length);

    for (let i = 0; i < partitions.length; i++) {
      const scout = sortedScouts[i];
      const route = partitions[i];
      if (!scout || route.length === 0) continue;

      const meta: AcquirePricingDataTaskMeta = {
        route,
        routeIndex: 0,
      };
      const task = createFleetTask({
        type: "ACQUIRE_PRICING_DATA",
        metadata: meta,
      });
      assignFleetTask(task.id, scout.symbol);
      upsertShipRole(scout.symbol, { role: "SCOUT", currentTaskId: task.id });

      orchestratorLogger.info("Assigned ACQUIRE_PRICING_DATA task", {
        shipSymbol: scout.symbol,
        taskId: task.id,
        taskType: "ACQUIRE_PRICING_DATA",
        routeWaypoints: route.length,
      });
    }
  }
}

interface AssignScoutFallbackTaskParams {
  ctx: TickContext;
  ship: Ship;
  roleHint?: string;
}

export async function assignScoutFallbackTask({
  ctx,
  ship,
  roleHint,
}: AssignScoutFallbackTaskParams): Promise<boolean> {
  // Producers must never fall back to scout work. If a MINER or SIPHONER is
  // idle it means createAndAssignMineTask / createAndAssignSiphonTask failed —
  // that should be investigated, not papered over with pricing-data runs.
  if (
    roleHint === "HAULER" ||
    roleHint === "MINER" ||
    roleHint === "SIPHONER"
  ) {
    return false;
  }

  const waypoints = getCachedSystemWaypoints(ship.nav.systemSymbol, ctx.resetDate) ?? [];
  const route = buildPricingDataTargets(waypoints);

  if (route.length === 0) return false;

  const meta: AcquirePricingDataTaskMeta = {
    route,
    routeIndex: 0,
  };
  const task = createFleetTask({
    type: "ACQUIRE_PRICING_DATA",
    metadata: meta,
  });
  assignFleetTask(task.id, ship.symbol);

  const role = ASSIGNABLE_SCOUT_ROLES.includes(roleHint as ShipRole)
    ? (roleHint as ShipRole)
    : "IDLE";

  upsertShipRole(ship.symbol, {
    role,
    currentTaskId: task.id,
  });

  orchestratorLogger.info("Assigned ACQUIRE_PRICING_DATA fallback task", {
    shipSymbol: ship.symbol,
    taskId: task.id,
    taskType: "ACQUIRE_PRICING_DATA",
    routeWaypoints: route.length,
  });
  return true;
}
