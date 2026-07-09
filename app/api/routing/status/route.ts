import { NextResponse } from "next/server";

import { getLastDriftUsageSnapshot } from "@/lib/automation/routing/diagnostics";
import { getRouteCache } from "@/lib/automation/routing/cache";
import { getSettings } from "@/lib/settings";

/**
 * Read-only status endpoint for the unified route planner.
 *
 * Serves two pieces of data used by the Settings UI's Route Planner card:
 * 1. Latest DRIFT-usage snapshot recorded by the orchestrator.
 * 2. Effective planner settings + cache stats.
 *
 * Deliberately does NOT call the SpaceTraders API — everything comes from
 * in-process state or SQLite. Safe to poll every few seconds.
 */
export async function GET() {
  try {
    const settings = getSettings();
    const cache = getRouteCache();
    const driftUsage = getLastDriftUsageSnapshot();

    return NextResponse.json({
      routing: {
        driftPenaltyMultiplier: settings.routing.driftPenaltyMultiplier,
        plausibleFuelCostMultiplier: settings.routing.plausibleFuelCostMultiplier,
      },
      driftUsage,
      cache: {
        size: cache.size(),
      },
      updatedAt: Date.now(),
    });
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 500 });
  }
}
