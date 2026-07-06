# Plan: Multi-System Expansion

**Created:** 2026-07-06  
**Status:** Implemented — TypeScript clean ✓

### Implemented
- SHUTTLE count bumped to 3 (fleet-config, purchase settings, purchase.ts)
- `SystemOverrideSettings` section (`lib/settings/sections/system-override.ts`)
- `ExpansionSettings` section (`lib/settings/sections/expansion.ts`)
- Both new sections wired into `AutomationSettings` type + `DEFAULT_SETTINGS` + `mergeWithDefaults`
- `getEffectiveSettings`, `getSystemFleetCap`, `getSystemProbeTarget` helpers
- `SystemTabBar` component — system filter tabs on `/markets` and `/shipyards` pages
- `CHART` + `JUMP` action types added to `FleetActionType`
- `ESTABLISH_SYSTEM` task type added to `FleetTaskType`
- `EstablishSystemTaskMeta` + `EstablishSystemStep` types added to `types.ts`
- `upsertCachedWaypoint` added to `lib/db/waypoints.ts`
- `chartWaypoint` server action in `lib/actions/ships.ts` (persists revealed traits to SQLite)
- Chart-on-arrival integrated into `ACQUIRE_PRICING_DATA` task
- `lib/automation/expansion/jump-helpers.ts` — `findUsableJumpGate`, `checkAntimatterAtGate`, `getJumpGateConnections`
- `lib/automation/expansion/target-scorer.ts` — `scoreConnectedSystems` (scores by waypoint count, gate status, already-established check)
- `lib/automation/expansion/system-viability.ts` — `evaluateSystemViability`, `canStopExploring`, `pickBestShipyard`, `sortByDistance`
- `established_systems` table added to `lib/db/schema.ts`
- `lib/db/established-systems.ts` — full CRUD layer for establishment tracking
- `lib/automation/ship-state-machine/tasks/establish-system.ts` — 13-step state machine
- `tickEstablishSystem` wired into ship state machine dispatcher
- `lib/automation/fleet-orchestrator/expansion-trigger.ts` — `isExpansionReady`, `tryLaunchExpansion`, `getActiveSystems`
- `growthTick` updated: expansion trigger fires after `assignTradeRoutes`
- `deployProbes` updated: iterates all active systems (home + ESTABLISHED)
- `assignTradeRoutes` updated: iterates all active systems, filters by ship's system
- `TRADE` added to `isPreemptableCommandTaskType` so COMMAND can be interrupted for expansion

---

## Background & Clarifications

### Jump Gates Require No Drive Module

Any ship in orbit at a `JUMP_GATE` waypoint can jump — no `MODULE_JUMP_DRIVE` needed.
The `canJump()` check is purely `IN_ORBIT + waypoint.type === "JUMP_GATE"`.
The `MODULE_JUMP_DRIVE` exists but is for direct system-to-system jumps (no gate); that's
a different, more expensive capability. For this plan we exclusively use the jump gate network.

Cost per jump: **1× ANTIMATTER**, auto-purchased from the jump gate's local market at
the market-current price. The market at the gate waypoint must stock ANTIMATTER for the
jump to succeed.

### The COMMAND_FRIGATE Is the Right Expansion Ship

The COMMAND_FRIGATE doesn't need warp or jump drives. It navigates within a system normally,
then jumps through the gate. Warp (requires `MODULE_WARP_DRIVE`) is only needed to reach
systems not connected by any jump gate. SHIP_EXPLORER (which has Warp Drive I built in) is
the fallback for those gaps — but starting-system gates are typically well-connected.

### Waypoint Discovery

All waypoints in a system are always visible (coordinates + type). What's hidden on uncharted
waypoints is their **traits** array — replaced with `[{ symbol: "UNCHARTED" }]`. Charting
permanently reveals traits for everyone and earns credits. No "discovery" scan is needed first.

The `CHART` action:
- No cooldown
- Earns credits (ChartTransaction.totalPrice)
- Requires ship to be at the waypoint
- Must happen before we can know if a waypoint has SHIPYARD or MARKETPLACE

### Jump Gate Construction

Some systems' jump gates may be `isUnderConstruction: true`. Gates under construction
may not appear in the origin gate's `connections[]`, so they'd be unreachable by jump.
We should filter for non-construction gates when selecting targets. Building a gate requires
supplying construction materials (dynamic list from `GET /construction`) — that's a future
concern, not part of this plan.

