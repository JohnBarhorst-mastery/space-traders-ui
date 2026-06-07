/**
 * Shared type contracts for the fleet automation layer.
 *
 * All automation modules (state machine, orchestrator, daemon, UI) import from
 * here. This file has no runtime dependencies — pure TypeScript interfaces and
 * union types only. It is safe to import in both server and client contexts.
 */

// ─── Ship roles ───────────────────────────────────────────────────────────────

/** The high-level role a ship is playing in the fleet at any given time. */
export type ShipRole =
  | "COMMAND"
  | "MINER"
  | "HAULER"
  | "SURVEYOR"
  | "IDLE"
  | "SCOUT";

// ─── Fleet task system ────────────────────────────────────────────────────────

/**
 * The kind of work a fleet task represents.
 *
 * MINE             — extract resources at a target asteroid
 * SIPHON           — siphon gases at a gas giant
 * SURVEY           — survey an asteroid field to generate targeted extraction deposits
 * SELL             — travel to a market and sell cargo
 * JETTISON         — discard unsellable cargo (never fuel/contract-protected goods)
 * DELIVER_CONTRACT — deliver specific goods to a contract destination
 * REFUEL           — navigate to nearest fuel source and top up
 * REPAIR           — navigate to nearest shipyard and repair components
 * SCAN_MARKET      — patrol a rotation of marketplace waypoints and refresh snapshots
 * PURCHASE         — travel to a shipyard and purchase a specific ship type
 */
export type FleetTaskType =
  | "MINE"
  | "HAUL"
  | "SIPHON"
  | "SURVEY"
  | "SELL"
  | "JETTISON"
  | "DELIVER_CONTRACT"
  | "REFUEL"
  | "REPAIR"
  | "SCAN_MARKET"
  | "PURCHASE";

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

export interface SiphonTaskMeta {
  /** Gas giant waypoint symbol where siphoning will take place. Same system only. */
  targetWaypoint: string;
  /**
   * Specific gas resource to accumulate (e.g. "HYDROCARBON").
   * Undefined → siphon whatever comes out.
   */
  depositSymbol?: string;
}

export interface SurveyTaskMeta {
  /** Asteroid field waypoint to survey at. Same system only. */
  targetWaypoint: string;
  /**
   * Task type to transition to after the survey completes.
   * Undefined → orchestrator will decide (typically MINE).
   */
  returnToTask?: FleetTaskType;
}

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
  /** Assigned hauler ship symbol for handoff mode. */
  haulerSymbol?: string;
  /** True when miner is full enough and waiting for hauler pickup. */
  waitingForHauler?: boolean;
}

export interface HaulTaskMeta {
  /** Asteroid waypoint where assigned miners are extracting. */
  miningWaypoint: string;
  /** Market waypoint where hauler sells collected cargo. */
  sellMarket: string;
  /**
   * When true, this is a finite haul cycle used for COMMAND fallback.
   * The task completes after pickup + unload so the orchestrator can re-evaluate
   * higher-priority command goals (purchase/contracts) on the next tick.
   */
  singleRun?: boolean;
  /** Internal state for single-run command haul lifecycle. */
  singleRunCollectedCargo?: boolean;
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

export interface JettisonTaskMeta {
  /** Specific goods to discard. Undefined means all non-fuel cargo. */
  tradeSymbols?: string[];
  /** Goods that must never be jettisoned (e.g. accepted contract goods). */
  keepSymbols?: string[];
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

export interface ScanMarketTaskMeta {
  /** Ordered list of marketplace waypoint symbols to patrol in rotation. */
  waypointRotation: string[];
  /** Index into waypointRotation — next waypoint to check. */
  rotationIndex: number;
}

export interface PurchaseTaskMeta {
  /** Shipyard waypoint to travel to. */
  targetShipyard: string;
  /** Ship type to purchase (e.g. "SHIP_MINING_DRONE"). */
  shipType: string;
}

export type FleetTaskMeta =
  | MineTaskMeta
  | HaulTaskMeta
  | SiphonTaskMeta
  | SurveyTaskMeta
  | SellTaskMeta
  | JettisonTaskMeta
  | DeliverContractMeta
  | RefuelTaskMeta
  | RepairTaskMeta
  | ScanMarketTaskMeta
  | PurchaseTaskMeta;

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
  /**
   * Unix timestamp ms of when the ship should next be ticked by the
   * automation loop. 0 means "tick immediately".
   */
  nextTickAt: number;
  /** Number of consecutive assignment passes where ship remained idle. */
  idleTicks: number;
  /** Machine-friendly reason code for current idle streak. */
  idleReason: string | null;
  /** Unix timestamp ms when current idle streak started. */
  idleSince: number | null;
  /** Stable key identifying the most recent failed task assignment pattern. */
  lastFailureKey: string | null;
  /** Last known error message from state machine/orchestrator failure path. */
  lastFailureMessage: string | null;
  /** Consecutive failures for lastFailureKey. */
  failureCount: number;
  /** Unix timestamp ms of the most recent failure update. */
  lastFailureAt: number | null;
  /** Unix timestamp ms before which matching assignments should be deferred. */
  failureBackoffUntil: number | null;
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
  /** Optional callback for event-driven contract-cache invalidation. */
  onContractStateChanged?: () => void;
}

// ─── State machine tick result ────────────────────────────────────────────────

/**
 * Return value from a single ship tick.
 *
 * continue — ship performed an action (or is waiting); call again next tick
 * complete — task is finished; orchestrator should assign next task
 * failed   — unrecoverable error; orchestrator should mark task failed + log
 */
export type TickResult = "continue" | "complete" | "failed" | TickFailureResult;

export interface TickFailureResult {
  status: "failed";
  /** Human-readable failure reason for diagnostics/UI telemetry. */
  reason?: string;
  /** Optional short suffix to partition failure keys (e.g. API_4254). */
  failureKeyHint?: string;
}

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
