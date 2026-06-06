# Fleet Orchestration Plan — STATUS: ALL 10 TASKS COMPLETE

> **Last updated**: All tasks 0–10 implemented and passing `tsc --noEmit`.

## Strategy

- **Credits-first**: rank goods by estimated `credits/hour`, mine/sell the highest value.
- **Contract opportunism**: accept contracts when the payout exceeds free-market value of the required goods.
- **Server-side automation**: the loop runs inside the Next.js process via `instrumentation.ts`. It starts when the server starts and keeps running regardless of browser state.
- **Dynamic ship assignment**: the fleet orchestrator reads capabilities from the live ship data each tick and assigns roles accordingly.

---

## Architecture Summary

```
instrumentation.ts (Node.js startup)
  └─ automation-loop.ts  ─── tick every 5 s ───► FleetOrchestrator.tick()
                                                       │
                              ┌────────────────────────┼─────────────────────────┐
                         assign tasks            tick each ship           check maintenance
                              │                        │                         │
                       fleet_tasks (SQLite)    ShipStateMachine.tick()    refuel / repair tasks
                              │                        │
                       ship_roles (SQLite)      createApiClient()  ──► SpaceTraders API
                                                       │                 (shared globalThis rate-limit queue)
                                                 revalidateTag()   ──► Next.js 'use cache' invalidated
                                                                        (UI sees fresh data on router.refresh)
```

### Critical constraints

- **Do not import from `lib/actions/*.ts`** in the automation layer. Those files are tagged `"use server"` for client-side RPC. The automation layer should call `createApiClient()` directly.
- **`revalidateTag` works outside request context** in Next.js 14+. Call it after any mutation to keep the UI cache fresh.
- **Rate limit is shared automatically**. The background loop uses `createApiClient()` → `retryingFetch()` → `globalThis._apiRequestChain`. UI server actions use the same chain. No special handling needed.
- **Fetch all ships in one call per tick** (`GET /my/ships`) rather than per-ship GETs, to conserve the rate budget.
- **State machine is stateless**: each `tick()` derives what action to take from live ship state + task metadata. No sub-state needs to be persisted between ticks.

---

## Dependency Map

```
Task 0 — Types
  ├── Task 1 — DB Schema & CRUD
  │     ├── Task 2 — Ship State Machine
  │     ├── Task 3 — Market Intelligence
  │     ├── Task 5 — Server Actions (automation control)
  │     └── Task 6 — Status API Route
  │
  ├── Task 4 — Daemon State  ─────────────────┐
  │                                            │
  Task 2 + Task 3 + Task 1 ──► Task 7 — Fleet Orchestrator
                                               │
                              Task 4 + Task 7 ─► Task 8 — Automation Loop
                                                            │
                                                     Task 9 — instrumentation.ts
                                                            │
                                           Task 5 + Task 6 + Task 9 ──► Task 10 — Fleet UI
```

### Parallel opportunities

| Phase | Tasks that can run simultaneously |
|-------|----------------------------------|
| Phase 1 | Task 0 only (unblocks everything) |
| Phase 2 | Tasks 1 and 4 in parallel |
| Phase 3 | Tasks 2, 3, 5, 6 all in parallel (all unblock after Task 1) |
| Phase 4 | Task 7 (needs 1+2+3) and Task 8 (needs 4+7, so sequential after 7) |
| Phase 5 | Task 9 (needs 8); Tasks 5+6+9 unlock Task 10 |

---

## Tasks

---

### Task 0 — Define Automation Types

**Creates:** `lib/automation/types.ts`  
**Depends on:** nothing  
**Enables:** every other task

This is the shared contract for the entire automation layer. All other tasks implement against these interfaces.

#### Types to define