---

## Part 0 — Bump SHUTTLE Count to 3 (Trivial)

**Files:**
- `lib/automation/fleet-config.ts` — change `SHIP_LIGHT_SHUTTLE` count from `× 2` to `× 3`
- `lib/settings/sections/purchase.ts` — `{ shipType: "SHIP_LIGHT_SHUTTLE", count: 2 }` → `count: 3`
- `lib/automation/fleet-orchestrator/purchase.ts` — `TRADE_MODE_SHUTTLE_TARGET = 2` → `3`

---

## Part 1 — Charting Infrastructure

### New action type

Add `CHART` to `FleetActionType` in `lib/automation/types.ts`.

### Chart integration into ACQUIRE_PRICING_DATA

The simplest integration: when a probe (or COMMAND) arrives at a waypoint with the
`UNCHARTED` trait, execute `POST /my/ships/{shipSymbol}/chart` before scanning the market.
This requires a single code change in the `ACQUIRE_PRICING_DATA` task step that handles
arrival at a waypoint — check `waypoint.traits.some(t => t.symbol === "UNCHARTED")`, chart
if so, then continue with the pricing scan.

This is the "chart on the way" approach — no dedicated charting task needed, and credits
are earned along the way.

### New API action

Add a `chartWaypoint(shipSymbol)` server action in `lib/actions/ships.ts`, wrapping
`POST /my/ships/{shipSymbol}/chart`.

### Logging

Log the `ChartTransaction.totalPrice` (credits earned) when charting succeeds.

---

## Part 2 — Jump Action

### New action type

Add `JUMP` to `FleetActionType` in `lib/automation/types.ts`.

### New server action

Add `jumpShip(shipSymbol, targetWaypointSymbol)` in `lib/actions/ships.ts`, wrapping
`POST /my/ships/{shipSymbol}/jump`.

### Jump gate awareness helper

New helper: `findUsableJumpGate(systemWaypoints, resetDate): Waypoint | null`
- Filters system waypoints to `type === "JUMP_GATE"`
- Excludes gates with `isUnderConstruction: true`
- Returns the first (or best) usable gate

New helper: `getJumpGateConnections(token, gateWaypoint): string[]`
- Wraps existing `getJumpGate()` in `lib/api/queries/jump-gate.ts`
- Returns connected waypoint symbols

### ANTIMATTER check

Before jumping, check if the jump gate's local market stocks ANTIMATTER:
- `getLatestMarketSnapshot(gateWaypoint.symbol, resetDate)`
- If `ANTIMATTER` not found in trade goods, mark gate as "antimatter-unavailable"
- Fallback: COMMAND buys ANTIMATTER from another market and brings it (future enhancement)
- For now: if ANTIMATTER unavailable at gate market, abort and log

---

## Part 3 — Target System Scoring

New function: `scoreConnectedSystems(token, connections[]): ScoredSystem[]`

**Scoring factors (all weighted, configurable):**

| Factor | Signal | Why |
|---|---|---|
| Jump gate active | `!isUnderConstruction` | Gate must be usable for return trip |
| Waypoint count | More waypoints = more markets | Larger economy = more trade routes |
| System type | NEUTRON_STAR, RED_STAR, BLUE_STAR, etc. | Different resource profiles |
| Already established | `establishedSystems` DB table | Don't re-establish existing systems |

The scoring is pragmatic: prefer systems with more waypoints that aren't already established
and whose gate isn't under construction.

**Implementation location:** New file `lib/automation/expansion/target-scorer.ts`

---

## Part 3b — System Viability Check

**Critical gate before committing to establish a system.**

After jumping and charting, before buying anything, COMMAND checks whether the system
is worth establishing:

```
isViableForEstablishment(systemWaypoints):
  hasShipyard  = any charted waypoint has SHIPYARD trait
  hasMarket    = any charted waypoint has MARKETPLACE trait
  return hasShipyard && hasMarket
```

If the system has **no shipyard**: can't buy ships → mark as `UNINHABITABLE`, don't try to
establish it. COMMAND jumps back and scores the next connected system instead.

If the system has **no marketplace**: can't trade → mark as `NO_MARKETS`. Possibly still
worth establishing for mining, but skip if `traderTeamsEnabled: true` is the primary goal.

The viability check MUST happen after charting, because a new system's waypoints start with
`traits: [UNCHARTED]` — you don't know what's there until COMMAND visits and charts.

### Exploration before viability check

