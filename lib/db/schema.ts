import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Cached waypoint data from the SpaceTraders API.
 *
 * Waypoints are static within a server reset cycle (~weekly).
 * The full API response is stored as a JSON blob in `data` so we never
 * lose fidelity if the schema adds fields. Queryable scalars (system_symbol,
 * type) are stored as proper columns for indexing.
 */
export const waypoints = sqliteTable("waypoints", {
  /** e.g. "X1-ABCD-1234" */
  symbol: text("symbol").primaryKey(),
  /** e.g. "X1-ABCD" — indexed for system-level lookups */
  systemSymbol: text("system_symbol").notNull(),
  /** WaypointType enum value */
  type: text("type").notNull(),
  x: integer("x").notNull(),
  y: integer("y").notNull(),
  /** Full serialized Waypoint JSON */
  data: text("data").notNull(),
  /** Unix timestamp (ms) when this row was written — used for TTL checks */
  cachedAt: integer("cached_at").notNull(),
});

/**
 * Market price snapshots. Populated in P2 (market view).
 * Schema defined here so the table is created alongside waypoints
 * from the first drizzle-kit push.
 */
export const marketSnapshots = sqliteTable("market_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Waypoint symbol for the market — indexed */
  waypointSymbol: text("waypoint_symbol").notNull(),
  /** Unix timestamp (ms) of the snapshot */
  snapshotAt: integer("snapshot_at").notNull(),
  /** Full serialized Market JSON */
  data: text("data").notNull(),
});

/**
 * Arbitrary key-value metadata (e.g. last known server reset timestamp).
 */
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