```ts
// ─── Ship roles ───────────────────────────────────────────────────────────────
export type ShipRole = 'MINER' | 'HAULER' | 'SURVEYOR' | 'IDLE';

// ─── Task system ──────────────────────────────────────────────────────────────
export type FleetTaskType =
  | 'MINE'             // mine a specific good (or best available) at a target waypoint
  | 'SELL'             // sell cargo at a target market
  | 'DELIVER_CONTRACT' // deliver goods to a contract destination
  | 'REFUEL'           // navigate to nearest fuel source and refuel
  | 'REPAIR';          // navigate to nearest shipyard and repair

export type FleetTaskStatus =
  | 'PENDING'      // created, not yet assigned to a ship
  | 'ASSIGNED'     // ship assigned, not yet executing
  | 'IN_PROGRESS'  // ship is actively working this task
  | 'COMPLETE'     // task finished successfully
  | 'FAILED';      // task could not be completed (surfaced to UI)

// ─── Task metadata shapes (stored as JSON in fleet_tasks.metadata) ────────────
export interface MineTaskMeta {
  targetWaypoint: string;   // waypoint symbol to mine at
  depositSymbol?: string;   // specific good to accumulate; undefined = best available
  contractId?: string;      // if set, stop when contract term is satisfied
  deliverWaypoint?: string; // if set, deliver here after cargo is full
}

export interface SellTaskMeta {
  targetMarket: string;     // waypoint symbol of the market
  tradeSymbols?: string[];  // specific goods to sell; undefined = sell all
}

export interface DeliverContractMeta {
  contractId: string;
  tradeSymbol: string;
  destinationWaypoint: string;
  requiredUnits: number;    // snapshot at task creation; re-checked live
}

export interface RefuelTaskMeta {
  targetWaypoint: string;   // nearest fuel source (computed at task creation)
}

export interface RepairTaskMeta {
  targetWaypoint: string;   // nearest shipyard (computed at task creation)
}

export type FleetTaskMeta =
  | MineTaskMeta
  | SellTaskMeta
  | DeliverContractMeta
  | RefuelTaskMeta
  | RepairTaskMeta;

// ─── DB row shape (mirrors the Drizzle inferred type) ─────────────────────────
export interface FleetTask {
  id: number;
  type: FleetTaskType;
  status: FleetTaskStatus;
  shipSymbol: string | null;
  priority: number;
  metadata: string; // JSON-serialized FleetTaskMeta
  createdAt: number;
  updatedAt: number;
}

export interface ShipRole {
  shipSymbol: string;
  role: ShipRole;
  currentTaskId: number | null;
  automationEnabled: boolean; // 0 | 1 stored as integer
  updatedAt: number;
}

// ─── Orchestrator context (passed into each tick) ─────────────────────────────
export interface TickContext {
  token: string;
  resetDate: Date;
}

// ─── Daemon state ─────────────────────────────────────────────────────────────
export type DaemonStatus = 'running' | 'stopped' | 'error';

export interface DaemonState {
  status: DaemonStatus;
  lastTickAt: Date | null;
  tickCount: number;
  recentErrors: string[];  // last N error messages
}
```

---

### Task 1 — DB Schema & CRUD

**Creates:** `lib/db/fleet.ts`  
**Modifies:** `lib/db/schema.ts`, `lib/db/client.ts`  
**Depends on:** Task 0  
**Enables:** Tasks 2, 3, 5, 6

#### Schema additions (`lib/db/schema.ts`)

Two new Drizzle table definitions:

```ts
// Fleet tasks — units of work to be performed by ships
export const fleetTasks = sqliteTable('fleet_tasks', {
  id:         integer('id').primaryKey({ autoIncrement: true }),
  type:       text('type').notNull(),
  status:     text('status').notNull().default('PENDING'),
  shipSymbol: text('ship_symbol'),
  priority:   integer('priority').notNull().default(0),
  metadata:   text('metadata').notNull().default('{}'),
  createdAt:  integer('created_at').notNull(),
  updatedAt:  integer('updated_at').notNull(),
});

// Per-ship automation config
export const shipRoles = sqliteTable('ship_roles', {
  shipSymbol:        text('ship_symbol').primaryKey(),
  role:              text('role').notNull().default('IDLE'),
  currentTaskId:     integer('current_task_id'),
  automationEnabled: integer('automation_enabled').notNull().default(0),
  updatedAt:         integer('updated_at').notNull(),
});
```

