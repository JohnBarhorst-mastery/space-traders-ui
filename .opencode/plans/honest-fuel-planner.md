# Honest-fuel planner — kill the origin-refuel fiction

_Started: 2026-07-09_

## Symptom

JBARHORST-2E stuck on a SELL task at K88 (a MARKETPLACE that sells FUEL as
EXCHANGE) with 452/? fuel. Log:

```
route replan loop — failing task | shipSymbol=JBARHORST-2E
  currentFuel=452 currentWaypoint=X1-G62-K88 destination=X1-G62-J63
  plannedLeg={"waypointSymbol":"X1-G62-J62","flightMode":"CRUISE",
    "legType":"REFUEL_STOP","fuelCost":496}
  replanAttempts=6 taskLabel=SELL
```

## Root cause

Planner (`astar.ts:102-108`, `dijkstra.ts:73-88`) assumes
`startFuel = fuelCapacity` when the origin waypoint is a CONFIRMED or
PLAUSIBLE fuel source. Executor (`route-policy.ts:107-113`) uses the ship's
actual fuel. When an underfueled ship starts on a fuel source, the planner
produces a plan that assumes a top-up that never happens → executor's Guard 2
trips → PLAN_ROUTE → planner produces identical plan → replan-loop guard
fails the task after 6 attempts.

**The principle**: never assume fuel. Every decision must reason from actual
`fuel.current`. If a plan depends on "and then we'll refuel", that refuel
must be an explicit, executable action in the plan.

## Fix

Model refuel-at-origin as a first-class search action. When origin is a fuel
source AND `fuelCurrent < fuelCapacity`, seed the frontier with **two**
initial nodes:

1. **Honest start** — `state: {origin, fuelCurrent}`, cost 0, no incoming edge.
2. **Refuelled start** — `state: {origin, fuelCapacity}`, cost
   `REFUEL_OVERHEAD_SECONDS`, with a synthetic self-refuel edge whose
   reconstruction emits a `REFUEL_STOP` leg at the origin.

The search picks whichever path (skip refuel vs refuel-first) minimises total
travel time. If refuel-first opens up a cheaper CRUISE path downstream, it
wins; otherwise the honest path wins.

### `REFUEL_OVERHEAD_SECONDS = 15`

Corresponds to three state-machine ticks required to complete an
origin-refuel starting from IN_ORBIT:

- Tick N:   `ENSURE_POSTURE(DOCK)` → `/dock`
- Tick N+1: `REFUEL` → `/refuel`
- Tick N+2 (skipped: fresh plan runs in-tick)
- Tick N+3: `ENSURE_POSTURE(IN_ORBIT)` → `/orbit`

`TICK_INTERVAL_MS = 5_000` × 3 = 15 seconds. Documented in
`lib/automation/routing/edges.ts` as `REFUEL_OVERHEAD_SECONDS`.

### Executor changes

**None.** `decideRouteStep` (route-policy.ts:126-155) already handles a
REFUEL_STOP leg at the ship's current waypoint: dock → refuel → replan when
tank full. `unifiedRouteToTaskRouteState` maps the synthetic leg cleanly.

### Round-trip evaluator (`round-trip.ts:73-95`)

Also drop the `buyIsFuelSource ? fuelCapacity : …` and
`sellIsFuelSource ? fuelCapacity : …` fictions. Pass honest arrival fuel to
outbound/return planners. Planner will emit the leading refuel leg itself
when needed.

Suspected artifact of the miner-team subsystem — see
`miner-team-system-plan.md` — may be reduce-scope-worthy in a follow-up but
not this session.

## TDD plan

### Red

1. `__tests__/lib/automation/routing/planner.test.ts` (new cases):
   - "Starts on CONFIRMED fuel source at 60% → emits leading REFUEL_STOP at origin, fuelCost=0"
   - "Starts on PLAUSIBLE fuel source at 60% → same, fuelSourceTier=PLAUSIBLE"
   - "Starts on CONFIRMED fuel source at full → no leading REFUEL_STOP"
   - "Starts on UNKNOWN waypoint → no leading REFUEL_STOP regardless of fuel"
   - "Solar probe (capacity=0) on fuel source → no leading REFUEL_STOP"
   - "Origin==destination → still empty legs"
   - "Refuel-first unlocks an otherwise-infeasible CRUISE plan"
2. `__tests__/lib/automation/route-policy.test.ts` (new case):
   - "Leg 0 = REFUEL_STOP at ship's current waypoint, ship IN_ORBIT under capacity → returns ENSURE_POSTURE(DOCK)"
   - "…same but DOCKED under capacity → returns REFUEL"
3. `__tests__/lib/automation/routing/round-trip.test.ts` (adjustments):
   - Existing viable trades stay viable (planner now emits leading refuel legs itself).

### Green

- Add `REFUEL_OVERHEAD_SECONDS = 15` constant + docs to `routing/edges.ts`.
- Extract `seedInitialFrontier(graph, ship)` helper in `routing/search-common.ts`.
- Rewrite `astar.ts:102-117` and `dijkstra.ts:73-97` to consume the helper.
- Update `round-trip.ts:73-95` to pass real fuel (approach arrival fuel).
- Fix `approachArrivalFuel` if it assumes leading refuel.

### Refactor

- Consolidate initial-state construction so all future planners get honest fuel by default.

## Rescue

Manual SQL rescue for any ship trapped in the replan loop:

```sql
UPDATE fleet_tasks SET status='FAILED', updated_at=strftime('%s','now')*1000
 WHERE status IN ('ASSIGNED','IN_PROGRESS')
   AND ship_symbol IN (
     SELECT ship_symbol FROM ship_roles
      WHERE last_failure_key LIKE '%route replan loop%'
   );

UPDATE ship_roles
   SET current_task_id=NULL,
       failure_count=0, failure_backoff_until=NULL, last_failure_key=NULL,
       idle_reason=NULL, idle_ticks=0, idle_since=NULL
 WHERE last_failure_key LIKE '%route replan loop%';
```

## Progress log

- [x] Diagnosis + user decisions captured
- [x] Red tests: planner (7 cases — 3 failing pre-fix, 4 preservation)
- [x] Red tests: route-policy (2 cases — pass immediately, executor branches already exist)
- [x] Green: `REFUEL_OVERHEAD_SECONDS = 15` constant in `routing/edges.ts`
- [x] Green: `seedInitialFrontier` helper in `routing/search-common.ts`
- [x] Green: `astar.ts` consumes helper (dropped `fuelCurrent` destructure)
- [x] Green: `dijkstra.ts` consumes helper (dropped `fuelCurrent` destructure)
- [x] Green: `round-trip.ts` passes honest fuel to outbound/return planners
- [x] Full test run — 310/310 pass, 1 pre-existing skip
- [x] `yarn tsc --noEmit` clean
- [x] Manual rescue SQL executed — 6 ships freed (JBARHORST-23, -26, -29, -2A, -2B, -2E)
- [ ] User restarts `yarn dev` to load new code (automation loop is a global singleton)
