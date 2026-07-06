# Probe / Satellite Automation — Codebase Exploration

_Recorded: 2026-07-05_
_Purpose: Full picture of probe/satellite behavior before planning changes_

## Summary

This document captures every key file, function, and line number related to probe automation, the tick loop, settings, rate limiting, and probe-to-waypoint assignment. It is intended as a stable reference for planning a probe scan-interval / cooldown feature.

---

## 1. lib/automation/ Directory Structure

```
lib/automation/
  automation-loop.ts          ← main while(true) loop, 5s tick
  daemon-state.ts             ← globalThis DaemonState (active/paused/error)
  fleet-config.ts             ← compile-time tuning constants (some now shadowed by settings)
  fleet-orchestrator.ts       ← (empty re-export? actual class is in fleet-orchestrator/index.ts)
  logger.ts                   ← createAutomationLogger(scope) → info/warn/error
  market-intelligence.ts      ← sell/buy market lookups, fuel source finding, shipyard finding
  shutdown-hooks.ts           ← SIGINT/SIGTERM → requestStop()
  trade-valuation.ts          ← shouldAcceptContract
  types.ts                    ← ALL shared types (ShipRole, FleetTaskType, TaskMeta shapes, TickContext, etc.)

  fleet-orchestrator/
    index.ts                  ← FleetOrchestrator class: tick(), growthTick(), bootstrapTick()
    contracts.ts              ← evaluateContracts, getContractsSnapshot
    helpers.ts                ← buildSellFailureKey, getSystemFromWaypointSymbol
    maintenance.ts            ← checkMaintenance (fuel/condition thresholds)
    phase.ts                  ← detectPhase → BOOTSTRAP | GROWTH | MATURE
    pricing-route.ts          ← buildPricingDataTargets (nearest-neighbor TSP), partitionPricingRoute
    probe-deployment.ts       ← deployProbesWithWaypoints (main probe assignment logic)
    purchase.ts               ← tryPurchaseNextShip, buildTradeModePreferredShipTypes, findShipyardStationedProbe
    scout-assignment.ts       ← assignScoutFallbackTask (non-probe roving intel)
    state.ts                  ← incrementEvalTickCounter (in-memory counter)
    task-assigners.ts         ← createAndAssign* helpers for all task types
    team-sync.ts              ← syncMinerTeams, syncSiphonTeams
    tick-ships.ts             ← tickShips: loops all ships, calls tickShip()
    trader-assignment.ts      ← assignTradeRoutes
    types.ts                  ← local types (Ship, Waypoint, GamePhase, etc.)
    waypoint-cache.ts         ← prewarmWaypointCaches

  navigation/
    route-planner.ts          ← planSameSystemRoute (multi-leg with fuel stops)
    route-policy.ts           ← decideRouteStep (state machine for route legs)

  ship-state-machine/
    index.ts                  ← tickShip() dispatcher → delegates to tasks/* modules
    types.ts                  ← Ship type alias

    shared/
      api-errors.ts           ← extractApiErrorMeta, failedTick
      contracts.ts            ← getContractById, deliverCargo
      navigation.ts           ← advanceTravelToWaypoint, executeTaskRouteStep, ensureShipStatusAtWaypoint
      refining.ts             ← refine helpers
      route-state.ts          ← updateTaskRouteState, clearTaskRouteStateIfPresent
      timing.ts               ← calcNextTickAt (cooldown + transit window)
      update-tag.ts           ← updateTag('my-ships') etc.
      waypoints.ts            ← getCurrentWaypoint

    tasks/
      acquire-pricing-data.ts ← tickAcquirePricingData (ACQUIRE_PRICING_DATA + legacy SCAN_MARKET)
      deliver-contract.ts
      haul.ts
      jettison.ts
      mine.ts
      purchase.ts
      refuel.ts
      repair.ts
      scrap.ts
      sell.ts
      siphon.ts
      survey.ts
      trade.ts

  tasks/                      ← pure policy decision functions (no API calls)
    deliver-contract-policy.ts
    haul-policy.ts
    mine-policy.ts
    miner-team-policy.ts
    purchase-policy.ts
    refuel-policy.ts
    repair-policy.ts
    scrap-policy.ts
    scan-market-policy.ts     ← decideAcquirePricingDataStep, shouldCompleteAcquirePricingDataSinglePass
    sell-policy.ts
    siphon-policy.ts
    survey-policy.ts
    trade-route-policy.ts
```

