/**
 * Shared type contracts for the fleet automation layer.
 *
 * All automation modules (state machine, orchestrator, daemon, UI) import from
 * here. This file has no runtime dependencies — pure TypeScript interfaces and
 * union types only. It is safe to import in both server and client contexts.
 */

// ─── Ship roles ───────────────────────────────────────────────────────────────

/** The high-level role a ship is playing in the fleet at any given time. */
export type ShipRole = "MINER" | "HAULER" | "SURVEYOR" | "IDLE";

// ─── Fleet task system ────────────────────────────────────────────────────────

/**
 * The kind of work a fleet task represents.
 *
 * MINE             — extract resources at a target asteroid
 * SELL             — travel to a market and sell cargo
 * DELIVER_CONTRACT — deliver specific goods to a contract destination
 * REFUEL           — navigate to nearest fuel source and top up
 * REPAIR           — navigate to nearest shipyard and repair components
 */
export type FleetTaskType =
  | "MINE"
  | "SELL"
  | "DELIVER_CONTRACT"
  | "REFUEL"
  | "REPAIR";

/**
 * Lifecycle of a fleet task row.
 *
 * PENDING     — created by orchestrator, not yet assigned to a ship
 * ASSIGNED    — ship has been assigned, waiting for next tick to begin
 * IN_PROGRESS — ship is actively working this task
 * COMPLETE    — task finished successfully
 * FAILED      — unrecoverable error; orchestrator will create a replacement
 */
export type FleetTaskStatus =
  | "PENDING"
  | "ASSIGNED"
  | "IN_PROGRESS"
  | "COMPLETE"
  | "FAILED";

// ─── Task metadata shapes ─────────────────────────────────────────────────────
// Each task type carries a structured payload stored as JSON in SQLite.
// The state machine parses task.metadata and casts to the appropriate shape.

export interface MineTaskMeta {
  /** Waypoint symbol where extraction will take place. Same system only. */
  targetWaypoint: string;
  /**
   * Specific trade symbol to accumulate (e.g. "IRON_ORE").
   * Undefined → extract whatever comes out (highest-value strategy).
   */
  depositSymbol?: string;
  /** When set, stop mining once the contract delivery term is satisfied. */
  contractId?: string;
  /**
   * When set (alongside contractId), navigate here and deliver after cargo
   * is full or the contract quantity is reached.
   */
  deliverWaypoint?: string;
}

export interface SellTaskMeta {
  /** Market waypoint to sell at. Same system only. */
  targetMarket: string;
  /**
   * Specific goods to sell. Undefined → sell everything currently in hold
   * (except FUEL, which is kept for travel).
   */
  tradeSymbols?: string[];
}

export interface DeliverContractMeta {
  contractId: string;
  tradeSymbol: string;
  destinationWaypoint: string;
  /**
   * Snapshot of required units at task creation time.
   * The state machine re-checks the live contract on each tick — this is
   * for display / initial planning only.
   */
  requiredUnitsSnapshot: number;
}

export interface RefuelTaskMeta {
  /** Nearest fuel source waypoint in the ship's current system. */
  targetWaypoint: string;
}

export interface RepairTaskMeta {
  /** Nearest shipyard waypoint in the ship's current system. */
  targetWaypoint: string;
}

export type FleetTaskMeta =
  | MineTaskMeta
  | SellTaskMeta
  | DeliverContractMeta
  | RefuelTaskMeta
  | RepairTaskMeta;

// ─── DB row shapes ────────────────────────────────────────────────────────────
// These mirror the Drizzle inferred types for the fleet_tasks and ship_roles
// tables. Defined here (not in lib/db/) so client components can reference
// them without pulling in the server-only DB layer.

/** Raw fleet_tasks row as stored in SQLite. */
export interface FleetTask {
  id: number;
  type: FleetTaskType;
  status: FleetTaskStatus;
  /** null when task is PENDING (not yet assigned to a ship) */
  shipSymbol: string | null;
  /** Higher value = higher priority. Orchestrator assigns higher-priority tasks first. */
  priority: number;
  /** JSON-serialized FleetTaskMeta. Parse with JSON.parse(task.metadata). */
  metadata: string;
  /** Unix timestamp ms */
  createdAt: number;
  /** Unix timestamp ms */
  updatedAt: number;
}

/** Raw ship_roles row as stored in SQLite. */
export interface ShipRoleRow {
  shipSymbol: string;
  role: ShipRole;
  /** ID of the active FleetTask row, or null when ship is IDLE. */
  currentTaskId: number | null;
  /**
   * Whether the fleet orchestrator should manage this ship.
   * Stored as 0 | 1 in SQLite; surfaced as boolean here.
   */
  automationEnabled: boolean;
  /** Unix timestamp ms */
  updatedAt: number;
}

// ─── Orchestrator context ─────────────────────────────────────────────────────

/**
 * Immutable context passed into every orchestrator and state-machine tick.
 * Constructed once per loop iteration and threaded through all calls.
 */
export interface TickContext {
  /** Bearer token for the SpaceTraders API. */
  token: string;
  /** Post-reset date used to reject stale SQLite cache entries. */
  resetDate: Date;
}

// ─── State machine tick result ────────────────────────────────────────────────

/**
 * Return value from a single ship tick.
 *
 * continue — ship performed an action (or is waiting); call again next tick
 * complete — task is finished; orchestrator should assign next task
 * failed   — unrecoverable error; orchestrator should mark task failed + log
 */
export type TickResult = "continue" | "complete" | "failed";

// ─── Daemon state ─────────────────────────────────────────────────────────────

/**
 * Lifecycle state of the background automation loop.
 *
 * active  — loop is running and the orchestrator tick fires each interval
 * paused  — loop is running but orchestrator tick is skipped (ships are idle)
 * error   — loop encountered an unhandled error; will retry after backoff
 */
export type DaemonStatus = "active" | "paused" | "error";

export interface DaemonState {
  status: DaemonStatus;
  /** Timestamp of the last successfully completed orchestrator tick. */
  lastTickAt: Date | null;
  /** Total number of ticks completed since the server started. */
  tickCount: number;
  /**
   * Ring buffer of the last 10 error messages.
   * Most recent error is at index 0.
   */
  recentErrors: string[];
}