Since traits are hidden on arrival, COMMAND must navigate to waypoints and chart them
before knowing if a system is viable. The `CHART_AND_FIND_SHIPYARD` step (Part 4) handles
this opportunistically:

1. Sort all system waypoints by distance from arrival point
2. Navigate to each, charting UNCHARTED ones as visited
3. After each chart, check `isViableForEstablishment(chartedSoFar)`
4. If SHIPYARD + MARKET both found: stop early and proceed to establish
5. If all waypoints charted and viability fails: abort with status `UNINHABITABLE`

**Edge case — system with no waypoints at all:**
Very unlikely but possible for stellar remnants or gravity wells. The viability check
catches this (no shipyard, no market → uninhabitable).

### Per-system overrides applied on establishment

When ESTABLISH_SYSTEM completes, set automatic per-system overrides for secondary systems:

```ts
// Expansion systems default to trade-only, capped fleet size
defaultSecondarySystemOverrides: SystemOverrideSettings = {
  fleetCap: settings.expansion.tradeShipCount + probeCount + 2, // small headroom
  maxTraderShips: settings.expansion.tradeShipCount,
  probeCount: "all",
  purchasePriority: [
    { shipType: "SHIP_PROBE", count: probeCount },
    { shipType: settings.expansion.tradeShipType, count: settings.expansion.tradeShipCount },
  ],
  traderTeamsEnabled: true,
  minerTeamsEnabled: false,   // don't mine in expansion systems unless explicitly enabled
  circuitModeEnabled: null,   // inherit global
}
```

These overrides prevent the home-system miner-first purchase queue from running in
expansion systems, and cap the fleet so credits aren't drained into one system.

**Implementation location:** `lib/automation/expansion/system-viability.ts`

---

## Part 4 — ESTABLISH_SYSTEM Task

### New task type

Add `ESTABLISH_SYSTEM` to `FleetTaskType` in `lib/automation/types.ts`.

### Task metadata

```ts
interface EstablishSystemTaskMeta {
  /** System to establish (resolved before task is created). */
  targetSystem: string;
  /** Current state machine step. */
  step: EstablishSystemStep;
  /** Jump gate in the origin system to use. */
  originGateSymbol?: string;
  /** Jump gate in the destination system (arrival point). */
  destGateSymbol?: string;
  /** Discovered shipyard waypoint in target system. */
  shipyardWaypoint?: string;
  /** Waypoints we've successfully charted this mission. */
  chartedWaypoints?: string[];
  /** Probe symbols purchased in this system. */
  purchasedProbes?: string[];
  /** Trader symbols purchased in this system. */
  purchasedTraders?: string[];
}
```

### State machine steps

```
NAVIGATE_TO_GATE
  → travel to the origin system's usable jump gate

CHECK_ANTIMATTER
  → verify the gate's market has ANTIMATTER
  → if absent: FAIL_ANTIMATTER (aborts with log — future: buy elsewhere first)

ORBIT_GATE
  → ensure IN_ORBIT status at the gate

JUMP
  → execute POST /jump with the best scored target system's gate
  → costs 1× ANTIMATTER auto-purchased
  → ship teleports to dest system gate, status → IN_ORBIT

WAIT_COOLDOWN
  → wait until ship.cooldown.remainingSeconds === 0
  → cooldown ≈ 15 + 0.3 × galacticDistance seconds

CHART_AND_FIND_SHIPYARD
  → paginate through dest system waypoints sorted by distance from current pos
  → for each UNCHARTED waypoint: navigate to it, chart it (reveals traits)
  → stop early once a SHIPYARD trait is found
  → record chartedWaypoints + shipyardWaypoint in task metadata

NAVIGATE_TO_SHIPYARD
  → travel to shipyardWaypoint (using existing route planner)

BUY_PROBES
  → dock at shipyard
  → purchase N probes (settings.expansion.probeCount; default = all market/shipyard waypoints)
  → each probe costs ~small amount; record purchasedProbes[]

DEPLOY_PROBES
  → for each purchased probe: create + assign ACQUIRE_PRICING_DATA task
    (uses existing deployProbes logic, scoped to dest system)

WAIT_FOR_MARKET_COVERAGE
  → wait until all market/shipyard waypoints in dest system have a fresh snapshot
  → probes will chart-on-arrival and scan as they go
  → timeout: ~10 minutes; skip waiting if probes are deployed but slow

BUY_TRADERS
  → purchase settings.expansion.tradeShipCount (default: 3) × settings.expansion.tradeShipType
  → record purchasedTraders[]
  → assigns TRADER role + TRADE tasks (orchestrator handles at next tick)

COMPLETE
  → mark system as ESTABLISHED in DB
  → task returns "complete"
  → COMMAND goes idle → orchestrator checks if more systems need expansion
```