#### DB startup block (`lib/db/client.ts`)

Append two `CREATE TABLE IF NOT EXISTS` blocks to the existing `sqlite.exec(...)` call. Follow the exact same pattern as existing tables.

#### CRUD helpers (`lib/db/fleet.ts`)

These are synchronous `better-sqlite3` helpers, following the pattern of `lib/db/mining-jobs.ts`:

```ts
// fleet_tasks
export function createFleetTask(params: {
  type: FleetTaskType;
  metadata: FleetTaskMeta;
  priority?: number;
}): FleetTask

export function getFleetTask(id: number): FleetTask | undefined

export function getFleetTasksForShip(shipSymbol: string, status?: FleetTaskStatus): FleetTask[]

export function getPendingFleetTasks(): FleetTask[]

export function updateFleetTaskStatus(id: number, status: FleetTaskStatus): void

export function assignFleetTask(id: number, shipSymbol: string): void

export function completeFleetTask(id: number): void

export function failFleetTask(id: number): void

// ship_roles
export function getShipRoleRow(shipSymbol: string): ShipRoleRow | undefined

export function upsertShipRole(shipSymbol: string, updates: Partial<{
  role: ShipRole;
  currentTaskId: number | null;
  automationEnabled: boolean;
}>): void

export function getAutomatedShips(): string[]

export function enableAutomation(shipSymbol: string): void

export function disableAutomation(shipSymbol: string): void

export function setShipCurrentTask(shipSymbol: string, taskId: number | null): void
```

**Note:** All helpers use `import "server-only"` at the top like the existing DB modules.

---

### Task 2 — Ship State Machine

**Creates:** `lib/automation/ship-state-machine.ts`  
**Depends on:** Task 0, Task 1 (for updating task status in DB)  
**Enables:** Task 7

This module executes ONE action per ship per tick. It is stateless — it derives what to do from the live ship data and the current task metadata.

#### Key design

```ts
import "server-only";

type Ship = components["schemas"]["Ship"];

/**
 * Execute one tick for a ship.
 *
 * Reads ship's current nav status, cargo, fuel, and task metadata,
 * then performs at most ONE API action and returns.
 * The loop calls this again on the next tick.
 *
 * Returns 'complete' when the task is finished, 'failed' on unrecoverable
 * error, or 'continue' to indicate work is ongoing.
 */
export async function tickShip(
  ship: Ship,
  task: FleetTask,
  ctx: TickContext
): Promise<'continue' | 'complete' | 'failed'>
```

#### Tick logic per task type

**MINE task (`MineTaskMeta`)**
```
if ship.nav.status === IN_TRANSIT → return 'continue' (wait for arrival)
if fuelFraction < 0.15 → return 'failed' with message (orchestrator creates REFUEL task)
if ship not at targetWaypoint:
  if DOCKED → orbitShip()
  else → navigateShip(targetWaypoint)
  return 'continue'
if DOCKED → orbitShip(); return 'continue'
// now IN_ORBIT at target
if cooldown > 0 → return 'continue' (wait; loop will tick again)
if cargo full OR contract term met:
  if deliverWaypoint is set → update task type to DELIVER_CONTRACT; return 'continue'
  else → return 'complete' (task done; orchestrator will create SELL task with cargo inventory)
if bestSurvey exists for depositSymbol → extractWithSurvey()
else if canSurvey → createSurvey()
else → extractResources()
return 'continue'
```

**SELL task (`SellTaskMeta`)**
```
if ship not at targetMarket:
  orbit if DOCKED → navigate
  return 'continue'
if IN_ORBIT at market → dockShip(); return 'continue'
// DOCKED at market
sell all matching cargo (tradeSymbols, or all if undefined)
if all sold → return 'complete'
return 'continue'
```

