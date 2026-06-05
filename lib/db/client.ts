import "server-only";

import Database from "better-sqlite3";
import { drizzle, BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { mkdirSync } from "fs";
import { dirname, resolve } from "path";
import * as schema from "./schema";

/**
 * Resolve the SQLite file path.
 * - In production / Docker: set SQLITE_DB_PATH to the mounted volume path
 *   (e.g. /data/cache.db)
 * - In local dev: defaults to <project root>/data/cache.db
 */
function getDbPath(): string {
  return process.env.SQLITE_DB_PATH ?? resolve(process.cwd(), "data", "cache.db");
}

/**
 * Create (or open) the SQLite database, ensuring the parent directory exists.
 * Runs synchronously — safe to call at module evaluation time on the server.
 */
function createDb(): BetterSQLite3Database<typeof schema> {
  const dbPath = getDbPath();
  mkdirSync(dirname(dbPath), { recursive: true });

  const sqlite = new Database(dbPath);

  // Enable WAL mode for better read/write concurrency.
  sqlite.pragma("journal_mode = WAL");

  const db = drizzle(sqlite, { schema });

  // Create tables if they don't exist yet.
  // Using raw SQL here keeps startup fast without requiring drizzle-kit to run
  // inside the container — tables are always present after the first request.
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS waypoints (
      symbol       TEXT    PRIMARY KEY,
      system_symbol TEXT   NOT NULL,
      type          TEXT   NOT NULL,
      x             INTEGER NOT NULL,
      y             INTEGER NOT NULL,
      data          TEXT   NOT NULL,
      cached_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_waypoints_system
      ON waypoints (system_symbol);
    CREATE INDEX IF NOT EXISTS idx_waypoints_type
      ON waypoints (type);

    CREATE TABLE IF NOT EXISTS market_snapshots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      waypoint_symbol TEXT    NOT NULL,
      snapshot_at     INTEGER NOT NULL,
      data            TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_market_snapshots_waypoint
      ON market_snapshots (waypoint_symbol);

    CREATE TABLE IF NOT EXISTS app_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  return db;
}

/**
 * Singleton DB instance.
 *
 * In Next.js dev mode, hot-reloads re-execute module code but the Node.js
 * process persists, so we stash the instance on `globalThis` to avoid opening
 * a second connection on every HMR cycle.
 */
const globalForDb = globalThis as unknown as {
  _spaceTradersDb?: BetterSQLite3Database<typeof schema>;
};

export const db: BetterSQLite3Database<typeof schema> =
  globalForDb._spaceTradersDb ?? (globalForDb._spaceTradersDb = createDb());