**New file:** `lib/automation/ship-state-machine/tasks/establish-system.ts`

---

## Part 5 — Expansion Trigger in Orchestrator

### New settings section

New file: `lib/settings/sections/expansion.ts`

```ts
interface ExpansionSettings {
  /**
   * Enable the COMMAND expansion mission.
   * When true, COMMAND will leave to establish new systems once the
   * shuttle threshold is met in the home system.
   */
  enabled: boolean;

  /**
   * Number of SHUTTLE-class traders that must be actively running TRADE
   * tasks in the home system before COMMAND is released to expand.
   * Default: 3.
   */
  shuttleThreshold: number;

  /**
   * How many probes to buy in each new system.
   * "all" = one per market/shipyard waypoint (recommended).
   * A number = fixed count regardless of system size.
   * Default: "all".
   */
  probeCount: number | "all";

  /**
   * Number of trade ships to purchase in each new system.
   * Default: 3.
   */
  tradeShipCount: number;

  /**
   * Ship type to purchase as traders in new systems.
   * Default: "SHIP_LIGHT_SHUTTLE".
   */
  tradeShipType: string;
}

export const EXPANSION_DEFAULTS: ExpansionSettings = {
  enabled: false,   // opt-in
  shuttleThreshold: 3,
  probeCount: "all",
  tradeShipCount: 3,
  tradeShipType: "SHIP_LIGHT_SHUTTLE",
};
```

### Trigger condition check

New function in `lib/automation/fleet-orchestrator/expansion-trigger.ts`:

```ts
function isExpansionReady(ctx, ships, automatedSymbols): boolean {
  if (!ctx.settings.expansion.enabled) return false;
  if (commandIsAlreadyExpanding(ships)) return false;  // already has ESTABLISH_SYSTEM task

  const activeShuttleTraders = ships.filter(s =>
    automatedSymbols.has(s.symbol) &&
    s.frame.symbol === "FRAME_SHUTTLE" &&
    getShipRoleRow(s.symbol)?.role === "TRADER" &&
    currentTaskIsActiveTradeTask(s.symbol)
  );

  return activeShuttleTraders.length >= ctx.settings.expansion.shuttleThreshold;
}
```

### Integration point in orchestrator

In `growthTick` (and eventually `matureTick`), after `assignTradeRoutes`:

```ts
if (isExpansionReady(ctx, ships, automatedSymbols)) {
  await tryLaunchExpansion({ ctx, commandShip, ships, automatedSymbols });
}
```

`tryLaunchExpansion`:
1. Score all connected systems from home gate
2. Pick the best unestablished, non-construction target
3. Create an `ESTABLISH_SYSTEM` task with that target
4. Assign it to the COMMAND ship (preempts any TRADE task)

---

## Part 6 — "Keep Expanding" Logic

After `ESTABLISH_SYSTEM` completes (task returns `complete`, COMMAND goes idle):

The orchestrator checks expansion readiness again at each tick. If COMMAND is idle and
`expansion.enabled` is true, it immediately looks for the next unestablished system:

```ts
// In tryLaunchExpansion, after finding target:
if (target === null) {
  logger.info("No more expansion targets reachable by jump — COMMAND returning to trade");
  // COMMAND falls back to TRADE assignment naturally
}
```

COMMAND perpetually expands until:
- No more reachable, unestablished systems exist (falls back to TRADE in current system)
- `expansion.enabled` is set to false
- All connected systems are already established

---

## Part 7 — Multi-System Orchestrator

This is the most significant architectural change. Once multiple systems have probes and
traders, the orchestrator needs per-system logic.

### New DB table: `established_systems`

```sql
CREATE TABLE established_systems (
  system_symbol TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'ESTABLISHING',  -- 'ESTABLISHING' | 'ESTABLISHED'
  probe_count INTEGER NOT NULL DEFAULT 0,
  trader_count INTEGER NOT NULL DEFAULT 0,
  established_at INTEGER,   -- unix ms
  last_seen_at INTEGER      -- unix ms, updated each tick
);
```

### Per-system probe deployment

