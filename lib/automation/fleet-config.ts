/**
 * Fleet automation configuration.
 *
 * All tunable parameters for the automation system live here.
 * Adjust between resets without touching orchestrator logic.
 *
 * Ships are referenced by their ShipType string (e.g. "SHIP_LIGHT_HAULER")
 * rather than importing the full type union to keep this file lightweight
 * and easy to edit.
 */

// ─── Fleet expansion ──────────────────────────────────────────────────────────

/**
 * Fallback purchase priority used when no trade-mode dynamic priority applies.
 * In practice, trade mode (traderTeamsEnabled) always overrides this via
 * buildTradeModePreferredShipTypes in purchase.ts.
 */
export const PURCHASE_PRIORITY: string[] = [
  "SHIP_LIGHT_SHUTTLE",
  "SHIP_LIGHT_SHUTTLE",
  "SHIP_LIGHT_SHUTTLE",
  "SHIP_LIGHT_HAULER",
];

// ─── Phase transitions ────────────────────────────────────────────────────────

/**
 * Number of SHUTTLE-class traders required before the orchestrator leaves
 * BOOTSTRAP phase and begins buying haulers + running expansion checks.
 *
 * Matches the default for purchase.haulerTransitionAt.
 */
export const HAULER_TRANSITION_AT = 3;

/**
 * Total fleet size at which the orchestrator transitions from GROWTH to
 * MATURE phase.
 */
export const MATURE_PHASE_AT = 12;

// ─── Maintenance thresholds ───────────────────────────────────────────────────

/** Fuel fraction (0–1) below which a REFUEL task preempts the current task. */
export const FUEL_LOW_THRESHOLD = 0.2;

/** Component condition (0–1) below which a REPAIR task is scheduled. */
export const CONDITION_LOW_THRESHOLD = 0.5;

// ─── Credits ──────────────────────────────────────────────────────────────────

/**
 * Minimum credits to keep in reserve after purchasing a ship.
 * The expansion logic will not trigger a purchase that would drop
 * the credit balance below this amount.
 */
export const SHIP_PURCHASE_CREDIT_FLOOR = 100_000;

/**
 * Minimum credits to keep in reserve when purchasing trade goods.
 * Buy orders are capped so the balance never falls below this amount.
 */
export const TRADE_CREDIT_FLOOR = 10_000;

// ─── Beacon pricing intel ─────────────────────────────────────────────────────

/**
 * Fallback sleep duration when a beacon has no pricing route entries
 * (no market or shipyard waypoints discovered in-system yet).
 */
export const BEACON_ROUTE_EMPTY_SLEEP_MS = 30_000;

// ─── Contract evaluation ──────────────────────────────────────────────────────

/**
 * Minimum ratio of contract total payout to free-market sell value of the
 * required goods. A value of 1.0 means break-even; 1.2 means 20% premium.
 *
 * Set to 1.0 early in a reset when contracts are the fastest path to
 * expansion credits. Increase later when free-market arbitrage is stronger.
 */
export const CONTRACT_PROFIT_MULTIPLIER = 1.0;

// ─── Idle policy ──────────────────────────────────────────────────────────────

/**
 * Idle assignment passes before a general-purpose ship is force-assigned a
 * fallback task (typically ACQUIRE_PRICING_DATA) when no primary task is available.
 */
export const IDLE_ESCALATE_TICKS = 3;

/**
 * Idle assignment passes before specialized ships (e.g. haulers waiting for
 * trade routes) are force-assigned fallback work.
 */
export const IDLE_ESCALATE_TICKS_SPECIALIZED = 12;

/**
 * Idle assignment passes before a large-cargo ship (dedicated hauler) that
 * has found no profitable trade routes from its current position is treated
 * as stranded and given a pricing-data circuit to reposition toward markets.
 *
 * Must be significantly larger than IDLE_ESCALATE_TICKS_SPECIALIZED to avoid
 * interrupting ships that are legitimately waiting between route opportunities.
 */
export const IDLE_ESCALATE_TICKS_HAULER_STUCK = 50;

// ─── Task failure backoff / retention ───────────────────────────────────────

/**
 * Base cooldown applied after a task failure. Consecutive failures on the same
 * task key use exponential backoff from this base.
 */
export const TASK_FAILURE_BACKOFF_BASE_MS = 30_000;

/**
 * Upper bound for task failure backoff.
 */
export const TASK_FAILURE_BACKOFF_MAX_MS = 10 * 60 * 1000;

/**
 * Failure telemetry retention window for per-ship task errors.
 *
 * We keep only the latest failure metadata per ship and automatically clear
 * it after this TTL to avoid indefinite local/Docker data growth.
 */
export const TASK_FAILURE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Contract snapshot cache TTL used by the orchestrator as a safety backstop.
 * Primary refresh is event-driven (accept/deliver/fulfill). This TTL ensures
 * periodic reconciliation if an event is missed.
 */
export const CONTRACT_CACHE_TTL_MS = 30 * 60 * 1000;

// ─── Dedicated hauler classification ─────────────────────────────────────────

/**
 * Non-probe ships meeting this cargo threshold are classified as dedicated
 * hauler candidates when no explicit role assignment has been made.
 */
export const DEDICATED_HAULER_MIN_CARGO_CAPACITY = 40;

/**
 * Non-probe ships meeting this fuel threshold are classified as dedicated
 * hauler candidates when no explicit role assignment has been made.
 */
export const DEDICATED_HAULER_MIN_FUEL_CAPACITY = 120;
