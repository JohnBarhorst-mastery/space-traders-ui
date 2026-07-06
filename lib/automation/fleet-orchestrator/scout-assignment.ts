import type { TickContext, ShipRole } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";
import {
  assignFleetTask,
  createFleetTask,
  getShipRoleRow,
  upsertShipRole,
} from "@/lib/db/fleet";

import { buildPricingDataTargets } from "@/lib/automation/fleet-orchestrator/pricing-route";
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

interface AssignScoutFallbackTaskParams {
  ctx: TickContext;
  ship: Ship;
  roleHint?: string;
}

/**
 * Assign an ACQUIRE_PRICING_DATA task covering the full system route to a
 * single non-producer ship that is idle and has no better work to do.
 *
 * This is a last-resort fallback for non-probe ships (e.g. a SURVEYOR with
 * no current assignment). SHIP_PROBE ships are handled exclusively by
 * deployProbesWithWaypoints — they are permanently stationed one-per-waypoint
 * and should never enter this path.
 *
 * Returns true if a task was assigned, false if the route was empty or the
 * ship is a producer role that must not scout.
 */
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
