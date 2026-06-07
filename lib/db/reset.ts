import "server-only";

import { db } from "./client";
import {
  waypoints,
  systems,
  jumpGates,
  marketSnapshots,
  shipyardSnapshots,
  appMeta,
} from "./schema";

/**
 * Purge all server-reset-sensitive data from SQLite.
 *
 * Called by getServerResetDate() when a new reset is detected. SpaceTraders
 * reuses waypoint/system symbols across resets so stale rows would silently
 * corrupt routing and market data in the new universe.
 *
 * Tables purged:
 *   - waypoints         — static per reset; symbols may map to different types
 *   - systems           — galactic coords may shift
 *   - jump_gates        — connection graph changes
 *   - market_snapshots  — pre-reset trade goods used for fuel-source detection
 *   - shipyard_snapshots — pre-reset shipyard inventory/fees
 *   - app_meta          — clears waypoints_complete:* markers and old reset dates
 *                         (getServerResetDate writes fresh reset dates right after)
 */
export function purgeStaleCache(): void {
  db.delete(waypoints).run();
  db.delete(systems).run();
  db.delete(jumpGates).run();
  db.delete(marketSnapshots).run();
  db.delete(shipyardSnapshots).run();
  db.delete(appMeta).run();
}
