# Ship State Machine Refactor Plan

> Created: 2026-06-07
> Status: Phase 1 in progress (incremental migration)

## Goal

Split `lib/automation/ship-state-machine.ts` into a directory-based module with smaller files, clearer ownership boundaries, and safer incremental rollout.

## Phased Approach

1. **Phase 1: Mechanical module split (no behavior changes)**
   - Move `ship-state-machine.ts` to `ship-state-machine/index.ts`
   - Keep public import path stable: `@/lib/automation/ship-state-machine`
   - Start extracting tiny internal-only modules (`types.ts` first)

2. **Phase 2: Shared helper extraction**
   - Extract pure helpers: API error formatting, refine recipes/selectors, route-state metadata helpers, tick timing helpers

3. **Phase 3: Navigation core extraction**
   - Extract route/travel/posture execution helpers into shared navigation module

4. **Phase 4: Task handler extraction**
   - Move task handlers into `tasks/*.ts` with low-risk handlers first, then high-risk handlers

5. **Phase 5: DRY/cleanup pass + tests**
   - Consolidate repeated team-policy and route-destination code once task files are separated
   - Expand tests around shared helpers and critical state-machine behaviors

## Progress Log

### 2026-06-07

- Created `lib/automation/ship-state-machine/` directory.
- Moved monolith entrypoint from `lib/automation/ship-state-machine.ts` to `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/types.ts` with shared local `Ship` type alias.
- Updated state-machine module to import `Ship` from local `./types`.
- Verified orchestrator import path stays the same (`@/lib/automation/ship-state-machine`) to avoid call-site churn.
- Extracted shared API error helpers to `lib/automation/ship-state-machine/shared/api-errors.ts` and rewired index to use them.
- Extracted route metadata helpers to `lib/automation/ship-state-machine/shared/route-state.ts` and rewired index to use them.
- Extracted tick timing helper to `lib/automation/ship-state-machine/shared/timing.ts` and rewired index to use it.
- Extracted refining helper to `lib/automation/ship-state-machine/shared/refining.ts` and removed in-file recipe/selector duplication.
- Extracted contract-demand/cargo-pick helpers to `lib/automation/ship-state-machine/shared/contracts.ts` and rewired index to use them.
- Extracted shared navigation execution to `lib/automation/ship-state-machine/shared/navigation.ts`:
  - `advanceTravelToWaypoint(...)`
  - `executeTaskRouteStep(...)`
  - `ensureShipStatusAtWaypoint(...)`
- Extracted waypoint helpers to `lib/automation/ship-state-machine/shared/waypoints.ts`:
  - `getCurrentWaypoint(...)`
  - `estimateFuelToWaypoint(...)`
- Extracted tag invalidation helper to `lib/automation/ship-state-machine/shared/update-tag.ts`.
- Extracted low-risk task handlers to dedicated modules:
  - `lib/automation/ship-state-machine/tasks/jettison.ts`
  - `lib/automation/ship-state-machine/tasks/survey.ts`
  - `lib/automation/ship-state-machine/tasks/repair.ts`
  - `lib/automation/ship-state-machine/tasks/purchase.ts`
- Extracted medium-complexity task handlers to dedicated modules:
  - `lib/automation/ship-state-machine/tasks/deliver-contract.ts`
  - `lib/automation/ship-state-machine/tasks/refuel.ts`
- Extracted pricing-intel route handler to dedicated module:
  - `lib/automation/ship-state-machine/tasks/acquire-pricing-data.ts`
- Extracted SELL task handler to dedicated module:
  - `lib/automation/ship-state-machine/tasks/sell.ts`
- Extracted SIPHON task handler to dedicated module:
  - `lib/automation/ship-state-machine/tasks/siphon.ts`
- Extracted HAUL task handler to dedicated module:
  - `lib/automation/ship-state-machine/tasks/haul.ts`
- Extracted MINE task handler to dedicated module:
  - `lib/automation/ship-state-machine/tasks/mine.ts`
- Updated `index.ts` to delegate to extracted task modules while preserving external `tickShip(...)` API.
- Verification on touched files:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/types.ts lib/automation/ship-state-machine/shared/*.ts lib/automation/ship-state-machine/tasks/*.ts` (pass)
  - `npx tsc --noEmit` (pass)
  - `npm test -- __tests__/lib/automation/deliver-contract-policy.test.ts __tests__/lib/automation/refuel-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` (pass)
  - `npm test -- __tests__/lib/automation/scan-market-policy.test.ts __tests__/lib/automation/pricing-route.test.ts` (pass)
  - `npm test -- __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` (pass)
  - `npm test -- __tests__/lib/automation/siphon-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` (pass)
  - `npm test -- __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` (pass)
  - `npm test -- __tests__/lib/automation/mine-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` (pass)