**DELIVER_CONTRACT task**
```
if ship not at destinationWaypoint:
  orbit if DOCKED → navigate
  return 'continue'
if IN_ORBIT → dockShip(); return 'continue'
// DOCKED at destination
deliverCargo(contractId, tradeSymbol, units)
if contract term fulfilled → return 'complete'
else → return 'continue' (need more goods; orchestrator assigns new MINE task)
```

**REFUEL / REPAIR tasks**
```
navigate to targetWaypoint → dock → refuel/repair
return 'complete' when done
```

#### API operations (NO "use server")

This file must NOT import from `lib/actions/*.ts`. Instead, call the API client directly:

```ts
// Example pattern for each operation:
async function orbitShip(token: string, shipSymbol: string): Promise<void> {
  const client = createApiClient(token);
  const { error } = await client.POST('/my/ships/{shipSymbol}/orbit', {
    params: { path: { shipSymbol } }
  });
  if (error) throw new Error(formatApiError(error));
  revalidateTag('my-ships');
}
```

All operations (`orbitShip`, `dockShip`, `navigateShip`, `extractResources`, `extractResourcesWithSurvey`, `createSurvey`, `sellCargo`, `deliverCargo`, `refuelShip`, `repairShip`) follow this same pattern. Each calls `revalidateTag('my-ships')` (and `revalidateTag('my-contracts')` for deliver/fulfill) after success.

Import `revalidateTag` from `next/cache` — it works outside request context.

---

### Task 3 — Market Intelligence

**Creates:** `lib/automation/market-intelligence.ts`, `lib/automation/trade-valuation.ts`  
**Depends on:** Task 0  
**Enables:** Task 7

Uses the existing `market_snapshots` SQLite table and `lib/routing.ts`.

#### `lib/automation/market-intelligence.ts`

```ts
import "server-only";

/**
 * Find the best market to sell a given good, reachable by the specified ship.
 * Uses SQLite market snapshots — no live API calls.
 *
 * Returns markets ranked by (sellPrice * tradeVolume) / estimatedTravelSecs.
 * Only markets with a post-reset snapshot are considered.
 */
export async function getBestSellMarket(
  token: string,
  tradeSymbol: string,
  ship: Ship,
  resetDate: Date
): Promise<{ waypointSymbol: string; sellPrice: number; route: RouteResult } | null>

/**
 * Return all waypoints in the system that can supply fuel, using only
 * SQLite data (same logic as routing.ts isFuelSource — extracted here
 * so the orchestrator can use it without running full Dijkstra).
 */
export function getFuelSourcesInSystem(
  systemSymbol: string,
  waypoints: Waypoint[],
  resetDate: Date
): Waypoint[]

/**
 * Return the nearest waypoint with a SHIPYARD trait.
 * Looks in the cached waypoints for the ship's current system.
 */
export function getNearestShipyard(
  waypoints: Waypoint[],
  shipX: number,
  shipY: number
): Waypoint | null
```

#### `lib/automation/trade-valuation.ts`

```ts
import "server-only";

export interface GoodValuation {
  tradeSymbol: string;
  bestSellPrice: number;        // best sell price found in any reachable market snapshot
  bestMarketWaypoint: string;
  estimatedCreditsPerHour: number; // rough heuristic
}

/**
 * Rank all MINEABLE_GOODS by estimated credits/hour for a given system.
 *
 * Algorithm:
 *   1. For each good in MINEABLE_GOODS, find the highest sell price in
 *      any market snapshot in the same or adjacent system.
 *   2. Apply a rough heuristic for extraction rate (good's rarity class).
 *   3. Return descending by estimatedCreditsPerHour.
 *
 * This is intentionally approximate — used for assignment decisions, not
 * precise accounting.
 */
export async function rankMinableGoods(
  systemSymbol: string,
  resetDate: Date
): Promise<GoodValuation[]>

/**
 * Estimate whether accepting a contract is worth more than free-market selling.
 *
 * Returns true if: (contractPayout + onTimeBonus) > sum of free-market sell
 * prices for all required goods (based on best known market snapshots).
 */
export function shouldAcceptContract(
  contract: Contract,
  goodValuations: GoodValuation[]
): boolean
```

