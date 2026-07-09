# Refuel Recovery Loop Diagnosis

**Date**: 2025-07-09
**Status**: RESOLVED — superseded by the phase-separated tick architecture refactor
**See**: `.opencode/plans/phase-separated-tick-refactor.md` for the architectural fix
**See**: `.opencode/plans/fleet-orchestration.md` for the current tick model

**Symptom**: Ship JBARHORST-20 (and similar) sees repeated log:  
```
[orchestrator] No reachable sell market with current fuel; assigned REFUEL recovery | shipSymbol=JBARHORST-20 taskId=2860 taskType=REFUEL targetWaypoint=X1-G62-I61 tradeSymbols=[MEDICINE]
```

---

## Resolution (2026-07-09)

The specific Fix A / Fix B / Fix C options below were **not** applied — the whole class
of bugs was addressed by the phase-separated tick architecture. Key changes that
eliminated this loop:

- **Plan phases now run before Execute phases within a tick.** `assignIdleShips` no
  longer runs after `tickShips`, so it can't operate on stale ship state that
  `tickShips` just invalidated. Ships that become idle mid-tick are picked up on the
  NEXT tick's fresh snapshot. See `.opencode/plans/phase-separated-tick-refactor.md`.
- **The belt-and-braces `isWaypointReachableWithCurrentFuel` check was deleted** from
  `task-assigners.ts`. The route planner (A\*) already accounts for the ship's origin
  being a fuel source (starts planning with full tank at CONFIRMED/PLAUSIBLE sources)
  and rejects DRIFT-only routes. Trusting the planner eliminates the single-hop guard
  that was rejecting valid multi-hop CRUISE matches based on stale `ship.fuel.current`.
- **`performRefuel` now short-circuits when the tank is already full.** Prevents the
  4217 API error → FAILED task → `REFUEL:4217` failure-key overwrite that used to
  pollute the SELL backoff.

Fix A (skip `clearShipFailureTracking` for REFUEL/REPAIR) was NOT applied — under the
new architecture the `SELL:MEDICINE` backoff no longer needs to survive the REFUEL
completion because assignIdleShips doesn't run again in the same tick.

Fix C (add resume context to `RefuelTaskMeta`) was NOT applied — the natural
tick-boundary handoff makes it unnecessary.

The original diagnosis below is preserved for historical reference.

---

## Root Cause Summary (original)

Two compounding bugs cause this loop. Each full cycle produces **2 extra "REFUEL recovery assigned" log messages** before breaking out.

---

## Bug 1 — `clearShipFailureTracking` on REFUEL completion wipes the SELL backoff

**File**: `lib/automation/fleet-orchestrator/tick-ships.ts`, **line 68**

```typescript
if (result === "complete") {
  completeFleetTask(task.id);
  clearShipFailureTracking(ship.symbol);  // ← BUG: wipes SELL:MEDICINE backoff too
  upsertShipRole(ship.symbol, { currentTaskId: null });
```

`clearShipFailureTracking` is called unconditionally when **any** task completes —
including the REFUEL recovery task. This erases the `SELL:MEDICINE` failure key and
backoff timer that was accumulated before REFUEL was assigned.

---

## Bug 2 — `assignIdleShips` runs in the same tick as task completion with a stale ship snapshot

**File**: `lib/automation/fleet-orchestrator/index.ts`, `growthTick` (and `bootstrapTick`)

The `ships` array is fetched from `GET /my/ships` **once** at the start of each tick
(in `automation-loop.ts`). When `tickShips` processes a REFUEL task that calls
`POST /my/ships/{symbol}/refuel`, the ship's fuel is updated **in the game** but
the in-memory `ships` snapshot still holds the **pre-refuel fuel level**.

After REFUEL completes:
1. `clearShipFailureTracking` wipes SELL backoff (Bug 1)  
2. `currentTaskId` is cleared  
3. `assignIdleShips` runs — same tick, same stale `ships` array  
4. `isShipTaskInBackoff("SELL:MEDICINE")` → **false** (just cleared)  
5. `createAndAssignSellTask` is called with stale `ship.fuel.current` (old low value)  
6. `isWaypointReachableWithCurrentFuel(ship_stale, MEDICINE_waypoint)` → **false**  
7. Another REFUEL recovery is assigned to X1-G62-I61 (ship is already there)  

---

## Bug 3 — Single-key `lastFailureKey` model: REFUEL failure overwrites SELL backoff

**File**: `lib/db/fleet.ts`, lines 392–436  
**File**: `lib/automation/fleet-orchestrator/index.ts`, line 655–656

`isShipTaskInBackoff` only checks if `lastFailureKey === "SELL:MEDICINE"`. When the
redundant REFUEL task (from Bug 2) fails on the next tick (API error 4210 — ship
already at max fuel), `recordShipTaskFailure("REFUEL:4210_...")` overwrites
`lastFailureKey`, making `isShipTaskInBackoff("SELL:MEDICINE")` return false. The
sell backoff is bypassed either way — whether REFUEL succeeds (Bug 1) or fails
(Bug 3).

---

## Bug 4 — `RefuelTaskMeta` has no "resume context"

**File**: `lib/automation/types.ts`, `RefuelTaskMeta` interface

The REFUEL recovery task carries no information about **why** it was triggered
or what the orchestrator should do after it completes. After REFUEL, the flow
simply falls back to `assignIdleShips` which runs fresh evaluation — without
the ship's updated fuel level.

---

## Exact Log Line in Code

**File**: `lib/automation/fleet-orchestrator/task-assigners.ts`, **lines 229–238**

