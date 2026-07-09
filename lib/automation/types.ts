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
  | "IDLE"
  | "BEACON"
  | "TRADER";

// ─── Fleet task system ────────────────────────────────────────────────────────

/**
 * Task layer (operational):
 * medium-horizon objective chosen by role and fleet policy.
 */
export type FleetTaskType =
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
  /** Multi-step mission: jump to a new system, chart it, and establish probes. */
  | "ESTABLISH_SYSTEM"
  /** Multi-step mission: purchase construction materials and supply the home system's jump gate. */
  | "CONSTRUCT_JUMP_GATE";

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
  /**
   * Fuel units the ship will consume travelling to `waypointSymbol` (the
   * leg's fuel cost from the planner that produced it). Used by
   * `decideRouteStep`'s preflight guard to catch plan-vs-execute drift — if
   * the ship's actual `fuel.current` at execution time is less than
   * `fuelCost`, the leg is unaffordable and we replan instead of round-
   * tripping to the server for a 4203.
   *
   * `REFUEL_STOP` legs also carry a non-zero fuel cost — refuelling happens
   * *after* arrival, so getting to the stop still burns fuel.
   *
   * Optional for backward compatibility with in-flight route states that
   * were persisted before this field existed; new plans always populate it.
   */
  fuelCost?: number;
}

