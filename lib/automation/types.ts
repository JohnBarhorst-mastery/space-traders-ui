/**
 * Shared type contracts for the fleet automation layer.
 *
 * All automation modules (state machine, orchestrator, daemon, UI) import from
 * here. This file has no runtime dependencies — pure TypeScript interfaces and
 * union types only. It is safe to import in both server and client contexts.
 */

import type { components } from "@/lib/api/types";
import type { AutomationSettings } from "@/lib/settings/types";

// ─── Ship roles ───────────────────────────────────────────────────────────────

/**
 * Role layer (strategic):
 * decides what class of work a ship should focus on over time.
 */
export type ShipRole =
  | "COMMAND"
  | "MINER"
  | "SIPHONER"
  | "HAULER"
  | "SURVEYOR"
  | "IDLE"
  | "SCOUT"
  | "TRADER";

// ─── Fleet teams ──────────────────────────────────────────────────────────────

export type FleetTeamType = "MINER" | "SIPHON";

export type FleetTeamStatus = "SETUP" | "ACTIVE";

export type FleetTeamMemberRole =
  | "COMMAND"
  | "MINER"
  | "SIPHONER"
  | "HAULER"
  | "SCOUT";

export interface FleetTeam {
  id: number;
  name: string;
  type: FleetTeamType;
  status: FleetTeamStatus;
  systemSymbol: string;
  baseMarketWaypoint: string;
  baseContractWaypoint: string | null;
  primaryMiningWaypoint: string;
  createdAt: number;
  updatedAt: number;
}

export interface FleetTeamMember {
  id: number;
  teamId: number;
  shipSymbol: string;
  memberRole: FleetTeamMemberRole;
  createdAt: number;
  updatedAt: number;
}

// ─── Fleet task system ────────────────────────────────────────────────────────

/**
 * Task layer (operational):
 * medium-horizon objective chosen by role and fleet policy.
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
  | "SCRAP"
  | "ACQUIRE_PRICING_DATA"
  /** Legacy compatibility for existing persisted tasks. */
  | "SCAN_MARKET"
  | "PURCHASE"
  | "TRADE"
  /** Multi-step mission: jump to a new system, chart it, and establish probes + traders. */
  | "ESTABLISH_SYSTEM";

/**
 * Action layer (atomic):
 * one API mutation or state transition a task can execute on a single tick.
 *
 * This is documentation-first for architecture clarity and telemetry grouping.
 * Not all actions are implemented in every task.
 */
export type FleetActionType =
  | "WAIT"
  | "TRAVEL"
  | "DOCK"
  | "ORBIT"
  | "SET_FLIGHT_MODE"
  | "ACQUIRE_PRICING_DATA"
  | "CHART"
  | "JUMP"
  | "EXTRACT"
  | "EXTRACT_WITH_SURVEY"
  | "SURVEY"
  | "SIPHON"
  | "REFINE"
  | "BUY"
  | "SELL"
  | "PRICE_CHECK"
  | "JETTISON"
  | "DELIVER_CONTRACT"
  | "REFUEL"
  | "REPAIR"
  | "PURCHASE";

export type TaskRouteLegType = "NAVIGATE" | "REFUEL_STOP";

export interface TaskRouteLeg {
  waypointSymbol: string;
  flightMode: components["schemas"]["ShipNavFlightMode"];
  legType: TaskRouteLegType;
}

export interface TaskRouteState {
  destinationWaypoint: string;
  legs: TaskRouteLeg[];
  legIndex: number;
  plannedAt: number;
}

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
  /** Owning fleet team row id. */
  teamId?: number;
  /** Market waypoint where this team unloads/sells. */
  teamBaseMarket?: string;
  /** Optional local contract-delivery waypoint for this team. */
  teamBaseContractWaypoint?: string;
  /** Assigned hauler ship symbol for handoff mode. */
  haulerSymbol?: string;
  /** True when siphoner is full enough and waiting for hauler pickup. */
  waitingForHauler?: boolean;
  /** Optional persisted route plan for siphon support legs (e.g. contract delivery). */
  routeState?: TaskRouteState;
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
  /** Owning fleet team row id. */
  teamId?: number;
  /** Market waypoint where this team unloads/sells. */
  teamBaseMarket?: string;
  /** Optional local contract-delivery waypoint for this team. */
  teamBaseContractWaypoint?: string;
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
  /** Owning fleet team row id. */
  teamId?: number;
  /** Team base market waypoint (same as sellMarket for miner teams). */
  teamBaseMarket?: string;
  /** Optional local contract-delivery waypoint for this team. */
  teamBaseContractWaypoint?: string;
  /**
   * When true, this is a finite haul cycle used for COMMAND fallback.
   * The task completes after pickup + unload so the orchestrator can re-evaluate
   * higher-priority command goals (purchase/contracts) on the next tick.
   */
  singleRun?: boolean;
  /** Internal state for single-run command haul lifecycle. */
  singleRunCollectedCargo?: boolean;
  /** Optional persisted route plan for current destination leg. */
  routeState?: TaskRouteState;
  /**
   * Whether the last PICKUP_FROM_MINERS tick successfully transferred any cargo.
   * undefined = no pickup attempt made yet this cycle.
   * true  = last pass transferred at least one unit (keep collecting).
   * false = last pass found nothing to collect (proceed to sell if cargo present).
   */
  lastPickupTransferred?: boolean;
}