```typescript
orchestratorLogger.warn(
  "No reachable sell market with current fuel; assigned REFUEL recovery",
  {
    shipSymbol: ship.symbol,
    tradeSymbols,
    taskId: task.id,
    taskType: "REFUEL",          // <-- appears as taskType=REFUEL in log
    targetWaypoint: refuelTarget, // <-- appears as targetWaypoint=X1-G62-I61
  }
);
```

This is inside `createAndAssignSellTask` in the `!bestMarket` recovery ladder,
after a new REFUEL task has been created and assigned.

---

## Full Cycle (per incident)

```
Tick T-K..T-1: REFUEL #1 in progress (ship traveling to X1-G62-I61)

Tick T (REFUEL #1 completes):
  tickShips:
    → performRefuel() → API success → "complete"
    → clearShipFailureTracking()  ← SELL:MEDICINE backoff ERASED
    → currentTaskId = null
  assignIdleShips (same tick, stale ship.fuel.current):
    → isShipTaskInBackoff("SELL:MEDICINE") → false (just cleared)
    → createAndAssignSellTask:
        getBestNetSellMarketForCargo(stale_fuel) → market unreachable
        isWaypointReachableWithCurrentFuel(stale_fuel) → false
        getNearestReachableFuelSource → X1-G62-I61 (ship is there, distance=0)
        REFUEL #2 assigned to X1-G62-I61       ← EXTRA LOG MESSAGE #1
        recordShipTaskFailure("SELL:MEDICINE") → count=1 again

Tick T+1 (fresh ship snapshot: full fuel, at X1-G62-I61, DOCKED):
  tickShips:
    → REFUEL #2: ship already at target, DOCKED → performRefuel()
    → fromCargo fails (no FUEL cargo)
    → market refuel → API error 4210 (already at max fuel) → failedTick()
    → recordShipTaskFailure("REFUEL:4210_...") overwrites lastFailureKey
    → currentTaskId = null
  assignIdleShips (same tick, FRESH full-fuel snapshot):
    → isShipTaskInBackoff("SELL:MEDICINE") → false (lastFailureKey="REFUEL:4210")
    → createAndAssignSellTask(full_fuel):
        getBestNetSellMarketForCargo(full_fuel) → MEDICINE market reachable!
        isWaypointReachableWithCurrentFuel(full_fuel) → true
        SELL task assigned — loop breaks
```

Each genuine "ship can't reach sell market with low fuel" incident produces
exactly **2 extra "REFUEL recovery assigned" log messages** before a SELL task
is finally assigned. The user seeing this "repeatedly" may mean it happens on
every trade loop iteration (ship consistently ends up low-fuel near MEDICINE).

---

## Proposed Fixes

### Fix A (safest, minimal change): Skip `clearShipFailureTracking` for REFUEL completions

In `tick-ships.ts`, only clear failure tracking when a non-maintenance task completes:

```typescript
if (result === "complete") {
  completeFleetTask(task.id);
  // Don't clear failure tracking for REFUEL/REPAIR — they are recovery
  // tasks and clearing would erase the sell/trade backoff they were
  // supposed to be recovering from.
  if (task.type !== "REFUEL" && task.type !== "REPAIR") {
    clearShipFailureTracking(ship.symbol);
  }
  upsertShipRole(ship.symbol, { currentTaskId: null });
```

This preserves the SELL backoff through the REFUEL, so after REFUEL completes,
`assignIdleShips` sees the backoff and skips re-assignment until next tick's
fresh snapshot.

### Fix B (more thorough): Don't assign new tasks in the same tick a task completes

In `growthTick`/`bootstrapTick`, skip `assignIdleShips` on any tick where
`tickShips` processed at least one task completion:

```typescript
const { purchaseCompletedThisTick, taskCompletedThisTick } = await this.tickShips(ships);
// ...
await this.assignIdleShips(ships, { skipRecentlyCompletedShips: true });
```

This avoids the stale-snapshot problem entirely.

### Fix C (architectural): Add `resumeTaskId`/`resumeContext` to `RefuelTaskMeta`

Store the SELL task id (or the sell context) in the REFUEL task metadata so that
after REFUEL completes, the orchestrator knows exactly what to re-assign rather
than re-running the full `assignIdleShips` evaluation with stale data.

---

## Key File Locations

| File | Lines | Role |
|------|-------|------|
| `lib/automation/fleet-orchestrator/task-assigners.ts` | 162–239 | `createAndAssignSellTask` — where REFUEL recovery is assigned; the log lives here (L229) |
| `lib/automation/fleet-orchestrator/tick-ships.ts` | 66–69 | `clearShipFailureTracking` called on ALL task completions (Bug 1) |
| `lib/automation/ship-state-machine/tasks/refuel.ts` | 90–179 | `performRefuel` — calls API, returns "complete"; no post-REFUEL context |
| `lib/automation/fleet-orchestrator/index.ts` | 571–709 | `assignIdleShips` — runs same tick as `tickShips` with stale ship data |
| `lib/automation/fleet-orchestrator/index.ts` | 655–656 | `isShipTaskInBackoff` check (defeated by Bug 1 or Bug 3) |
| `lib/automation/market-intelligence.ts` | 99–110 | `isWaypointReachableWithCurrentFuel` — simple direct-distance check, uses stale fuel |
| `lib/automation/types.ts` | 188–197 | `RefuelTaskMeta` — no "reason/resume" context (Bug 4) |
| `lib/db/fleet.ts` | 374–436 | `clearShipFailureTracking` + `recordShipTaskFailure` + `isShipTaskInBackoff` |