export interface TaskRouteState {
  destinationWaypoint: string;
  legs: TaskRouteLeg[];
  legIndex: number;
  plannedAt: number;
  /**
   * Ship fuel level at the time the route was planned.
   * Used by decideRouteStep to detect when a DRIFT route has become stale —
   * i.e., the ship has since refuelled and a CRUISE route may now be viable.
   */
  fuelAtPlanTime?: number;
  /**
   * Ship waypoint at the time the route was planned. Combined with
   * `fuelAtPlanTime` this lets the replan-loop guard tell whether a
   * `PLAN_ROUTE` decision is "same ship, same problem, still stuck" versus
   * "ship progressed, legitimate new plan".
   *
   * Absent on legacy route states — treated as "unknown origin", which
   * makes the guard err on the side of not bumping the counter.
   */
  originWaypoint?: string;
  /**
   * How many times in a row the planner has replanned this route from the
   * same origin waypoint / same fuel level, without any real leg-progressing
   * action in between.
   *
   * When this counter exceeds `routing.maxReplanAttempts`, `executeTaskRouteStep`
   * fails the task with a `route replan loop` reason. Prevents ships from
   * silently spinning forever when the planner keeps producing an infeasible
   * plan (e.g. `fuelCost > shipFuel` on leg 0, but the closest fuel source
   * is unreachable in DRIFT). See `.opencode/plans/stalled-ships-diagnosis.md`
   * root cause A.
   *
   * Reset to 1 whenever the ship makes real progress (leg index advances,
   * successful REFUEL, or ship position/fuel changes meaningfully between
   * plans). Absent on legacy route states — treated as 0.
   */
  replanAttempts?: number;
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

export interface SellTaskMeta {
  /** Market waypoint to sell at. Same system only. */
  targetMarket: string;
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
  /**
   * Optional persisted route plan to the refuel target, produced by the
   * unified route planner. Populated on first PLAN_ROUTE decision and
   * cleared once the refuel completes.
   */
  routeState?: TaskRouteState;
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
  /** Ship type to purchase (e.g. "SHIP_LIGHT_HAULER"). */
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
  /**
   * Number of consecutive ticks this task has been paused because credits were
   * too low to make the primary BUY profitable. Incremented each time the ship
   * yields; reset to 0 after a successful BUY. Once this reaches
   * `settings.credits.lowCreditMaxRetries`, the task completes gracefully.
   */
  lowCreditRetries?: number;
}

// ─── Construct jump gate task ──────────────────────────────────────────────────

/**
 * Steps in the CONSTRUCT_JUMP_GATE mission state machine.
 *
 * CHECK_CONSTRUCTION  — fetch live construction status; confirm gate is still
 *                       incomplete and determine which materials are still needed
 * PLAN_PURCHASES      — using cached market snapshots, identify which needed
 *                       materials are affordable above jumpGateCreditFloor,
 *                       find the best purchase market for each, and build an
 *                       ordered multi-stop purchase route
 * NAVIGATE_TO_MARKET  — travel to the next purchase stop in the plan
 * BUY_MATERIALS       — dock and buy max affordable units of each planned item
 *                       at the current stop; re-validates against live prices
 * NAVIGATE_TO_GATE    — travel back to the jump gate waypoint
 * SUPPLY_MATERIALS    — live-check construction status, supply each cargo item
 *                       that is still needed; mark over-supplied items as excess
 * SELL_EXCESS         — sell leftover materials (completed by another player)
 *                       at the best net sell market (fuel-adjusted)
 */
export type ConstructJumpGateStep =
  | "CHECK_CONSTRUCTION"
  | "PLAN_PURCHASES"
  | "NAVIGATE_TO_MARKET"
  | "BUY_MATERIALS"
  | "NAVIGATE_TO_GATE"
  | "SUPPLY_MATERIALS"
  | "SELL_EXCESS";

/** One market stop in a construction purchase plan. */
export interface ConstructionPurchaseStop {
  waypointSymbol: string;
  items: { tradeSymbol: string; units: number }[];
}

export interface ConstructJumpGateTaskMeta {
  /** System that contains the jump gate (COMMAND's home system). */
  systemSymbol: string;
  /** Waypoint symbol of the jump gate under construction. */
  gateWaypointSymbol: string;
  /** Current step in the state machine. */
  step: ConstructJumpGateStep;
  /**
   * Ordered list of market stops built during PLAN_PURCHASES.
   * Consumed front-to-back during NAVIGATE_TO_MARKET / BUY_MATERIALS steps.
   */
  purchasePlan?: ConstructionPurchaseStop[];
  /** Index of the stop currently being worked (NAVIGATE_TO_MARKET / BUY_MATERIALS). */
  currentStopIndex?: number;
  /** Waypoint symbol of the best sell market for excess cargo (populated at SELL_EXCESS). */
  excessSellMarket?: string;
  /** Persisted route state for the current navigation leg. */
  routeState?: TaskRouteState;
}

// ─── Establish system task ─────────────────────────────────────────────────────

/**
 * Steps in the ESTABLISH_SYSTEM mission state machine.
 *
 * NAVIGATE_TO_GATE  — travel to the origin system's jump gate
 * CHECK_ANTIMATTER  — verify ANTIMATTER is stocked at the gate's market
 * ORBIT_GATE        — ensure IN_ORBIT at the gate waypoint
 * JUMP              — execute the jump (instant; costs 1 ANTIMATTER)
 * WAIT_COOLDOWN     — wait for jump cooldown to clear
 * FETCH_WAYPOINTS   — fetch + cache all waypoints in the new system
 * EXPLORE_AND_CHART — navigate to waypoints in distance order, charting
 *                     UNCHARTED ones; stop when SHIPYARD + MARKETPLACE found
 * BUY_PROBES        — purchase probes (one per market/shipyard waypoint);
 *                     no navigation required — purchases are made via API
 * DEPLOY_PROBES     — assign ACQUIRE_PRICING_DATA tasks to purchased probes
 * WAIT_FOR_COVERAGE — wait until probes have fresh data for all markets
 * COMPLETE          — mark system established, apply per-system settings overrides
 * UNINHABITABLE     — no shipyard or no market found after full system chart; abort
 */
export type EstablishSystemStep =
  | "NAVIGATE_TO_GATE"
  | "CHECK_ANTIMATTER"
  | "ORBIT_GATE"
  | "JUMP"
  | "WAIT_COOLDOWN"
  | "FETCH_WAYPOINTS"
  | "EXPLORE_AND_CHART"
  | "BUY_PROBES"
  | "DEPLOY_PROBES"
  | "WAIT_FOR_COVERAGE"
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
  /** Coverage wait start time (ms) — used to timeout WAIT_FOR_COVERAGE. */
  coverageWaitStartMs?: number;
  /** Persisted route state for the current navigation leg. */
  routeState?: TaskRouteState;
}

export type FleetTaskMeta =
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
  | EstablishSystemTaskMeta
  | ConstructJumpGateTaskMeta;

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
 * @deprecated Use `PlanContext` or `ExecuteContext` from
 * `@/lib/automation/tick-context` instead. Kept as a transitional alias while
 * the phase-separated tick architecture rolls out.
 *
 * See `.opencode/plans/phase-separated-tick-refactor.md` for background.
 *
 * `TickContext` is currently aliased to `PlanContext`, which means:
 * - Existing code that reads `ctx.token`, `ctx.resetDate`, `ctx.settings`
 *   continues to work unchanged
 * - Existing code that performs API mutations still compiles at the call site,
 *   BUT any new function should explicitly declare `PlanContext` or
 *   `ExecuteContext` per the mutation-vs-read intent
 * - Once every automation module is migrated to the split contexts, this alias
 *   will be removed
 */
export type TickContext = import("@/lib/automation/tick-context").PlanContext;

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
