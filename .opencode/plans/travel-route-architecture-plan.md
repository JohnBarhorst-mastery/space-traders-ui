# Travel and Route Architecture Plan

## Status

- In progress
- Core destination-task migration complete (Phases 1-4)

## Objective

Complete the architecture transition so route execution is a task-level concern with explicit action steps and ETA awareness, while preserving current stability fixes.

## Current State Snapshot

- Orchestrator -> role -> task assignment is in place (`lib/automation/fleet-orchestrator.ts`).
- Task policies are extracted and pure (`lib/automation/tasks/*.ts`).
- Transit hardening exists:
  - `tickShip` early return for `IN_TRANSIT` with `nextTickAt` update.
  - `assignIdleShips` and `checkMaintenance` skip in-transit ships.
- Remaining architecture gap:
  - `advanceTravelToWaypoint` still mixes planning, refuel-stop behavior, posture, and navigation (`lib/automation/ship-state-machine.ts`).
  - No shared persisted route-leg model in task metadata for general destination tasks.

## Target Architecture

- Orchestrator: chooses roles and tasks only.
- Task policy: owns route progression decisions (`WAIT`, `ENSURE_POSTURE`, `SET_FLIGHT_MODE`, `NAVIGATE`, `REFUEL`, `ARRIVE`).
- Action execution: state machine executes one explicit action per tick.
- Travel routes: planned before execution and persisted in task metadata (including refuel stops).
- ETA: transit always sets `nextTickAt` from `nav.route.arrival`.

## Scope

### In scope

- Same-system route execution model.
- Shared route-leg metadata and executor used by destination tasks.
- Removal of implicit refuel and posture side effects from generic travel helper.
- Explicit transit handling consistency across all policies and tick handlers.

### Out of scope

- Multi-system jump and warp automation routes.
- Orchestrator phase redesign beyond travel and task boundaries.

## Implementation Phases

### Phase 1 - Shared route model (types and metadata)

1. Add route-leg types in `lib/automation/types.ts`:
   - `TaskRouteLegType`: `NAVIGATE` | `REFUEL_STOP`
   - `TaskRouteLeg`: `{ waypointSymbol, flightMode, legType }`
   - `TaskRouteState`: `{ destinationWaypoint, legs, legIndex, plannedAt }`
2. Add optional `routeState` to destination task metadata:
   - `SellTaskMeta`, `DeliverContractMeta`, `RepairTaskMeta`, `PurchaseTaskMeta`, `AcquirePricingDataTaskMeta`, `HaulTaskMeta`.

### Phase 2 - Planner and route policy modules (pure)

1. Add planner module, for example `lib/automation/navigation/route-planner.ts`:
   - same-system leg generation with explicit refuel-stop legs.
2. Add route-progress policy module, for example `lib/automation/navigation/route-policy.ts`:
   - emits explicit decisions:
     - `WAIT_IN_TRANSIT`
     - `PLAN_ROUTE`
     - `ENSURE_POSTURE`
     - `SET_FLIGHT_MODE`
     - `NAVIGATE`
     - `REFUEL`
     - `ARRIVED`
     - `FAIL_BLOCKED`

### Phase 3 - State machine executor integration

1. Replace direct calls to mixed travel logic with route-policy execution path.
2. Keep one-action-per-tick behavior.
3. Ensure transit waits update `nextTickAt` from ETA.
4. Keep legacy fallback path only temporarily behind a narrow guard.

### Phase 4 - Task migrations (incremental)

Migrate tasks to route-state flow in this order:

1. `ACQUIRE_PRICING_DATA`
2. `SELL`
3. `DELIVER_CONTRACT`
4. `REPAIR`
5. `PURCHASE`
6. `HAUL` (sell leg first, miner pickup path second)

Leave `MINE`, `SURVEY`, and `SIPHON` unchanged unless travel duplication remains after above.

### Phase 5 - Remove old mixed travel path

1. Remove `runInPlaceTravelRefuel` and implicit refuel behavior from generic travel execution.
2. Keep posture transitions only through `ENSURE_POSTURE` decisions.
3. Keep planning only in planner module.

## Implementation Progress

- Added shared route state types in `lib/automation/types.ts` and threaded optional
  `routeState` through destination-task metadata shapes.
- Added pure planner and route-policy modules:
  - `lib/automation/navigation/route-planner.ts`
  - `lib/automation/navigation/route-policy.ts`
- Migrated destination task travel execution in
  `lib/automation/ship-state-machine.ts` to task-level route execution with
  persisted metadata and explicit route actions:
  - `ACQUIRE_PRICING_DATA`
  - `SELL`
  - `DELIVER_CONTRACT`
  - `REPAIR`
  - `PURCHASE`
  - `HAUL`
- Left existing mixed helper path in place only for unchanged non-destination
  tasks (`MINE`, `SIPHON`, `SURVEY`) so migration remains incremental.

## Testing Plan

### Unit tests

- New planner tests:
  - direct reachable route
  - route requiring refuel stop
  - blocked or unreachable route
- New route-policy tests:
  - transit wait with ETA
  - posture before navigate
  - refuel-stop sequence
  - route completion

### Regression tests

- Scout no longer loops dock and orbit at refuel-stop waypoints.
- No dock, orbit, refuel, or sell commands while `IN_TRANSIT`.
- Orchestrator does not assign or preempt for in-transit ships.

### Validation commands

- `npm test -- __tests__/lib/automation/*.test.ts`
- `npm run build`

## Acceptance Criteria

- Destination tasks execute movement through explicit route legs.
- No implicit dock, orbit, or refuel behavior in generic travel execution.
- In-transit ships only wait and set ETA-based next tick.
- Scout pricing route progresses deterministically without posture loops.
- Build and targeted automation tests pass.

## Risk Controls

- Migrate incrementally by task type.
- Preserve backward-compatible metadata parsing during rollout.
- Keep explicit failure reasons (`FAIL_BLOCKED`, `API_*`) for orchestrator backoff grouping.

## Rollout Notes

- If timeline is tight, start with scout and sell paths in the first PR.
- Follow with deliver, repair, and purchase in the second PR.
- Optionally convert haul route-state in a third PR.
