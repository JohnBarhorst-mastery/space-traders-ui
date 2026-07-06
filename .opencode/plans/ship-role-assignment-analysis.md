# Ship Role Assignment & Expansion — Codebase Analysis

> Created: 2026-07-06. Reference exploration for ship roles, expansion mode, and fleet-full logic.

---

## 1. Ship Role Enum

Defined in `lib/automation/types.ts` lines 18–26:

```ts
type ShipRole = "COMMAND" | "MINER" | "SIPHONER" | "HAULER" | "SURVEYOR" | "IDLE" | "SCOUT" | "TRADER"
```

There is **no EXPLORE role**. Exploration is a task type (`ESTABLISH_SYSTEM`), not a role.

---

## 2. Where Roles Are Assigned

Role assignment is **not one-time initialization** — it re-evaluates every tick. It happens in multiple places:

| Role | Where set | File / Line |
|---|---|---|
| COMMAND | `electCommandShip()` | `fleet-orchestrator/index.ts:167–184` — runs every tick |
| TRADER | `assignTradeRoutes()` | `fleet-orchestrator/trader-assignment.ts:221` — when TRADE task created |
| MINER | `createAndAssignMineTask()` | `fleet-orchestrator/task-assigners.ts:308` — when MINE task created |
| SIPHONER | `createAndAssignSiphonTask()` | `task-assigners.ts:423` |
| HAULER | `createAndAssignSellTask()` / HAUL | `task-assigners.ts:595`, `index.ts:767` |
| SCOUT | probe deployment / SCRAP task | `establish-system.ts:565`, `task-assigners.ts:665` |
| IDLE | default for new ships; set when no task found | `ensureShipRoleDefaults()` + various fallback paths |

**COMMAND stickiness guard** (`index.ts` lines 159–165):
```ts
private getRoleForAssignment(shipSymbol: string, fallbackRole: ShipRole): ShipRole {
  const currentRole = getShipRoleRow(shipSymbol)?.role;
  return currentRole === "COMMAND" ? "COMMAND" : fallbackRole;
}
```
Any task assignment to a COMMAND ship keeps `role: "COMMAND"` — no task can change this.

**Tick order** (GROWTH phase — `growthTick()` in `index.ts`):
1. `ensureShipRoleDefaults()` — create IDLE rows for new ships
2. `electCommandShip()` — confirm/elect COMMAND
3. `syncMinerTeams()` / `syncSiphonTeams()` — assign ships to teams (membership, not role column directly)
4. `detectPhase()` — count MINER/SIPHONER role ships
5. `checkMaintenance()` — preempt for refuel/repair
6. `tickShips()` — advance tasks, complete/fail them
7. `tryPurchaseNextShip()` — assign PURCHASE task to COMMAND/probe
8. `deployProbes()` — station probes at markets
9. `assignIdleShips()` — assign tasks to ships where `currentTaskId == null`
10. `coordinateHaulers()` — assign HAUL tasks to idle haulers
11. `assignTradeRoutes()` — assign TRADE tasks to idle trader-eligible ships
12. `isExpansionReady()` + `tryLaunchExpansion()` — maybe send COMMAND on expansion

**Only ships with `currentTaskId == null` get new roles assigned** (steps 9–11). Busy ships keep their current task and role.

---

## 3. Expansion Mode

### Setting
`lib/settings/sections/expansion.ts`:
- `expansion.enabled` — master switch, **default: false** (opt-in)
- `expansion.shuttleThreshold` — number of FRAME_SHUTTLE ships with active TRADE tasks required, default: 3
- `expansion.tradeShipCount` — traders to buy in each new system, default: 3
- `expansion.coverageTimeoutMinutes` — wait timeout for probe coverage, default: 20

Settings are **re-read from SQLite on every tick** (`automation-loop.ts:115`). Toggling `expansion.enabled` takes effect on the very next tick — no restart needed.

### Readiness check
`expansion-trigger.ts:isExpansionReady()` (lines 59–84):
1. `if (!ctx.settings.expansion.enabled) return false` — master switch
2. `if (commandIsAlreadyExpanding(...)) return false` — COMMAND already on ESTABLISH_SYSTEM task
3. Count SHUTTLE-frame ships with `role === "TRADER"` AND active TRADE task
4. `return activeShuttleTraders >= threshold`

**Only runs in `growthTick()`, not `bootstrapTick()`** — fleet must reach GROWTH phase (≥ `haulerTransitionAt` dedicated producers, default 5).