Current: `deployProbes` is anchored to `commandShip.nav.systemSymbol`.

Change: iterate `established_systems` table for all `ESTABLISHED` systems. For each,
run the probe coverage check and deploy/redeploy missing probes. The probes in those
systems handle their own `ACQUIRE_PRICING_DATA` loops autonomously.

The COMMAND ship's system still gets the primary probe deployment logic.
Other established systems get a "maintenance" probe check — are probes still assigned
and alive? If a probe is missing for a waypoint, flag it (can't buy new ships there
without COMMAND present).

### Per-system trade assignment

Current: `assignTradeRoutes` is anchored to COMMAND's system.

Change: `assignTradeRoutes` iterates all established systems. For each system, it finds
idle trader ships in that system and runs `rankTradeRoutes` scoped to that system's
waypoints and market snapshots. The circuit planner works the same way — just scoped
per-system.

**Key change:** Instead of a single call, `assignTradeRoutes` becomes:

```ts
for (const system of [commandSystem, ...otherEstablishedSystems]) {
  const systemWaypoints = getCachedSystemWaypoints(system, resetDate);
  const idleTradersInSystem = idleTraders.filter(s => s.nav.systemSymbol === system);
  assignTradeRoutesForSystem({ ...params, systemWaypoints, idleTraderShips: idleTradersInSystem });
}
```

### Purchase logic remains COMMAND-anchored

Purchase decisions stay in COMMAND's system. When COMMAND is in a new system during
establishment, `tryPurchaseNextShip` naturally operates in that system. When COMMAND
moves on, that system's expansion purchases are complete.

---

## Implementation Order

| Phase | What | Complexity |
|---|---|---|
| 0 | Bump SHUTTLE count to 3 | Trivial |
| 1a | `chartWaypoint` server action | Low |
| 1b | Chart-on-arrival in ACQUIRE_PRICING_DATA | Low |
| 2a | `jumpShip` server action | Low |
| 2b | `findUsableJumpGate` helper + ANTIMATTER check | Low |
| 3 | Target system scoring (`target-scorer.ts`) | Medium |
| 4a | `EstablishSystemTaskMeta` type | Low |
| 4b | `establish-system.ts` state machine | High |
| 5a | `ExpansionSettings` + defaults | Low |
| 5b | `isExpansionReady` trigger | Low |
| 5c | `tryLaunchExpansion` orchestrator integration | Medium |
| 6 | "Move on" logic after ESTABLISH_SYSTEM completes | Low |
| 7a | `established_systems` DB table | Low |
| 7b | Per-system probe deployment | Medium |
| 7c | Per-system trade assignment | Medium |

---

## Open Questions / Future Work

- **ANTIMATTER not at gate market**: Future enhancement — COMMAND navigates to another
  market in the home system, buys ANTIMATTER, then returns to the gate. The state machine
  step `CHECK_ANTIMATTER` should check cargo first before checking the gate market.

- **Jump gate construction**: If the destination system's gate is under construction, we
  can still jump TO it (if it appears in connections[]) but may not be able to jump back.
  The `WAIT_COOLDOWN` → `CHART_AND_FIND_SHIPYARD` steps would proceed normally. Need to
  track this and plan the return differently.

- **Warp fallback**: If no jump gate connections exist or all connected systems are fully
  established, a `SHIP_EXPLORER` with Warp Drive I would allow reaching disconnected systems.
  This is a follow-on feature — buy EXPLORER, add `WARP` action type, extend the target
  scorer and ESTABLISH_SYSTEM machine to include warp legs.

- **Inter-system trade**: Goods that are cheap in one system and expensive in another.
  Requires COMMAND (or a dedicated trade ship with a warp drive) to physically carry goods
  between systems. Long-term future work — the circuit planner's `TradeLeg[]` structure
  already supports arbitrary waypoints, so a cross-system leg would just need a `JUMP` or
  `WARP` leg type inserted between the buy and sell legs.

- **Jump gate building**: Supplying construction materials to build a new gate in a system
  we've established. Very long-term — requires knowing what materials are needed per gate,
  coordinating supply chains from multiple systems.

- **System health / maintenance without COMMAND**: Once COMMAND leaves, if a probe dies or
  a trader gets stuck, there's no recovery mechanism. A periodic health check for established
  systems would flag issues. Short-term: manual intervention. Long-term: COMMAND returns for
  maintenance or a dedicated "maintenance ship" is added per system.
