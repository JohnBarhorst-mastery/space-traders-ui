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
 * Shipyard snapshots. Mirrors market_snapshots for shipyard data.
 */
export const shipyardSnapshots = sqliteTable("shipyard_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Waypoint symbol for the shipyard — indexed */
  waypointSymbol: text("waypoint_symbol").notNull(),
  /** Unix timestamp (ms) of the snapshot */
  snapshotAt: integer("snapshot_at").notNull(),
  /** Full serialized Shipyard JSON */
  data: text("data").notNull(),
});

/**
 * Arbitrary key-value metadata (e.g. last known server reset timestamp).
 */
export const appMeta = sqliteTable("app_meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/**
 * Cached System data (galactic coordinates, type, etc.).
 *
 * System positions are static within a server reset cycle.
 * Coordinates are stored as proper columns for routing distance calculations.
 * TTL: 1 day.
 */
export const systems = sqliteTable("systems", {
  /** e.g. "X1-ABCD" */
  symbol: text("symbol").primaryKey(),
  /** e.g. "X1" */
  sectorSymbol: text("sector_symbol").notNull(),
  /** SystemType enum value */
  type: text("type").notNull(),
  /** Galactic x coordinate */
  x: integer("x").notNull(),
  /** Galactic y coordinate */
  y: integer("y").notNull(),
  /** Full serialized System JSON */
  data: text("data").notNull(),
  /** Unix timestamp (ms) when this row was written */
  cachedAt: integer("cached_at").notNull(),
});

/**
 * Cached jump gate connection lists.
 *
 * Each row stores the array of connected waypoint symbols for a JUMP_GATE
 * waypoint. Connections can change (during server reset cycles), so TTL is 1 day.
 */
export const jumpGates = sqliteTable("jump_gates", {
  /** Waypoint symbol of the jump gate (e.g. "X1-ABCD-JG01") */
  symbol: text("symbol").primaryKey(),
  /** JSON-serialized string[] of connected waypoint symbols */
  connections: text("connections").notNull(),
  /** Unix timestamp (ms) when this row was written */
  cachedAt: integer("cached_at").notNull(),
});

/**
 * Persistent auto-extract jobs.
 *
 * One row per active job; status transitions from 'running' → 'stopped'.
 * Only one 'running' row per ship_symbol is allowed (enforced in the start action).
 *
 * No target_units column — remaining delivery units are always fetched live
 * from the SpaceTraders API so partial deliveries during a run are reflected.
 */
export const miningJobs = sqliteTable("mining_jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** Ship performing the extraction */
  shipSymbol: text("ship_symbol").notNull(),
  /** Contract to mine for — null means stop only on cargo full */
  contractId: text("contract_id"),
  /** Trade symbol of the good to accumulate (e.g. "IRON_ORE") */
  deliverSymbol: text("deliver_symbol"),
  /** Waypoint symbol of the validated mining target (computed at job start) */
  targetWaypoint: text("target_waypoint"),
  /** 'running' | 'stopped' */
  status: text("status").notNull(),
  /** 'mining' | 'delivering' — current loop phase */
  phase: text("phase").notNull().default("mining"),
  /** Total extractions performed — persists across browser reloads */
  extractions: integer("extractions").notNull(),
  /** Unix ms */
  createdAt: integer("created_at").notNull(),
  /** Unix ms — updated on each extraction and on stop */
  updatedAt: integer("updated_at").notNull(),
});

/**
 * Survey results from POST /my/ships/{shipSymbol}/survey.
 *
 * Surveys are shared across all ships (any surveyor can create surveys for any
 * extractor to use). Expired rows are cleaned up on each extraction loop tick.
 */
export const surveys = sqliteTable("surveys", {
  /** Unique survey identifier — used as the extraction key */
  signature: text("signature").primaryKey(),
  /** Waypoint the survey was taken at — indexed for fast lookups */
  waypointSymbol: text("waypoint_symbol").notNull(),
  /** JSON-serialized SurveyDeposit[] — e.g. [{"symbol":"IRON_ORE"},…] */
  deposits: text("deposits").notNull(),
  /** Unix ms when the survey expires (from API expiration ISO string) */
  expiration: integer("expiration").notNull(),
  /** Size tier: SMALL | MODERATE | LARGE */
  size: text("size").notNull(),
  /** Unix ms when this row was written */
  createdAt: integer("created_at").notNull(),
});

/**
 * Fleet tasks — units of work to be performed by ships.
 *
 * type and status are plain text columns; the CRUD layer always stores valid
 * FleetTaskType / FleetTaskStatus values. metadata is a JSON blob.
 */