export interface SellTaskMeta {
  /** Market waypoint to sell at. Same system only. */
  targetMarket: string;
  /** Owning fleet team row id. */
  teamId?: number;
  /** Team base market waypoint for team-anchored sell tasks. */
  teamBaseMarket?: string;
  /** Optional local contract-delivery waypoint for this team. */
  teamBaseContractWaypoint?: string;
  /**
   * Specific goods to sell. Undefined → sell everything currently in hold
   * (except FUEL, which is kept for travel).
   */
  tradeSymbols?: string[];
  /** Optional persisted route plan to the sell market. */
  routeState?: TaskRouteState;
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
  /** Optional persisted route plan to the contract destination. */
  routeState?: TaskRouteState;
}

export interface RefuelTaskMeta {
  /** Nearest fuel source waypoint in the ship's current system. */
  targetWaypoint: string;
}

export interface RepairTaskMeta {
  /** Nearest shipyard waypoint in the ship's current system. */
  targetWaypoint: string;
  /** Optional persisted route plan to the shipyard. */
  routeState?: TaskRouteState;
}

export interface ScrapTaskMeta {
  /** Shipyard waypoint where the ship should be scrapped. */
  targetWaypoint: string;
  /** Optional persisted route plan to the shipyard. */
  routeState?: TaskRouteState;
}

export interface PricingDataRouteTarget {
  /** Waypoint symbol to visit for pricing intel. */
  waypointSymbol: string;
  /** True when this waypoint has a marketplace. */
  hasMarket: boolean;
  /** True when this waypoint has a shipyard. */
  hasShipyard: boolean;
}

export interface AcquirePricingDataTaskMeta {
  /** Ordered loop of pricing-intel waypoints for this scout. */
  route: PricingDataRouteTarget[];
  /** Index into route — next waypoint to visit. */
  routeIndex: number;
  /**
   * When true, run a finite route pass and complete after one full loop.
   * Used by COMMAND fallback intel collection to force quick re-evaluation.
   */
  singlePass?: boolean;
  /** Optional persisted route plan to the current pricing waypoint. */
  routeState?: TaskRouteState;
}

/**
 * Legacy metadata shape for SCAN_MARKET tasks persisted before rename.
 */
export interface LegacyScanMarketTaskMeta {
  waypointRotation: string[];
  rotationIndex: number;
  /** Optional persisted route plan to the current legacy rotation waypoint. */
  routeState?: TaskRouteState;
}

export interface PurchaseTaskMeta {
  /** Shipyard waypoint to travel to. */
  targetShipyard: string;
  /** Ship type to purchase (e.g. "SHIP_MINING_DRONE"). */
  shipType: string;
  /** Optional persisted route plan to the shipyard. */
  routeState?: TaskRouteState;
}

// ─── Trade task metadata ──────────────────────────────────────────────────────

/**
 * A single buy or sell action within a trade route leg.
 *
 * isPrimary distinguishes the anchor good that motivated the route from
 * supplemental goods filling remaining cargo space.
 */
export interface TradeGoodAction {
  tradeSymbol: string;
  units: number;
  action: "BUY" | "SELL";
  /** Snapshot price used at planning time — validated against live price before BUY. */
  expectedPrice: number;
  /** True for the route's anchor good; false for supplemental fills. */
  isPrimary: boolean;
}

/**
 * One stop on a trade route. The ship navigates to waypointSymbol, docks,
 * and executes all actions in order.
 */
export interface TradeLeg {
  waypointSymbol: string;
  actions: TradeGoodAction[];
}

/**
 * Metadata for a TRADE task.
 *
 * The route is encoded as an ordered list of legs. The state machine processes
 * them sequentially: travel to leg waypoint → dock → execute actions → advance.
 *
 * Leg structure example (40-cargo ship, primary A=10u, supplemental C=7u needing
 * a detour, supplemental E=23u selling at primary destination):
 *
 *   Leg 0 @ buyMarket:   BUY A(10), BUY C(7), BUY E(23)
 *   Leg 1 @ detourMarket: SELL C(7)
 *   Leg 2 @ sellMarket:  SELL A(10), SELL E(23)
 */