---

### Task 4 — Daemon State

**Creates:** `lib/automation/daemon-state.ts`  
**Depends on:** Task 0  
**Enables:** Tasks 6 (Status API Route), Task 8 (Automation Loop)

Simple `globalThis` state — follows the same pattern as `globalThis._apiRequestChain`.

```ts
// lib/automation/daemon-state.ts
// No "server-only" here — status API route needs to read this

const globalForDaemon = globalThis as unknown as {
  _daemonState: DaemonState | undefined;
};

export function getDaemonState(): DaemonState {
  return globalForDaemon._daemonState ?? {
    status: 'stopped',
    lastTickAt: null,
    tickCount: 0,
    recentErrors: [],
  };
}

export function setDaemonStatus(status: DaemonStatus): void
export function recordTickComplete(): void
export function recordDaemonError(message: string): void  // appends to recentErrors (cap at 10)
export function markDaemonStarted(): void
export function markDaemonStopped(): void

// For the control API — sets a flag the loop checks each tick
export function requestStop(): void
export function isStopRequested(): boolean
export function clearStopRequest(): void
```

---

### Task 5 — Server Actions for Automation Control

**Creates:** `lib/actions/automation.ts`  
**Depends on:** Task 0, Task 1  
**Enables:** Task 10 (UI)

These are `"use server"` actions called by the UI to configure fleet automation.

```ts
"use server";

/**
 * Enable fleet automation for a single ship.
 * Creates a ship_roles row with automationEnabled=true if it doesn't exist.
 */
export async function enableShipAutomation(
  shipSymbol: string
): Promise<{ error?: string }>

/**
 * Disable fleet automation for a ship.
 * Also marks any IN_PROGRESS task as FAILED so the orchestrator reassigns.
 */
export async function disableShipAutomation(
  shipSymbol: string
): Promise<{ error?: string }>

/**
 * Enable automation for all ships in the fleet.
 */
export async function enableFleetAutomation(): Promise<{ error?: string }>

/**
 * Disable automation for all ships.
 */
export async function disableFleetAutomation(): Promise<{ error?: string }>

/**
 * Override a ship's current task. Cancels any running task and creates
 * a new one with the provided type and metadata.
 * Useful for manually directing a ship while automation handles the rest.
 */
export async function overrideShipTask(
  shipSymbol: string,
  taskType: FleetTaskType,
  metadata: FleetTaskMeta
): Promise<{ taskId?: number; error?: string }>
```

---

### Task 6 — Status API Route

**Creates:** `app/api/automation/status/route.ts`  
**Depends on:** Task 0, Task 1, Task 4  
**Enables:** Task 10 (UI)

Simple GET endpoint; no auth (same-origin only).

```ts
// GET /api/automation/status
// Response shape:
{
  daemon: DaemonState,
  ships: Array<{
    shipSymbol: string,
    automationEnabled: boolean,
    role: ShipRole,
    currentTask: FleetTask | null,
  }>
}
```

Reads from: `getDaemonState()` + `getAutomatedShips()` + `getFleetTasksForShip()`.  
This is a plain Next.js Route Handler (no `'use cache'`, always fresh).

---

### Task 7 — Fleet Orchestrator

**Creates:** `lib/automation/fleet-orchestrator.ts`  
**Depends on:** Tasks 0, 1, 2, 3  
**Enables:** Task 8

The orchestrator is called once per tick. It reads fleet state, makes decisions, and updates SQLite. It does NOT execute API calls — that is the state machine's job.

