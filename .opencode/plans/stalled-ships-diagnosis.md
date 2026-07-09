# Stalled Trading Ships — Diagnosis & Fix Plan

_Started: 2026-07-09_

## Symptom

User reports: many trading ships silent for 3–5 hours on the revenue page,
no activity in the terminal, despite `automated=true`.

## Live-DB findings (2026-07-09 02:56 UTC)

Query against `data/cache.db` `ship_roles` + `fleet_tasks` + `credit_events`:

- **15/15 TRADER ships** have `idle_reason = HAULER_WAITING_PICKUP` while
  simultaneously holding an `IN_PROGRESS` TRADE task. Contradictory: idle_reason
  should be cleared on assignment.
- Every TRADER's current TRADE task is 170–360 minutes old, `updated_at` ~6s ago
  (state machine ticks them, they just don't progress).
- **JBARHORST-1 (COMMAND)**: `last_failure_key = CONSTRUCT_JUMP_GATE:API_4203`,
  `failure_count = 84`, `failure_backoff_until = 0`. Backoff not being enforced.
- **JBARHORST-21 (TRADER)**: `last_failure_key = TRADE:API_4203`, 7 fails,
  no backoff (TRADE never checked against `isShipTaskInBackoff`).
- **JBARHORST-29**: TRADE task 1841 metadata shows
  `fuelAtPlanTime: 246`, `routeState.legs[0].fuelCost: 404` (REFUEL_STOP at I60).
  Planner returns the same infeasible plan every tick.
- **JBARHORST-29 history**: task 1833 completed with `legs:[{actions:[]},{actions:[]}]`;
  task 1827 completed after BUY SHIP_PARTS without any SELL leg. Silent-complete
  pattern re-emerging (was documented+fixed in `trade-loop-audit.md:111–120`).

## Root causes (ordered by impact)

### A. Route planner produces infeasible plans → silent PLAN_ROUTE loop

`lib/automation/navigation/route-policy.ts:107–113` — Guard 2 replans when
`leg.fuelCost > shipFuelCurrent`. If the planner keeps returning the same
insufficient CRUISE plan (no DRIFT path, no closer fuel source), we loop
forever without progress. `PLAN_ROUTE` returns `"continue"` from
`shared/navigation.ts:95`, so the task never fails or yields visibly.

### B. `idle_reason` never cleared on task assignment

`trader-assignment.ts`, `task-assigners.ts`, `market-scan-assignment.ts` all
call `upsertShipRole({ currentTaskId: X })` without touching
`idle_reason` / `idle_ticks` / `idle_since`. Only failure paths and the
`clearShipIdleTracking` helper wipe them, and neither runs on happy-path
assignment.

### C. TRADE tasks not gated by `isShipTaskInBackoff`

`lib/automation/fleet-orchestrator/index.ts:645` checks backoff for SELL and
`purchase.ts:466/501` for PURCHASE. TRADE assignment (`trader-assignment.ts:255+`)
never consults backoff, so a ship with `TRADE:API_4203` failure keys is
re-assigned every tick.

### D. Silent-complete regression (secondary)

Some completed TRADE tasks have empty action legs. Suspected regression of
the `handleUnsellableGood` empty-leg bug.

## Fix plan

**This session:** Fix 2 (B) and Fix 1 (A). Follow up with C, D later.

### Fix 2 — Idle-tracking hygiene on task assignment

1. Add `assignTaskToShip(shipSymbol, taskId)` helper in `lib/db/fleet.ts`.
   Atomically sets `currentTaskId`, clears `idle_ticks/idle_reason/idle_since`,
   stamps `updatedAt`.
2. Replace all `upsertShipRole({ currentTaskId: X })` sites with the helper.
   Call sites:
   - `lib/automation/fleet-orchestrator/trader-assignment.ts`
   - `lib/automation/fleet-orchestrator/task-assigners.ts`
   - `lib/automation/fleet-orchestrator/market-scan-assignment.ts`
   - `lib/automation/fleet-orchestrator/index.ts` (all remaining sites)
   - `lib/automation/fleet-orchestrator/purchase.ts` if applicable
3. In `tick-ships.ts:53–55` (ASSIGNED → IN_PROGRESS), also clear idle tracking
   as a belt-and-suspenders.

### Fix 1 — Route-policy replan-loop guard

1. Extend `TaskRouteState` in `lib/automation/types.ts` with:
   - `replanAttempts?: number` — bumped when a plan matches previous
     destination + origin fuel bucket
   - `lastReplanReason?: string`
2. Add `routing.maxReplanAttempts` setting (default 5).
3. In `shared/navigation.ts` `PLAN_ROUTE` case, before writing new
   `routeState`, compare to previous. If "same infeasible plan" (destination
   match + fuel at plan time match + first-leg fuelCost still > current fuel),
   increment counter. Otherwise reset to 0.
4. When counter exceeds `maxReplanAttempts`, return
   `failedTick("${taskLabel} route replan loop: ...")`.
5. Reset counter on: destination change, fuel rise past first-leg cost,
   arrival at any leg waypoint.

### Tests (TDD)

- `lib/db/fleet.test.ts` — `assignTaskToShip` clears idle fields.
- `lib/automation/fleet-orchestrator/trader-assignment.test.ts` — new
  assignment clears stale `idle_reason`.
- `lib/automation/navigation/route-policy.test.ts` — same infeasible plan
  N times returns `FAIL_BLOCKED`. Legitimate replan resets. Destination
  change resets.

## Rescue steps for current fleet (post-fix)

```sql
UPDATE fleet_tasks SET status='FAILED', updated_at=<now>
 WHERE status='IN_PROGRESS' AND ship_symbol LIKE 'JBARHORST-%'
   AND created_at < <now> - 60*60*1000;

UPDATE ship_roles
   SET current_task_id=NULL,
       idle_reason=NULL, idle_ticks=0, idle_since=NULL,
       failure_count=0, failure_backoff_until=NULL, last_failure_key=NULL
 WHERE role IN ('TRADER','COMMAND');
```

## Progress log

- [x] Diagnosis captured
- [x] Fix 2 helper + call-site migration (10 files)
- [x] Fix 2 belt-and-suspenders clear in `tick-ships.ts` on ASSIGNED→IN_PROGRESS
- [x] Fix 1 type additions (`TaskRouteState.originWaypoint`, `.replanAttempts`)
- [x] Fix 1 setting `routing.maxReplanAttempts` (default 5)
- [x] Fix 1 pure helpers `isSameStateReplan`, `computeNextReplanAttempts` (13 new tests)
- [x] Fix 1 wired into `shared/navigation.ts` PLAN_ROUTE + ARRIVED cases
- [x] Full test run — 259/259 passing
- [x] Fleet rescue SQL executed (17 stuck rows cleared)
- [ ] User restarts `yarn dev` to load new code (automation loop is a global
      singleton bound to the initial module snapshot; HMR does not
      re-instantiate it)

## Follow-ups for a later session

- **Fix C: TRADE backoff enforcement** — `assignTradeRoutes` should call
  `isShipTaskInBackoff` before re-assigning a ship whose previous TRADE task
  failed with the same key. Currently only SELL / PURCHASE are gated.
- **Fix D: silent-complete regression** — task 1827 completed with a BUY leg
  and an empty SELL leg for JBARHORST-29. Suspected regression of
  `handleUnsellableGood` empty-leg bug. Repro from `fleet_tasks.metadata`
  history, then re-audit against `.opencode/plans/trade-loop-audit.md`.
- **Follow-up telemetry** — surface `TaskRouteState.replanAttempts` on the
  fleet dashboard so operators can spot near-limit ships before the guard
  trips.
