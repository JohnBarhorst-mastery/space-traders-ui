/**
 * Fleet automation configuration.
 *
 * All tunable parameters for the automation system live here.
 * Adjust between resets without touching orchestrator logic.
 *
 * Ships are referenced by their ShipType string (e.g. "SHIP_MINING_DRONE")
 * rather than importing the full type union to keep this file lightweight
 * and easy to edit.
 */

// ─── Fleet expansion ──────────────────────────────────────────────────────────

/**
 * Ships are purchased in this order. Repeat an entry to buy multiples of
 * a type before moving on. The orchestrator works through this list in
 * sequence as credits allow, skipping entries that aren't available at
 * the current shipyard.
 *
 * Adjust this between resets based on starting system + shipyard stock.
 */
export const PURCHASE_PRIORITY: string[] = [
  "SHIP_MINING_DRONE",
  "SHIP_MINING_DRONE",
  "SHIP_MINING_DRONE",
  "SHIP_LIGHT_SHUTTLE", // cheap early trader #1 — gets revenue flowing before HAULER threshold
  "SHIP_LIGHT_SHUTTLE", // cheap early trader #2
  "SHIP_LIGHT_SHUTTLE", // cheap early trader #3 — 3 traders before COMMAND expands
  "SHIP_LIGHT_HAULER",
  "SHIP_MINING_DRONE",
  "SHIP_SURVEYOR",
  "SHIP_SIPHON_DRONE",
];

/**
 * Maximum SIPHON teams the orchestrator will target during BOOTSTRAP and
 * GROWTH phases. Set to 0 to pause all siphon purchasing while the mining
 * fleet matures. During MATURE phase, the geographic cap from
 * rankSiphonTeamBaseCandidates takes over instead.
 */
export const MAX_SIPHON_TEAMS_EARLY_PHASE = 0;

// ─── Phase transitions ────────────────────────────────────────────────────────

/**
 * Number of dedicated producer ships (MINER or SIPHONER, excluding COMMAND)
 * required before the orchestrator leaves BOOTSTRAP phase.
 */
export const HAULER_TRANSITION_AT = 5;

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

/**
 * Target dedicated producer ships per team before starting another new team.
 * Applies to both MINER and SIPHON teams (MINER members or SIPHONER members).
 */
export const PRODUCERS_PER_TEAM_TARGET = 5;

/**
 * @deprecated Use PRODUCERS_PER_TEAM_TARGET. Kept as an alias to minimize
 * churn in in-flight code and logs while team terminology is standardized.
 */
export const MINERS_PER_TEAM_TARGET = PRODUCERS_PER_TEAM_TARGET;

// ─── Scout pricing intel ─────────────────────────────────────────────────────

/**
 * Fallback sleep duration when a scout has no pricing route entries
 * (no market or shipyard waypoints discovered in-system yet).
 */
export const SCOUT_ROUTE_EMPTY_SLEEP_MS = 30_000;

// ─── Contract evaluation ──────────────────────────────────────────────────────

/**
 * Minimum ratio of contract total payout to free-market sell value of the
 * required goods. A value of 1.0 means break-even; 1.2 means 20% premium.
 *
 * Set to 1.0 early in a reset when contracts are the fastest path to
 * expansion credits. Increase later when free-market arbitrage is stronger.
 */
export const CONTRACT_PROFIT_MULTIPLIER = 1.0;

// ─── Hauler-miner coordination ────────────────────────────────────────────────

/**
 * Cargo fill fraction (0–1) at which a miner signals its assigned hauler
 * for a pickup. 0.9 = signal when 90% full.
 */
export const MINER_HANDOFF_THRESHOLD = 0.9;

// ─── Idle policy ──────────────────────────────────────────────────────────────

/**
 * Idle assignment passes before a general-purpose ship is force-assigned a
 * fallback task (typically ACQUIRE_PRICING_DATA) when no primary task is available.
 */
export const IDLE_ESCALATE_TICKS = 3;

/**
 * Idle assignment passes before specialized ships (e.g. haulers waiting for
 * pickups) are force-assigned fallback work.
 */
export const IDLE_ESCALATE_TICKS_SPECIALIZED = 12;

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
 * Non-miner ships meeting this cargo threshold can be treated as dedicated
 * hauler candidates when role is not explicitly HAULER.
 */
export const DEDICATED_HAULER_MIN_CARGO_CAPACITY = 40;

/**
 * Non-miner ships meeting this fuel threshold can be treated as dedicated
 * hauler candidates when role is not explicitly HAULER.
 */
export const DEDICATED_HAULER_MIN_FUEL_CAPACITY = 120;
