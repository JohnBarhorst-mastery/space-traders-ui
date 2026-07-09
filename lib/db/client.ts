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

  // Wait up to 5 s when the database is busy (e.g. during Next.js builds
  // where multiple worker processes open the same file simultaneously).
  sqlite.pragma("busy_timeout = 5000");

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

    CREATE TABLE IF NOT EXISTS shipyard_snapshots (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      waypoint_symbol TEXT    NOT NULL,
      snapshot_at     INTEGER NOT NULL,
      data            TEXT    NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shipyard_snapshots_waypoint
      ON shipyard_snapshots (waypoint_symbol);

    CREATE TABLE IF NOT EXISTS app_meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mining_jobs (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      ship_symbol    TEXT    NOT NULL,
      contract_id    TEXT,
      deliver_symbol TEXT,
      target_waypoint TEXT,
      status         TEXT    NOT NULL DEFAULT 'running',
      extractions    INTEGER NOT NULL DEFAULT 0,
      created_at     INTEGER NOT NULL,
      updated_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_mining_jobs_ship
      ON mining_jobs (ship_symbol, status);

    CREATE TABLE IF NOT EXISTS surveys (
      signature        TEXT    PRIMARY KEY,
      waypoint_symbol  TEXT    NOT NULL,
      deposits         TEXT    NOT NULL,
      expiration       INTEGER NOT NULL,
      size             TEXT    NOT NULL,
      created_at       INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_surveys_waypoint
      ON surveys (waypoint_symbol);
    CREATE INDEX IF NOT EXISTS idx_surveys_expiration
      ON surveys (expiration);

    CREATE TABLE IF NOT EXISTS systems (
      symbol        TEXT    PRIMARY KEY,
      sector_symbol TEXT    NOT NULL,
      type          TEXT    NOT NULL,
      x             INTEGER NOT NULL,
      y             INTEGER NOT NULL,
      data          TEXT    NOT NULL,
      cached_at     INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS jump_gates (
      symbol      TEXT    PRIMARY KEY,
      connections TEXT    NOT NULL,
      cached_at   INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS fleet_tasks (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      type        TEXT    NOT NULL,
      status      TEXT    NOT NULL DEFAULT 'PENDING',
      ship_symbol TEXT,
      priority    INTEGER NOT NULL DEFAULT 0,
      metadata    TEXT    NOT NULL DEFAULT '{}',
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_fleet_tasks_ship
      ON fleet_tasks (ship_symbol, status);
    CREATE INDEX IF NOT EXISTS idx_fleet_tasks_status
      ON fleet_tasks (status);

    CREATE TABLE IF NOT EXISTS ship_roles (
      ship_symbol        TEXT    PRIMARY KEY,
      role               TEXT    NOT NULL DEFAULT 'IDLE',
      current_task_id    INTEGER,
      automation_enabled INTEGER NOT NULL DEFAULT 0,
      updated_at         INTEGER NOT NULL,
      next_tick_at       INTEGER NOT NULL DEFAULT 0,
      idle_ticks         INTEGER NOT NULL DEFAULT 0,
      idle_reason        TEXT,
      idle_since         INTEGER,
      last_failure_key   TEXT,
      last_failure_message TEXT,
      failure_count      INTEGER NOT NULL DEFAULT 0,
      last_failure_at    INTEGER,
      failure_backoff_until INTEGER
    );

    CREATE TABLE IF NOT EXISTS credit_events (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      reset_date      TEXT    NOT NULL,
      ship_symbol     TEXT    NOT NULL,
      event_type      TEXT    NOT NULL,
      trade_symbol    TEXT,
      units           INTEGER,
      credit_delta    INTEGER NOT NULL,
      credits_after   INTEGER NOT NULL,
      waypoint_symbol TEXT,
      recorded_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_credit_events_reset_date
      ON credit_events (reset_date, recorded_at);

    CREATE TABLE IF NOT EXISTS probe_assignments (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      probe_symbol    TEXT    NOT NULL UNIQUE,
      waypoint_symbol TEXT    NOT NULL,
      system_symbol   TEXT    NOT NULL,
      assigned_at     INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_probe_assignments_system
      ON probe_assignments (system_symbol);

    CREATE TABLE IF NOT EXISTS established_systems (
      system_symbol     TEXT    PRIMARY KEY,
      status            TEXT    NOT NULL DEFAULT 'ESTABLISHING',
      probe_count       INTEGER NOT NULL DEFAULT 0,
      trader_count      INTEGER NOT NULL DEFAULT 0,
      shipyard_waypoint TEXT,
      established_at    INTEGER,
      last_seen_at      INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contract_state (
      contract_id             TEXT    PRIMARY KEY,
      faction_symbol          TEXT    NOT NULL,
      type                    TEXT    NOT NULL,
      status                  TEXT    NOT NULL,
      accepted_at             INTEGER,
      fulfilled_at            INTEGER,
      expires_at              INTEGER NOT NULL,
      deadline_to_accept_at   INTEGER,
      on_accepted_credits     INTEGER NOT NULL,
      on_fulfilled_credits    INTEGER NOT NULL,
      strategy                TEXT,
      projected_net_profit    INTEGER,
      projected_cost          INTEGER,
      notes                   TEXT,
      created_at              INTEGER NOT NULL,
      updated_at              INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_contract_state_status
      ON contract_state (status);

    CREATE TABLE IF NOT EXISTS contract_term_state (
      contract_id         TEXT    NOT NULL,
      trade_symbol        TEXT    NOT NULL,
      destination_symbol  TEXT    NOT NULL,
      units_required      INTEGER NOT NULL,
      units_fulfilled     INTEGER NOT NULL DEFAULT 0,
      last_synced_at      INTEGER NOT NULL,
      PRIMARY KEY (contract_id, trade_symbol, destination_symbol)
    );
    CREATE INDEX IF NOT EXISTS idx_contract_term_state_contract
      ON contract_term_state (contract_id);
    CREATE INDEX IF NOT EXISTS idx_contract_term_state_trade_symbol
      ON contract_term_state (trade_symbol);

    CREATE TABLE IF NOT EXISTS contract_intents (
      contract_id           TEXT    PRIMARY KEY,
      action                TEXT    NOT NULL,
      strategy              TEXT,
      projected_net_profit  INTEGER,
      projected_cost        INTEGER,
      on_accepted_credits   INTEGER,
      expires_at            INTEGER,
      created_at            INTEGER NOT NULL
    );

    DROP TABLE IF EXISTS fleet_teams;
    DROP TABLE IF EXISTS fleet_team_members;
  `);

  // Idempotent column migration: add target_waypoint to mining_jobs if absent.
  // SQLite does not support IF NOT EXISTS on ALTER TABLE; use try/catch instead.
  try {
    sqlite.exec(`ALTER TABLE mining_jobs ADD COLUMN target_waypoint TEXT`);
  } catch {
    // Column already exists — safe to ignore.
  }

  // Idempotent column migration: add phase to mining_jobs if absent.
  try {
    sqlite.exec(`ALTER TABLE mining_jobs ADD COLUMN phase TEXT NOT NULL DEFAULT 'mining'`);
  } catch {
    // Column already exists — safe to ignore.
  }

  // Idempotent column migration: add next_tick_at to ship_roles if absent.
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN next_tick_at INTEGER NOT NULL DEFAULT 0`);
  } catch {
    // Column already exists — safe to ignore.
  }

  // Idempotent column migration: add idle tracking fields to ship_roles if absent.
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN idle_ticks INTEGER NOT NULL DEFAULT 0`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN idle_reason TEXT`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN idle_since INTEGER`);
  } catch {
    // Column already exists — safe to ignore.
  }

  // Idempotent column migration: add task-failure tracking fields to ship_roles.
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN last_failure_key TEXT`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN last_failure_message TEXT`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN last_failure_at INTEGER`);
  } catch {
    // Column already exists — safe to ignore.
  }
  try {
    sqlite.exec(`ALTER TABLE ship_roles ADD COLUMN failure_backoff_until INTEGER`);
  } catch {
    // Column already exists — safe to ignore.
  }

  // Idempotent index migration: add unique constraint on (waypoint_symbol,
  // system_symbol) in probe_assignments. Prevents two probes from silently
  // being assigned to the same waypoint.
  //
  // Must deduplicate existing rows first — CREATE UNIQUE INDEX fails if the
  // table already has duplicate (waypoint_symbol, system_symbol) pairs. We
  // keep the most recently assigned probe for each waypoint and delete extras.
  try {
    sqlite.exec(`
      DELETE FROM probe_assignments
      WHERE id NOT IN (
        SELECT MAX(id)
        FROM probe_assignments
        GROUP BY waypoint_symbol, system_symbol
      )
    `);
    sqlite.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_probe_assignments_waypoint
       ON probe_assignments (waypoint_symbol, system_symbol)`
    );
  } catch {
    // Table may not exist yet on a fresh DB — safe to ignore.
  }

  // Idempotent data migration: rename the SCOUT role to BEACON.
  // BEACON better reflects the behavior: probes are permanently stationed at
  // their assigned waypoint rather than patrolling. Safe to run on every startup.
  sqlite.exec(`UPDATE ship_roles SET role = 'BEACON' WHERE role = 'SCOUT'`);

  // Idempotent data migration: fail any multi-waypoint ACQUIRE_PRICING_DATA tasks
  // (ASSIGNED or IN_PROGRESS) that belong to probe-assigned ships. These are
  // "touring" tasks that should have been 1-waypoint sentinel tasks; the BEACON
  // branch in assignIdleShips will replace them with proper sentinels on the next
  // tick. Covers both the original SCOUT-era tasks and any that were re-created
  // before the sentinel fix deployed.
  sqlite.exec(`
    UPDATE fleet_tasks
    SET status = 'FAILED', updated_at = CAST(strftime('%s', 'now') * 1000 AS INTEGER)
    WHERE type = 'ACQUIRE_PRICING_DATA'
      AND status IN ('IN_PROGRESS', 'ASSIGNED')
      AND json_array_length(json_extract(metadata, '$.route')) > 1
      AND ship_symbol IN (SELECT probe_symbol FROM probe_assignments)
  `);
  sqlite.exec(`
    UPDATE ship_roles
    SET current_task_id = NULL
    WHERE current_task_id IN (
      SELECT id FROM fleet_tasks
      WHERE type = 'ACQUIRE_PRICING_DATA'
        AND status = 'FAILED'
        AND json_array_length(json_extract(metadata, '$.route')) > 1
        AND ship_symbol IN (SELECT probe_symbol FROM probe_assignments)
    )
  `);
  // Restore the BEACON role for any probe-assigned ship that lost it (e.g. a ship
  // that cycled through IDLE during the buggy window before this fix).
  sqlite.exec(`
    UPDATE ship_roles
    SET role = 'BEACON'
    WHERE ship_symbol IN (SELECT probe_symbol FROM probe_assignments)
      AND role = 'IDLE'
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