---

## 2. Main Tick Loop

**File:** `lib/automation/automation-loop.ts`

- **Started by:** `instrumentation.ts` → `ensureAutomationLoopRunning()` on Node.js runtime startup (guarded by `AUTOMATION_ENABLED=true`)
- **Loop interval:** `TICK_INTERVAL_MS = 5_000` ms between successful ticks (line 52)
- **Error backoff:** `ERROR_BACKOFF_MS = 15_000` ms after a tick error (line 55)
- **Per-tick steps (lines 87–158):**
  1. Check stop flag (`isStopRequested()`) → exit if set
  2. Check pause state (`daemonState.status === "paused"`) → sleep and continue
  3. Read `SPACETRADERS_TOKEN` from env
  4. Fetch server reset date (cached on `globalThis`)
  5. Read settings from SQLite once per tick (`getSettings()`)
  6. Build `TickContext` (`{ token, resetDate, settings, onContractStateChanged }`)
  7. Paginate `GET /my/ships` (20 per page until all fetched)
  8. `new FleetOrchestrator(ctx).tick(ships)` — orchestrates all ship decisions
  9. `recordTickComplete()` → update daemon state
  10. `sleep(TICK_INTERVAL_MS)`

**Key invariant:** The loop never exits due to errors, only via `requestStop()`.

**Per-ship skip logic:** Each ship checks `roleRow.nextTickAt > Date.now()` before ticking (in `tick-ships.ts` line 34). This is the primary cooldown/backoff mechanism — ships set their own `nextTickAt` based on API cooldown or transit arrival time.

---

## 3. Probe/Satellite Automation

### 3a. What is a "probe"?

`lib/ship-capabilities.ts` — `isProbe(ship)` checks `ship.frame.symbol === "FRAME_PROBE"`. Probes have zero fuel capacity (solar-powered), unlimited range, small cargo.

### 3b. Probe deployment — main entry point

**File:** `lib/automation/fleet-orchestrator/probe-deployment.ts`
**Function:** `deployProbesWithWaypoints(params)` — line 87

Called from:
- `FleetOrchestrator.deployProbes()` → `index.ts` line 847
- In `growthTick()` (line 535) and `bootstrapTick()` (line 804)
- **Gated by:** `ctx.settings.fleet.traderTeamsEnabled` (line 848)

**Algorithm:**
1. Filter ships to `SHIP_PROBE` frames in the current system
2. Filter probes to unassigned ones (no `probe_assignments` row AND either idle or running a roving `ACQUIRE_PRICING_DATA` task)
3. Build target list: MARKETPLACE waypoints first, then SHIPYARD-only waypoints
4. Sort by total trade volume (highest first, via `scoreMarketForProbePriority`)
5. Subtract already-covered waypoints (`getAssignedWaypointsInSystem`)
6. For each unassigned probe × uncovered target pair:
   - Write `probe_assignments` row
   - Create `ACQUIRE_PRICING_DATA` task with `route: [single waypoint]`, no `singlePass` → loops forever
   - Assign task and set role to `SCOUT`
7. Excess probes (more probes than targets) → dispatched to nearest shipyard for scrapping

### 3c. Probe assignment DB

**File:** `lib/db/probe-assignments.ts`
**Table:** `probe_assignments` in `lib/db/schema.ts` (lines 262–272)

Columns:
- `probeSymbol` — unique per probe
- `waypointSymbol` — the waypoint the probe is stationed at
- `systemSymbol` — for system-scoped queries
- `assignedAt` — unix ms