```ts
import "server-only";

export class FleetOrchestrator {
  constructor(private ctx: TickContext) {}

  /**
   * Main entry point. Called every N seconds by the automation loop.
   * Runs all ships through their state machines, then reassigns idle ships.
   */
  async tick(ships: Ship[]): Promise<void>

  /**
   * For each automated ship with a running task, call tickShip().
   * Handle 'complete' → mark task complete, clear ship's currentTaskId.
   * Handle 'failed' → mark task failed, log error, clear ship's currentTaskId.
   */
  private async tickShips(ships: Ship[]): Promise<void>

  /**
   * For ships with no current task (idle or just completed), assign new work.
   *
   * Credits-first assignment:
   *   1. Call rankMinableGoods() for each idle ship's current system.
   *   2. Assign MINE task targeting the highest-value good.
   *   3. If ship has no mining laser but has cargo → SELL task for best market.
   *   4. If ship has nothing to do → leave IDLE.
   */
  private async assignIdleShips(ships: Ship[]): Promise<void>

  /**
   * Check maintenance thresholds across all ships:
   *   - fuel.current / fuel.capacity < 0.15 → create high-priority REFUEL task
   *   - frame.condition < 0.5 OR reactor.condition < 0.5 → create REPAIR task
   *
   * These tasks are created with higher priority than normal tasks and
   * will be assigned before any MINE/SELL tasks on the next assignIdleShips pass.
   */
  private async checkMaintenance(ships: Ship[]): Promise<void>

  /**
   * Evaluate offered contracts:
   *   1. Fetch current contracts via API.
   *   2. For each offered (not yet accepted) contract, call shouldAcceptContract().
   *   3. If true, accept it and create DELIVER_CONTRACT tasks for each term.
   *
   * Only runs once every 10 ticks (contract state changes slowly).
   */
  private async evaluateContracts(): Promise<void>
}
```

#### Ship role assignment rules (for `assignIdleShips`)

| Ship has | Assigned role |
|---------|--------------|
| `MOUNT_MINING_LASER_*` | MINER → MINE task |
| No mining mount + cargo > 0 | HAULER → SELL task for best market |
| No mining mount + cargo = 0 | IDLE (no work to assign) |
| `MOUNT_SURVEYOR_*` only | SURVEYOR → MINE task (creates surveys for miners) |

---

### Task 8 — Automation Loop

**Creates:** `lib/automation/automation-loop.ts`  
**Depends on:** Tasks 4, 7  
**Enables:** Task 9

```ts
import "server-only";

const TICK_INTERVAL_MS = 5_000;

/**
 * Main automation loop. Runs forever until stopRequested.
 *
 * Each tick:
 *   1. Fetch all ships via GET /my/ships (single API call for all).
 *   2. Get server reset date (cached on globalThis after first check).
 *   3. Construct TickContext.
 *   4. Instantiate FleetOrchestrator and call .tick(ships).
 *   5. Record tick complete on DaemonState.
 *   6. Sleep TICK_INTERVAL_MS.
 *
 * On error: log, record on DaemonState, sleep before retry (don't crash).
 */
export async function runAutomationLoop(): Promise<void>
```

**Important**: `runAutomationLoop` returns a `Promise<void>` that resolves only when `isStopRequested()` is true. It is fire-and-forget from `instrumentation.ts`.

The function checks `isStopRequested()` at the top of each tick. If true, it calls `markDaemonStopped()` and returns.

---

### Task 9 — Next.js Instrumentation

**Creates:** `instrumentation.ts` (project root)  
**Depends on:** Task 8  
**Enables:** Task 10 (completes the runtime)

```ts
export async function register() {
  // Only start the loop in the Node.js runtime (not Edge).
  // process.env.NEXT_RUNTIME is set by Next.js.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { runAutomationLoop } = await import('./lib/automation/automation-loop');
    const { markDaemonStarted } = await import('./lib/automation/daemon-state');

    markDaemonStarted();

    // Fire-and-forget — must NOT await, or the server won't finish starting.
    runAutomationLoop().catch((err) => {
      console.error('[automation] Loop crashed:', err);
    });
  }
}
```

**Note on `AUTOMATION_ENABLED` env var**: add a guard `if (process.env.AUTOMATION_ENABLED !== 'true') return;` so the loop is opt-in. This prevents accidental automation in dev against a real account.

