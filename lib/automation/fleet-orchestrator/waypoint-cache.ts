import type { TickContext } from "@/lib/automation/types";
import { createAutomationLogger } from "@/lib/automation/logger";
import { getSystemWaypoints } from "@/lib/api/queries/systems";
import { getCachedSystemWaypoints } from "@/lib/db/waypoints";

import type { Ship } from "@/lib/automation/fleet-orchestrator/types";

const orchestratorLogger = createAutomationLogger("orchestrator");

export async function prewarmWaypointCaches(
  ctx: TickContext,
  ships: Ship[],
  automatedSymbols: Set<string>
): Promise<void> {
  const systemSymbols = new Set(
    ships
      .filter((ship) => automatedSymbols.has(ship.symbol))
      .map((ship) => ship.nav.systemSymbol)
  );

  for (const systemSymbol of systemSymbols) {
    const cached = getCachedSystemWaypoints(systemSymbol, ctx.resetDate);
    if (cached) continue;

    try {
      await getSystemWaypoints(ctx.token, systemSymbol);
      orchestratorLogger.info("Prewarmed waypoints", { systemSymbol });
    } catch (err) {
      orchestratorLogger.warn(
        "Failed to prewarm waypoints",
        { systemSymbol },
        err
      );
    }
  }
}