### Preemption logic
`tryLaunchExpansion()` (`expansion-trigger.ts:95–185`):
- If COMMAND has `currentTaskId != null` AND `currentTask.type !== "TRADE"` → blocks (won't preempt non-TRADE tasks)
- If COMMAND has a TRADE task → preempts it (TRADE is the only task expansion will preempt)
- Creates `ESTABLISH_SYSTEM` task, assigns to COMMAND, keeps `role: "COMMAND"`

### What COMMAND does during expansion
Full state machine in `ship-state-machine/tasks/establish-system.ts`:
- `NAVIGATE_TO_GATE → CHECK_ANTIMATTER → ORBIT_GATE → JUMP → WAIT_COOLDOWN`
- `→ FETCH_WAYPOINTS → EXPLORE_AND_CHART → NAVIGATE_TO_SHIPYARD`
- `→ BUY_PROBES → DEPLOY_PROBES → WAIT_FOR_COVERAGE`
- `→ BUY_TRADERS → COMPLETE`
- On `COMPLETE`: marks system ESTABLISHED, sets per-system overrides, writes `fleetCap: traderCount + probeCount + 2`

---

## 4. COMMAND Task Priority (EXPLORE vs TRADE)

There is no "EXPLORE role" — it's really a question of which task COMMAND holds:

| Priority | Task | Condition | Preempts |
|---|---|---|---|
| 1 | PURCHASE | ship at shipyard needs buying | HAUL, TRADE, ACQUIRE_PRICING_DATA, SCAN_MARKET |
| 2 | ESTABLISH_SYSTEM | expansion enabled + shuttle threshold + GROWTH phase | TRADE only |
| 3 | ACQUIRE_PRICING_DATA | no probe covers a shipyard, no purchase target known | finite single-pass |
| 4 | TRADE | fallback for any idle trader-eligible ship | (assigned when nothing else) |

COMMAND gets TRADE as its perpetual fallback when not occupied with higher-priority work.

---

## 5. "Fleet Full" Detection

There are three independent mechanisms:

### a) Trader cap (trade mode only)
`purchase.ts` lines 521–553:
- Active when `traderTeamsEnabled && !minerTeamsEnabled`
- Counts trader-eligible ships in the system (excluding COMMAND) vs `effectiveSettings.trading.maxTraderShips`
- When at cap: only probe purchases allowed

### b) Miner/Siphon team saturation
`purchase.ts` lines 469–495, `summarizeTeamExpansionStatus()`:
- `saturated: maxTeams > 0 ? teamCount >= maxTeams : true`
- When both MINER and SIPHON are saturated/disabled, `chooseNextExpansionTeamType()` returns null
- Falls back to `[fallbackShipType]` (the purchase priority list index)

### c) System fleet cap (DEFINED BUT NOT ENFORCED — GAP)
`settings/sections/system-override.ts:155–160`, `getSystemFleetCap()`:
- `fleetCap` is written to system overrides during ESTABLISH_SYSTEM COMPLETE (`establish-system.ts:699`): `fleetCap: traderCount + probeCount + 2`
- `getSystemFleetCap()` is **exported from settings/index.ts but never called** in `purchase.ts` or any purchase logic
- The `fleetCap` is orphaned: defined, set, but not enforced

---

## 6. DB Schema

### `ship_roles` table (`lib/db/schema.ts` lines 216–231)
```
shipSymbol     TEXT PK
role           TEXT  (IDLE default)
currentTaskId  INTEGER  (FK to fleet_tasks, null = idle)
automationEnabled INTEGER  (0|1)
updatedAt      INTEGER
nextTickAt     INTEGER
idleTicks      INTEGER
idleReason     TEXT
idleSince      INTEGER
lastFailureKey TEXT
lastFailureMessage TEXT
failureCount   INTEGER
lastFailureAt  INTEGER
failureBackoffUntil INTEGER
```

### `fleet_tasks` table (`lib/db/schema.ts` lines 199–208)
```
id           INTEGER PK autoincrement
type         TEXT  (FleetTaskType)
status       TEXT  (PENDING → ASSIGNED → IN_PROGRESS → COMPLETE/FAILED)
shipSymbol   TEXT  (assigned ship, null when PENDING)
priority     INTEGER
metadata     TEXT  (JSON FleetTaskMeta blob)
createdAt    INTEGER
updatedAt    INTEGER
```

### Supporting tables
- `fleet_teams` — miner/siphon team groupings (systemSymbol, baseMarketWaypoint, primaryMiningWaypoint)
- `fleet_team_members` — ship-to-team assignments (memberRole: COMMAND/MINER/HAULER/SCOUT)
- `established_systems` — tracks ESTABLISHING/ESTABLISHED/UNINHABITABLE status for secondary systems
- `probe_assignments` — which probe is stationed at which waypoint

---

## 7. Role Re-evaluation Gaps

### Gap 1: Enabling expansion after fleet creation works — but has phase/threshold requirements
- Settings re-read every tick → enabling `expansion.enabled` takes effect immediately next tick
- **BUT**: expansion only triggers in GROWTH phase (not BOOTSTRAP)
- **AND**: expansion requires `shuttleThreshold` SHUTTLE-frame ships actively trading
- If the fleet was mining-focused and has no SHIP_LIGHT_SHUTTLE ships, the threshold can never be met

### Gap 2: Shuttle threshold only counts FRAME_SHUTTLE ships
`expansion-trigger.ts:73`: `if (ship.frame.symbol !== "FRAME_SHUTTLE") continue`
- Only SHIP_LIGHT_SHUTTLE ships count (FRAME_SHUTTLE frame)
- SHIP_LIGHT_HAULER traders, COMMAND ship, etc. do NOT count toward threshold
- Fleet built without SHUTTLEs → expansion threshold never met regardless of actual trading

### Gap 3: `fleetCap` written but never read in purchase logic
- ESTABLISH_SYSTEM COMPLETE writes `fleetCap: traderCount + probeCount + 2` to system overrides
- `getSystemFleetCap()` is exported but never called anywhere in `lib/automation/`
- Secondary systems have no purchase cap enforced beyond `maxTraderShips`

### Gap 4: No mechanism to re-evaluate roles for ships with active tasks
- `assignIdleShips()`, `assignTradeRoutes()`, `syncMinerTeams()` only process ships with `currentTaskId == null`
- If you toggle `minerTeamsEnabled: false` while ships are actively mining, those ships finish their current MINE tasks before they can be reassigned
- There is no "flush all tasks and re-evaluate" for existing ships when settings change

### Gap 5: COMMAND preemption for expansion only works from TRADE task
- `tryLaunchExpansion()` only proceeds if COMMAND is idle OR on a TRADE task
- If COMMAND is on a PURCHASE task, the expansion trigger fires but bails out silently
- COMMAND will pick up TRADE again after PURCHASE completes, and expansion will trigger the following tick

---

## 8. Key File Quick Reference

| Concern | File | Key Lines |
|---|---|---|
| ShipRole type | `lib/automation/types.ts` | 18–26 |
| ShipRoleRow type | `lib/automation/types.ts` | 530–563 |
| DB schema (ship_roles) | `lib/db/schema.ts` | 216–231 |
| DB schema (fleet_tasks) | `lib/db/schema.ts` | 199–208 |
| COMMAND election | `fleet-orchestrator/index.ts` | 167–184 |
| COMMAND role guard | `fleet-orchestrator/index.ts` | 159–165 |
| Tick order (GROWTH) | `fleet-orchestrator/index.ts` | 527–565 |
| Idle ship assignment | `fleet-orchestrator/index.ts` | 1021–1322 |
| Task→role assignment | `fleet-orchestrator/task-assigners.ts` | throughout |
| Expansion settings | `lib/settings/sections/expansion.ts` | 9–71 |
| Expansion readiness | `fleet-orchestrator/expansion-trigger.ts` | 59–84 |
| Expansion launch | `fleet-orchestrator/expansion-trigger.ts` | 95–185 |
| ESTABLISH_SYSTEM machine | `ship-state-machine/tasks/establish-system.ts` | throughout |
| Fleet-full (traders) | `fleet-orchestrator/purchase.ts` | 521–553 |
| Fleet-full (teams) | `fleet-orchestrator/purchase.ts` | 151–200 |
| fleetCap (written, unread) | `establish-system.ts:699`, `system-override.ts:155` | |
| Settings re-read per tick | `lib/automation/automation-loop.ts` | 115 |
| Phase detection | `fleet-orchestrator/phase.ts` | 6–29 |
| COMMAND task priority | `fleet-orchestrator/purchase.ts` | 112–119 |