export interface TradeTaskMeta {
  /** Ordered list of stops the ship must visit. */
  legs: TradeLeg[];
  /** Index of the leg the ship is currently executing (or about to travel to). */
  currentLegIndex: number;
  /**
   * Age (ms) of the oldest market snapshot used when planning this route.
   * Used for telemetry and to detect routes built from stale data.
   */
  snapshotAgeMs: number;
  /** Persisted nav route state for the current leg's travel segment. */
  routeState?: TaskRouteState;
  /**
   * Round-trip fuel cost in credits for the primary route using CRUISE flight mode,
   * estimated at planning time. Used at buy time to decide whether a credit-constrained
   * partial buy is still profitable enough to proceed (partialProfit > fuelCostCredits).
   * Optional for backward-compatibility — absent on tasks created before this field existed.
   */
  fuelCostCredits?: number;
  /**
   * Round-trip fuel cost in credits using DRIFT flight mode, estimated at planning time.
   * DRIFT costs 1 fuel unit per leg regardless of distance, making it dramatically cheaper
   * for long routes. Used as a last-resort fallback when a credit-constrained partial buy
   * cannot cover CRUISE fuel costs but can still be profitable in DRIFT.
   */
  driftFuelCostCredits?: number;
  /**
   * Task-level flight mode override. When set to "DRIFT", the ship uses DRIFT flight mode
   * for all navigation within this task. Assigned for bootstrap trades where CRUISE margins
   * are insufficient given current capital — DRIFT is always a last resort.
   */
  flightMode?: components["schemas"]["ShipNavFlightMode"];
  /**
   * True when this task was planned as a multi-stop circuit by the circuit
   * planner rather than as a simple buy→sell route.
   * Informational only — does not change execution behaviour in the state
   * machine. Used for telemetry and debugging.
   */
  circuitMode?: boolean;
}

// ─── Establish system task ─────────────────────────────────────────────────────

/**
 * Steps in the ESTABLISH_SYSTEM mission state machine.
 *
 * NAVIGATE_TO_GATE     — travel to the origin system's jump gate
 * CHECK_ANTIMATTER     — verify ANTIMATTER is stocked at the gate's market
 * ORBIT_GATE           — ensure IN_ORBIT at the gate waypoint
 * JUMP                 — execute the jump (instant; costs 1 ANTIMATTER)
 * WAIT_COOLDOWN        — wait for jump cooldown to clear
 * FETCH_WAYPOINTS      — fetch + cache all waypoints in the new system
 * EXPLORE_AND_CHART    — navigate to waypoints in distance order, charting
 *                        UNCHARTED ones; stop when SHIPYARD + MARKETPLACE found
 * NAVIGATE_TO_SHIPYARD — travel to the discovered shipyard
 * BUY_PROBES           — purchase probes (one per market/shipyard waypoint)
 * DEPLOY_PROBES        — assign ACQUIRE_PRICING_DATA tasks to purchased probes
 * WAIT_FOR_COVERAGE    — wait until probes have fresh data for all markets
 * BUY_TRADERS          — purchase trade ships per expansion settings
 * COMPLETE             — mark system established, apply per-system settings overrides
 * UNINHABITABLE        — no shipyard or no market found after full system chart; abort
 */
export type EstablishSystemStep =
  | "NAVIGATE_TO_GATE"
  | "CHECK_ANTIMATTER"
  | "ORBIT_GATE"
  | "JUMP"
  | "WAIT_COOLDOWN"
  | "FETCH_WAYPOINTS"
  | "EXPLORE_AND_CHART"
  | "NAVIGATE_TO_SHIPYARD"
  | "BUY_PROBES"
  | "DEPLOY_PROBES"
  | "WAIT_FOR_COVERAGE"
  | "BUY_TRADERS"
  | "COMPLETE"
  | "UNINHABITABLE";

export interface EstablishSystemTaskMeta {
  /** Target system symbol to establish (e.g. "X1-CD34"). */
  targetSystem: string;
  /** Current step in the state machine. */
  step: EstablishSystemStep;
  /** Jump gate waypoint in the origin system to depart from. */
  originGateSymbol?: string;
  /** Jump gate waypoint in the destination system (arrival point after jump). */
  destGateSymbol?: string;
  /**
   * Waypoints left to explore + chart, sorted by distance from arrival point.
   * Consumed front-to-back during EXPLORE_AND_CHART step.
   */
  waypointsToExplore?: string[];
  /** Waypoints successfully charted during this mission. */
  chartedWaypoints?: string[];
  /** Discovered shipyard waypoint in the target system. */
  shipyardWaypoint?: string;
  /** True once a MARKETPLACE waypoint has been found during exploration. */
  hasMarket?: boolean;
  /** Probe ship symbols purchased during BUY_PROBES step. */
  purchasedProbes?: string[];
  /** Trader ship symbols purchased during BUY_TRADERS step. */
  purchasedTraders?: string[];
  /** Coverage wait start time (ms) — used to timeout WAIT_FOR_COVERAGE. */
  coverageWaitStartMs?: number;
  /** Persisted route state for the current navigation leg. */
  routeState?: TaskRouteState;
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
  | ScrapTaskMeta
  | AcquirePricingDataTaskMeta
  | LegacyScanMarketTaskMeta
  | PurchaseTaskMeta
  | TradeTaskMeta
  | EstablishSystemTaskMeta;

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
  /** Automation settings loaded once per tick. */
  settings: AutomationSettings;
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
