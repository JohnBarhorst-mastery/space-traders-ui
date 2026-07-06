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

// Roles that can be repurposed as scouts when no primary work is available.
// COMMAND ships can do a single-pass pricing circuit between purchases.
const ASSIGNABLE_SCOUT_ROLES: ShipRole[] = ["SCOUT", "COMMAND"];

interface AssignScoutFallbackTaskParams {
  ctx: TickContext;
  ship: Ship;
  roleHint?: string;
}

/**
 * Assign an ACQUIRE_PRICING_DATA task covering the full system route to a
 * single non-probe ship that is idle and has no better work to do.
 *
 * This is a last-resort fallback for non-probe ships (e.g. a TRADER with no
 * current assignment, or a stranded hauler that needs repositioning via the
 * pricing-data circuit). SHIP_PROBE ships are handled exclusively by
 * deployProbesWithWaypoints — they are permanently stationed one-per-waypoint
 * and should never enter this path.
 *
 * Returns true if a task was assigned, false if the route was empty.
 */
export async function assignScoutFallbackTask({
  ctx,
  ship,
  roleHint,
}: AssignScoutFallbackTaskParams): Promise<boolean> {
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