Key functions:
- `assignProbeToWaypoint(params)` — line 144: upserts by probe_symbol; guards against assigning two probes to the same waypoint
- `getAssignedWaypointsInSystem(systemSymbol)` → `Set<string>` — line 35
- `getAssignedProbeSymbolsInSystem(systemSymbol)` → `Set<string>` — line 119
- `getCoveredWaypointCountInSystem(systemSymbol)` → `number` — line 105
- `deleteProbeAssignment(probeSymbol)` — line 201: called on SCRAP task complete

### 3d. Probe task execution

**File:** `lib/automation/ship-state-machine/tasks/acquire-pricing-data.ts`
**Function:** `tickAcquirePricingData(params)` — line 28

State machine decision at each tick:
1. Parse `AcquirePricingDataTaskMeta` from task (with legacy `SCAN_MARKET` normalization)
2. Call `decideAcquirePricingDataStep()` from `tasks/scan-market-policy.ts`
3. Cases:
   - `WAIT_IN_TRANSIT` → set `nextTickAt` based on arrival time, return "continue"
   - `SLEEP` → set `nextTickAt = Date.now() + SCOUT_ROUTE_EMPTY_SLEEP_MS` (30s), return "continue"
   - `TRAVEL` → execute route step via `executeTaskRouteStep`, return "continue"
   - `ENSURE_POSTURE` → dock/orbit as needed, return "continue"
   - `ACQUIRE_PRICING_DATA` → call `getMarket(...)` if `hasMarket`, `getLiveShipyard(...)` if `hasShipyard`, advance `routeIndex` in task metadata, return "continue"

**For a sentinel probe (1-waypoint route, no singlePass):** loops forever: travel → dock → scan market/shipyard → advance routeIndex (wraps back to 0) → repeat.

**Policy decider:** `lib/automation/tasks/scan-market-policy.ts`
- `decideAcquirePricingDataStep()` — line 34
- `shouldCompleteAcquirePricingDataSinglePass()` — line 84: only completes when `singlePass=true` AND `nextRouteIndex===0`

### 3e. Probe purchase logic

**File:** `lib/automation/fleet-orchestrator/purchase.ts`
**Function:** `buildTradeModePreferredShipTypes()` — line 725

When `traderTeamsEnabled && !minerTeamsEnabled`:
- Counts target waypoints (MARKETPLACE OR SHIPYARD traits)
- Compares against `getCoveredWaypointCountInSystem`
- If not saturated → preferred types = `[SHIP_PROBE, SHIP_LIGHT_HAULER, fallback]`
- If saturated → preferred types = `[SHIP_LIGHT_HAULER, fallback]`

### 3f. Stationed probe as purchase executor

**File:** `lib/automation/fleet-orchestrator/purchase.ts`
**Function:** `findShipyardStationedProbe()` — line 681

If a probe is already docked/orbiting at the target shipyard and is idle or running `ACQUIRE_PRICING_DATA`, it is given the `PURCHASE` task instead of COMMAND. This keeps COMMAND on TRADE tasks without interruption.

---

## 4. Settings System

### Storage
- **Persistence:** Single JSON blob in `app_meta` table, key = `"automation_settings"`
- **File:** `lib/settings/index.ts`
- **Functions:**
  - `getSettings()` — line 148: synchronous read; merges stored JSON with section defaults; runs migrations
  - `updateSettings(partial)` — line 169: deep-merge onto current; persist
  - `resetSettings()` — line 184: write defaults

### Types

**File:** `lib/settings/types.ts` — `AutomationSettings` interface

Sections:
- `fleet: FleetSettings` — `lib/settings/sections/fleet.ts`
  - `traderTeamsEnabled: boolean` (default `true`)
  - `minerTeamsEnabled: boolean` (default `false`)
  - `siphonTeamsEnabled: boolean` (default `false`)
  - `maxMinerTeams: number | null`, `maxSiphonTeams: number | null`, etc.
  - `producersPerTeamTarget: number` (default `5`)