export const fleetTasks = sqliteTable("fleet_tasks", {
  id:         integer("id").primaryKey({ autoIncrement: true }),
  type:       text("type").notNull(),
  status:     text("status").notNull().default("PENDING"),
  shipSymbol: text("ship_symbol"),
  priority:   integer("priority").notNull().default(0),
  metadata:   text("metadata").notNull().default("{}"),
  createdAt:  integer("created_at").notNull(),
  updatedAt:  integer("updated_at").notNull(),
});

/**
 * Per-ship automation configuration.
 *
 * automationEnabled is stored as 0|1 integer; the CRUD layer converts to boolean.
 * currentTaskId is a soft FK to fleet_tasks.id (null when ship is idle).
 */
export const shipRoles = sqliteTable("ship_roles", {
  shipSymbol:        text("ship_symbol").primaryKey(),
  role:              text("role").notNull().default("IDLE"),
  currentTaskId:     integer("current_task_id"),
  automationEnabled: integer("automation_enabled").notNull().default(0),
  updatedAt:         integer("updated_at").notNull(),
  nextTickAt:        integer("next_tick_at").notNull().default(0),
  idleTicks:         integer("idle_ticks").notNull().default(0),
  idleReason:        text("idle_reason"),
  idleSince:         integer("idle_since"),
  lastFailureKey:    text("last_failure_key"),
  lastFailureMessage:text("last_failure_message"),
  failureCount:      integer("failure_count").notNull().default(0),
  lastFailureAt:     integer("last_failure_at"),
  failureBackoffUntil: integer("failure_backoff_until"),
});

/**
 * Credit event ledger.
 *
 * One row per credit-changing event (sell, mine, refuel, etc.).
 * Scoped to the current server reset via reset_date so history is
 * automatically partitioned across resets.
 */
export const creditEvents = sqliteTable("credit_events", {
  id:             integer("id").primaryKey({ autoIncrement: true }),
  resetDate:      text("reset_date").notNull(),
  shipSymbol:     text("ship_symbol").notNull(),
  /** One of: SELL, MINE, SIPHON, CONTRACT, PURCHASE, REFUEL, REPAIR, BUY, TRADE */
  eventType:      text("event_type").notNull(),
  tradeSymbol:    text("trade_symbol"),
  units:          integer("units"),
  /** Positive = income, negative = cost */
  creditDelta:    integer("credit_delta").notNull(),
  creditsAfter:   integer("credits_after").notNull(),
  waypointSymbol: text("waypoint_symbol"),
  recordedAt:     integer("recorded_at").notNull(),
});

/**
 * Probe sentinel assignments.
 *
 * Tracks which SHIP_PROBE is permanently stationed at which MARKETPLACE
 * waypoint for continuous price intelligence. One row per probe; a probe
 * can only cover one market at a time.
 */
export const probeAssignments = sqliteTable("probe_assignments", {
  id:             integer("id").primaryKey({ autoIncrement: true }),
  /** Ship symbol of the assigned probe (e.g. "AGENT-2") */
  probeSymbol:    text("probe_symbol").notNull().unique(),
  /** Waypoint symbol the probe is stationed at (MARKETPLACE) */
  waypointSymbol: text("waypoint_symbol").notNull(),
  /** System the waypoint belongs to (for system-scoped queries) */
  systemSymbol:   text("system_symbol").notNull(),
  /** Unix timestamp ms when assignment was created */
  assignedAt:     integer("assigned_at").notNull(),
});

/**
 * Established star systems.
 *
 * Tracks every system where the automation has (or is in the process of)
 * establishing a fleet presence. Written by the ESTABLISH_SYSTEM task.
 *
 * Status lifecycle:
 *   ESTABLISHING → COMMAND is in-system, buying probes/traders
 *   ESTABLISHED  → probes deployed, traders running; COMMAND has moved on
 *   UNINHABITABLE → no shipyard or no market found after full chart; skipped
 */
export const establishedSystems = sqliteTable("established_systems", {
  /** Star system symbol, e.g. "X1-CD34" */
  systemSymbol:    text("system_symbol").primaryKey(),
  /** ESTABLISHING | ESTABLISHED | UNINHABITABLE */
  status:          text("status").notNull().default("ESTABLISHING"),
  /** Probe count currently deployed in this system */
  probeCount:      integer("probe_count").notNull().default(0),
  /** Trader count currently deployed in this system */
  traderCount:     integer("trader_count").notNull().default(0),
  /** Shipyard waypoint found during exploration (null if not yet discovered) */
  shipyardWaypoint: text("shipyard_waypoint"),
  /** Unix ms when status became ESTABLISHED (null while ESTABLISHING) */
  establishedAt:   integer("established_at"),
  /** Unix ms of the last orchestrator tick that referenced this system */
  lastSeenAt:      integer("last_seen_at").notNull(),
});

