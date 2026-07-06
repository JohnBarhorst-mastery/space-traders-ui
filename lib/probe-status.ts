import "server-only";

import { getAllMyShips } from "@/lib/dal";
import { getProbeAssignmentsForWaypoints } from "@/lib/db/probe-assignments";
import { isProbe } from "@/lib/ship-capabilities";

// ─── Types ────────────────────────────────────────────────────────────────────

/**
 * The current operational status of a probe assigned to a waypoint.
 *
 * - DOCKED / IN_ORBIT → probe is physically at the waypoint ("on station")
 * - IN_TRANSIT        → probe is en route to the waypoint
 */
export type ProbeStatus = {
  probeSymbol: string;
  navStatus: "DOCKED" | "IN_ORBIT" | "IN_TRANSIT";
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build a Map<waypointSymbol, ProbeStatus> for a batch of waypoints.
 *
 * Combines two data sources:
 *   1. probe_assignments DB table — which probe is assigned to each waypoint
 *   2. live fleet cache          — that probe's current nav status
 *
 * Waypoints with no assignment are omitted from the returned map. Callers
 * should treat a missing key as "no probe assigned".
 *
 * Note: this calls getAllMyShips() which is a React.cache-wrapped, Next.js
 * "use cache" query. Within a single render pass concurrent callers will
 * share the result with no extra API hits.
 */
export async function getProbeStatusesForWaypoints(
  waypointSymbols: string[]
): Promise<Map<string, ProbeStatus>> {
  if (waypointSymbols.length === 0) return new Map();

  // Step 1: look up probe assignments for these waypoints
  const assignmentsByWaypoint = getProbeAssignmentsForWaypoints(waypointSymbols);
  if (assignmentsByWaypoint.size === 0) return new Map();

  // Step 2: fetch fleet (cached; shared with any concurrent callers)
  const ships = await getAllMyShips();

  // Build a probe-symbol → ship lookup from the fleet
  const probesBySymbol = new Map(
    ships.filter(isProbe).map((s) => [s.symbol, s])
  );

  // Step 3: build result map
  const result = new Map<string, ProbeStatus>();

  for (const [waypointSymbol, assignment] of assignmentsByWaypoint) {
    const probe = probesBySymbol.get(assignment.probeSymbol);
    if (!probe) continue; // probe was scrapped or not in this fleet page

    result.set(waypointSymbol, {
      probeSymbol: assignment.probeSymbol,
      navStatus: probe.nav.status,
    });
  }

  return result;
}

/**
 * Get the probe status for a single waypoint.
 *
 * Convenience wrapper around getProbeStatusesForWaypoints for detail pages
 * that already have the assigned probe symbol and fleet available locally.
 */
export function deriveProbeStatus(
  probeSymbol: string,
  ships: Array<{ symbol: string; nav: { status: "DOCKED" | "IN_ORBIT" | "IN_TRANSIT" } }>
): ProbeStatus | null {
  const probe = ships.find((s) => s.symbol === probeSymbol);
  if (!probe) return null;
  return { probeSymbol, navStatus: probe.nav.status };
}