- `purchase: PurchaseSettings` — `lib/settings/sections/purchase.ts`
  - `priority: PurchaseEntry[]` — ordered purchase queue
  - `haulerTransitionAt: number`, `maturePhaseAt: number`
- `credits: CreditSettings` — `lib/settings/sections/credits.ts`
  - `shipPurchaseCreditFloor: number` (100k)
  - `tradeCreditFloor: number` (10k)
  - `contractProfitMultiplier: number` (1.0)
- `maintenance: MaintenanceSettings` — `lib/settings/sections/maintenance.ts`
  - `fuelLowThreshold: number` (0.2)
  - `conditionLowThreshold: number` (0.5)
  - `minerHandoffThreshold: number` (0.9)
- `trading: TradingSettings` — `lib/settings/sections/trading.ts`
  - `minProfitMarginPercent: number` (20)
  - `maxCapitalPerTrade: number | null`
  - `maxTraderShips: number` (10)
  - `supplementalCargoEnabled: boolean`
  - `maxDetourRatio: number` (0.25)

### Server action layer

**File:** `lib/actions/settings.ts`
- `getSettingsAction()` — read
- `updateSettingsAction(partial)` — deep-merge + `revalidatePath("/")`
- `resetSettingsAction()` — write defaults + `revalidatePath("/")`
- `updatePurchasePriorityAction(priority)` — convenience for purchase priority only

### UI

- **Server component:** `components/dashboard/SettingsData.tsx` — calls `getSettings()`, passes to form
- **Client component:** `components/dashboard/SettingsForm.tsx` — 5 `SectionCard` sections with per-section save buttons and dirty tracking
- **Panel wrapper:** `components/dashboard/SettingsPanel.tsx` — Suspense + PanelErrorBoundary

### Tick wiring

`automation-loop.ts` line 115: `const settings = getSettings();` — reads once per tick, passed as `ctx.settings` throughout all orchestrator and state-machine calls. Changes take effect on the very next tick.

---

## 5. Rate Limiting

**File:** `lib/api/rate-limit.ts` (referenced in progress.md step 8, path inferred)

Architecture (from progress.md):
- **Proactive queue:** global promise chain on `globalThis._apiRequestChain`; serializes all outgoing API calls at ≤1.5 req/sec (667ms between dispatches); configurable via `SPACETRADERS_RATE_LIMIT_RPS` env
- **Reactive retry:** on 429, retries up to 3 times; waits `retryAfter` from response body (min 100ms + 50ms buffer)
- **Wired into:** `lib/api/client.ts` via `fetch: retryingFetch` on `createClient` — covers all queries and server actions automatically

**Task failure backoff** (separate from API rate limiting):

**File:** `lib/db/fleet.ts` — `recordShipTaskFailure()` line 360
- Exponential backoff per-ship per-failure-key: `base * 2^(failureCount-1)`, capped at max
- Base: `TASK_FAILURE_BACKOFF_BASE_MS = 30_000` ms (`fleet-config.ts` line 136)
- Max: `TASK_FAILURE_BACKOFF_MAX_MS = 10 * 60 * 1000` ms (`fleet-config.ts` line 141)
- Checked in `tick-ships.ts` via `isShipTaskInBackoff()`
- TTL: `TASK_FAILURE_TTL_MS = 6 * 60 * 60 * 1000` ms — auto-cleared on read if stale

**Per-ship tick scheduling:**

**File:** `lib/automation/ship-state-machine/shared/timing.ts`
- `calcNextTickAt(ship)` — line 5: returns `cooldownMs > 0 ? Date.now() + cooldownMs : 0`
- For IN_TRANSIT: `max(Date.now() + cooldown, arrivalTime + 500)`

**File:** `lib/db/fleet.ts` — `updateNextTickAt(shipSymbol, nextTickAt)` line 321
- `tick-ships.ts` line 34: `if (roleRow.nextTickAt > Date.now()) continue;` — skips ships not yet due

**Constant: SCOUT_ROUTE_EMPTY_SLEEP_MS:**
`fleet-config.ts` line 95: `30_000` ms — sleep when a scout has an empty route (no waypoints in system yet)