---

### Task 10 — Fleet Automation UI

**Modifies:** `components/dashboard/FleetData.tsx`, `components/dashboard/FleetPanel.tsx`  
**Creates:** `components/dashboard/FleetAutomationPanel.tsx`  
**Depends on:** Tasks 5, 6, 9  
**Enables:** nothing (this is the final task)

#### What to build

Enhance the existing Fleet tab (`/?tab=fleet`) — no new route needed.

**`FleetAutomationPanel.tsx`** — `'use client'`

Displayed at the top of the Fleet tab, above the ship cards. Shows:

1. **Daemon status banner**  
   - Source: `GET /api/automation/status` (polled every 5 s via `useEffect`)
   - Running: green dot, "Fleet automation running — N ships active, last tick Xs ago"
   - Stopped: red dot + "Start Fleet" button (calls `enableFleetAutomation()`)
   - Error: yellow dot + last error message

2. **Per-ship automation rows** (replaces or augments existing FleetData ship cards)  
   Each row adds to the existing card:
   - Role badge: MINER / HAULER / SURVEYOR / IDLE
   - Current task: e.g. "Mining IRON_ORE at X1-AB-A1 (3 extractions)"
   - Fuel bar (existing) with warning color at < 20%
   - Condition bar — lowest of frame/reactor/engine condition, warning at < 50%
   - Toggle switch: Enable / Disable automation for this ship
     - Toggle calls `enableShipAutomation(shipSymbol)` / `disableShipAutomation(shipSymbol)` server actions

**FleetData.tsx** — async Server Component changes  
- Fetch automation status alongside ships: `GET /api/automation/status` from the server component
- Pass per-ship automation data as props to the panel

---

## Open Questions (decide before implementing)

1. **`AUTOMATION_ENABLED` default**: should the loop start automatically (opt-out) or require explicit env var (opt-in)? Recommend opt-in for safety in dev — set `AUTOMATION_ENABLED=true` in `.env.local` and the production deploy config.

2. **Tick interval**: 5 s default. With N ships, each tick makes 1 GET (all ships) + up to N action calls. At 1.5 req/sec, a 5-ship fleet action cycle takes ~4 s just for the actions. Consider a dynamic interval: `max(5000, ships.length * 1500)` ms.

3. **Conflict with manual mining loop**: the existing `miningJobs` system (NavControls.tsx) is per-ship, browser-driven. The fleet system introduces a server-driven loop. We need to ensure they don't conflict. Simplest rule: **if a ship has `automationEnabled = true`, the fleet loop owns it; NavControls checks `automationEnabled` and disables manual mining start**. Both write to SQLite and call `revalidateTag('my-ships')`, so state is visible in both places.

4. **Cross-system hauling**: the routing engine only dispatches the first leg. Fleet v1 should scope SELL and DELIVER tasks to same-system only. Add a `viable` check using `findRoute` and skip cross-system assignments until multi-leg routing is implemented.

---

## Files Created / Modified Summary

| Task | New Files | Modified Files |
|------|-----------|----------------|
| 0 | `lib/automation/types.ts` | — |
| 1 | `lib/db/fleet.ts` | `lib/db/schema.ts`, `lib/db/client.ts` |
| 2 | `lib/automation/ship-state-machine.ts` | — |
| 3 | `lib/automation/market-intelligence.ts`, `lib/automation/trade-valuation.ts` | — |
| 4 | `lib/automation/daemon-state.ts` | — |
| 5 | `lib/actions/automation.ts` | — |
| 6 | `app/api/automation/status/route.ts` | — |
| 7 | `lib/automation/fleet-orchestrator.ts` | — |
| 8 | `lib/automation/automation-loop.ts` | — |
| 9 | `instrumentation.ts` | — |
| 10 | `components/dashboard/FleetAutomationPanel.tsx` | `components/dashboard/FleetData.tsx`, `components/dashboard/FleetPanel.tsx` |
