import "server-only";

import { db } from "./client";
import {
  waypoints,
  systems,
  jumpGates,
  marketSnapshots,
  shipyardSnapshots,
  appMeta,
  fleetTeams,
  fleetTeamMembers,
  shipRoles,
  fleetTasks,
  miningJobs,
  surveys,
  probeAssignments,
} from "./schema";

/**
 * Purge all server-reset-sensitive data from SQLite.
 *
 * Called by getServerResetDate() when a new reset is detected. SpaceTraders
 * reuses waypoint/system symbols across resets so stale rows would silently
 * corrupt routing and market data in the new universe.
 *
 * Geographic/market cache tables:
 *   - waypoints          — static per reset; symbols may map to different types
 *   - systems            — galactic coords may shift
 *   - jump_gates         — connection graph changes
 *   - market_snapshots   — pre-reset trade goods used for fuel-source detection
 *   - shipyard_snapshots — pre-reset shipyard inventory/fees
 *   - app_meta           — clears waypoints_complete:* markers and old reset dates
 *                          (getServerResetDate writes fresh reset dates right after)
 *
 * Fleet/automation tables (all ship symbols and waypoint refs are universe-specific):
 *   - fleet_teams        — stale team rows cause buildNextMinerTeamName() to skip
 *                          MINER_TEAM_1 and assign new ships to MINER_TEAM_2+
 *   - fleet_team_members — old ship symbols don't exist in the new universe
 *   - ship_roles         — per-ship automation state is universe-scoped
 *   - fleet_tasks        — task queue references old ship/waypoint symbols
 *   - mining_jobs        — extraction jobs reference old ship + waypoint symbols
 *   - surveys            — survey results are tied to specific waypoint symbols
 *   - probe_assignments  — probe ship symbols and waypoint symbols change each reset
 *
 * Note: credit_events is intentionally NOT purged — it is logically partitioned
 * by its reset_date column so historical data is retained across resets.
 */
export function purgeStaleCache(): void {
  // Fleet/automation state — must be cleared before geographic cache so any
  // FK-adjacent logic that runs after purge starts from a clean slate.
  db.delete(fleetTeamMembers).run();
  db.delete(fleetTeams).run();
  db.delete(shipRoles).run();
  db.delete(fleetTasks).run();
  db.delete(miningJobs).run();
  db.delete(surveys).run();
  db.delete(probeAssignments).run();

  // Geographic / market cache
  db.delete(waypoints).run();
  db.delete(systems).run();
  db.delete(jumpGates).run();
  db.delete(marketSnapshots).run();
  db.delete(shipyardSnapshots).run();
  db.delete(appMeta).run();
}