---

## 6. How Probes Are Assigned

End-to-end flow:

```
automation-loop.ts
  └─ FleetOrchestrator.tick(ships)
       └─ growthTick() / bootstrapTick()
            └─ deployProbes(ships)                              [index.ts:847]
                 └─ if (!traderTeamsEnabled) return            [index.ts:848]
                 └─ deployProbesWithWaypoints(...)             [probe-deployment.ts:87]
                      1. probesInSystem = ships.filter(isProbe && sameSystem)
                      2. assignedProbeSymbols = getAssignedProbeSymbolsInSystem(systemSymbol)
                      3. unassignedProbes = filter out already-assigned + skip those with
                         non-ACQUIRE_PRICING_DATA tasks
                      4. marketWaypoints = waypoints with MARKETPLACE trait
                      5. shipyardOnlyWaypoints = SHIPYARD but not MARKETPLACE
                      6. allProbeTargets = [...marketWaypoints, ...shipyardOnlyWaypoints]
                      7. assignedWaypoints = getAssignedWaypointsInSystem(systemSymbol)
                      8. uncoveredTargets = filter + sort by trade volume desc
                      9. for each (unassignedProbe, uncoveredTarget) pair:
                           a. If probe had a roving ACQUIRE_PRICING_DATA task → failFleetTask
                           b. assignProbeToWaypoint(probe, waypoint, system)
                           c. createFleetTask ACQUIRE_PRICING_DATA {
                                route: [{ waypointSymbol, hasMarket, hasShipyard }],
                                routeIndex: 0
                                // NO singlePass → loops forever
                              }
                           d. assignFleetTask(taskId, probe.symbol)
                           e. upsertShipRole(probe, { role: "SCOUT", currentTaskId: taskId })
                     10. Excess probes → dispatchExcessProbesScrapping → SCRAP task to nearest shipyard
```

**Coverage check:** A waypoint is "covered" if it has a row in `probe_assignments`. There is currently NO staleness check — once a probe is assigned it stays forever (no re-assignment due to stale data). The comment in `probe-deployment.ts` line 62–64 explicitly notes this as "intentionally omitted" and deferred.

---

## 7. Gaps / What Does Not Currently Exist

- **No scan interval / cooldown settings:** There is no `settings.trading.probeScanIntervalMs` or similar. The sentinel loop just rescans as fast as the ship can travel + dock + call the market API.
- **No per-waypoint scan freshness check:** The orchestrator does not check how old the last market snapshot is before deciding whether a probe needs to rescan. A probe at a single-waypoint route will scan every time it completes a loop (travel → dock → scan → advance → repeat immediately).
- **No stale probe reassignment:** If a probe's assigned waypoint is deleted or has no more market activity, the probe stays there indefinitely. The orchestrator comment acknowledges this.
- **No probe scan interval exposed in settings:** Adding `probeScanIntervalMs` to `TradingSettings` would be a clean extension point.

---

## 8. Key Constants Summary

| Constant | Value | Location |
|---|---|---|
| TICK_INTERVAL_MS | 5,000 ms | automation-loop.ts:52 |
| ERROR_BACKOFF_MS | 15,000 ms | automation-loop.ts:55 |
| SCOUT_ROUTE_EMPTY_SLEEP_MS | 30,000 ms | fleet-config.ts:95 |
| TASK_FAILURE_BACKOFF_BASE_MS | 30,000 ms | fleet-config.ts:136 |
| TASK_FAILURE_BACKOFF_MAX_MS | 600,000 ms | fleet-config.ts:141 |
| TASK_FAILURE_TTL_MS | 21,600,000 ms | fleet-config.ts:149 |
| IDLE_ESCALATE_TICKS | 3 | fleet-config.ts:122 |
| IDLE_ESCALATE_TICKS_SPECIALIZED | 12 | fleet-config.ts:128 |
| CONTRACT_EVAL_INTERVAL | 20 ticks | fleet-orchestrator/index.ts:130 |