/**
 * Persistent contract state — one row per contract we've seen.
 *
 * The status column is the authoritative flag the automation loop consults;
 * `accepted`/`fulfilled` on the API contract mirror `status` but the DB status
 * also encodes REJECTED and EXPIRED which the server does not surface.
 *
 * Sync points (server → this table): startup reconcile, POST /accept response,
 * POST /deliver response, POST /fulfill response, POST /negotiate response,
 * local deadline pass detection. No periodic polling.
 */
export const contractState = sqliteTable("contract_state", {
  /** SpaceTraders contract id (uuid-like string) */
  contractId:         text("contract_id").primaryKey(),
  /** e.g. "COSMIC", "VOID", "GALACTIC" */
  factionSymbol:      text("faction_symbol").notNull(),
  /** PROCUREMENT | TRANSPORT | SHUTTLE (currently only PROCUREMENT is served) */
  type:               text("type").notNull(),
  /** OFFERED | ACCEPTED | FULFILLED | EXPIRED | ABANDONED | REJECTED */
  status:             text("status").notNull(),
  /** Unix ms when accepted; null while OFFERED/REJECTED */
  acceptedAt:         integer("accepted_at"),
  /** Unix ms when fulfilled; null until fulfill call succeeds */
  fulfilledAt:        integer("fulfilled_at"),
  /** Unix ms parsed from terms.deadline — fulfillment hard deadline */
  expiresAt:          integer("expires_at").notNull(),
  /** Unix ms parsed from deadlineToAccept — accept-by deadline for offers */
  deadlineToAcceptAt: integer("deadline_to_accept_at"),
  /** Upfront payment on accept */
  onAcceptedCredits:  integer("on_accepted_credits").notNull(),
  /** Payout on fulfill */
  onFulfilledCredits: integer("on_fulfilled_credits").notNull(),
  /** FULFILL | UPFRONT_ONLY | null (only set once accepted) */
  strategy:           text("strategy"),
  /** Projected net profit at accept time (informational, for post-mortem analysis) */
  projectedNetProfit: integer("projected_net_profit"),
  /** Projected total acquisition cost at accept time */
  projectedCost:      integer("projected_cost"),
  /** Human-readable notes (reject reason, upfront-only rationale, etc.) */
  notes:              text("notes"),
  /** Unix ms of first sighting */
  createdAt:          integer("created_at").notNull(),
  /** Unix ms of last update */
  updatedAt:          integer("updated_at").notNull(),
});

/**
 * Per-term progress for each contract.
 *
 * A single contract can have multiple deliver terms (each with a different
 * tradeSymbol / destinationSymbol). The composite primary key mirrors the
 * server-side identity of a term.
 *
 * `unitsFulfilled` is the last known server value; `unitsInCargo` and
 * `unitsPlanned` are derived per-tick from ships + open tasks and are NOT
 * stored in this table (they live on the in-memory state manager).
 */
export const contractTermState = sqliteTable("contract_term_state", {
  contractId:       text("contract_id").notNull(),
  tradeSymbol:      text("trade_symbol").notNull(),
  destinationSymbol:text("destination_symbol").notNull(),
  unitsRequired:    integer("units_required").notNull(),
  /** Last known unitsFulfilled from server sync */
  unitsFulfilled:   integer("units_fulfilled").notNull().default(0),
  /** Unix ms of last server sync for this term */
  lastSyncedAt:     integer("last_synced_at").notNull(),
});

/**
 * Pending contract API operations queued by the Plan phase and executed by
 * the Execute phase within the same tick.
 *
 * Introduced by the phase-separated tick refactor to split the old Hybrid
 * `evaluateContracts` (which mixed decision + API POST) into a Plan half
 * (`planContractOps` — writes rows here) and an Execute half
 * (`executeContractOps` — reads rows here, performs POST, deletes rows on
 * success). See `.opencode/plans/phase-separated-tick-refactor.md`.
 *
 * Only one intent per contract at a time — a contract must be ACCEPT-ed
 * before it can be FULFILL-ed, so the two never coexist.
 */
export const contractIntents = sqliteTable("contract_intents", {
  /** SpaceTraders contract id — PK ensures at most one pending intent per contract. */
  contractId: text("contract_id").primaryKey(),
  /** "ACCEPT" | "FULFILL" */
  action: text("action").notNull(),
  /** "FULFILL" | "UPFRONT_ONLY" — only meaningful for ACCEPT actions. */
  strategy: text("strategy"),
  /** Informational: projected net profit at decision time (for post-mortem). */
  projectedNetProfit: integer("projected_net_profit"),
  /** Informational: projected acquisition cost at decision time. */
  projectedCost: integer("projected_cost"),
  /** Informational: upfront credits (for UPFRONT_ONLY intents). */
  onAcceptedCredits: integer("on_accepted_credits"),
  /** Informational: fulfill deadline in ms (for UPFRONT_ONLY intents). */
  expiresAt: integer("expires_at"),
  /** Unix ms when the intent was written by the Plan phase. */
  createdAt: integer("created_at").notNull(),
});

