# Automation Policy Standards

## Purpose

This document defines the naming and structure standards for fleet task policy
modules under `lib/automation/tasks/`.

Use this as the source of truth when adding new task policies or refactoring
existing state-machine logic.

## Layer Contract (Role -> Task -> Action)

- Role layer: long-lived strategic intent (`ShipRole`)
- Task layer: medium-horizon objective (`FleetTaskType`)
- Action layer: single-step decision emitted by a policy and executed by the
  state machine

Policy modules must stay pure: no API calls, no DB writes, no cache updates.

## Canonical Decision Vocabulary

Use these terms consistently across policies whenever applicable:

- `WAIT_IN_TRANSIT`
- `TRAVEL`
- `ENSURE_POSTURE`
  - Must include `desiredStatus`
  - `desiredStatus` should be a narrow union per policy (`"IN_ORBIT"` and/or
    `"DOCKED"`)
- `SET_FLIGHT_MODE`
  - Must include `flightMode`
- Task action terms (use only where meaningful):
  - `SCAN`, `EXTRACT`, `EXTRACT_WITH_SURVEY`, `SURVEY`, `SIPHON`, `REFINE`,
    `SELL`, `DELIVER`, `REFUEL`, `REPAIR`, `PURCHASE`

Avoid introducing one-off synonyms for shared behavior:

- Do not add names like `DOCK`, `ENSURE_ORBIT`, `NAVIGATE`,
  `ORBIT_TO_TRAVEL`, `DOCK_AT_TARGET`, `SET_DRIFT_FOR_RANGE`.
- Prefer canonical names above with explicit payload fields.

## Policy Module Pattern

For each task policy file:

1. Export a `*Decision` discriminated union.
2. Export `decide*Step(...)` pure function.
3. Keep input params explicit and deterministic.
4. Keep output payload minimal but sufficient for execution.
5. Use task-local narrow types for payload fields (`desiredStatus`, `flightMode`,
   etc.).

## State Machine Execution Pattern

In `lib/automation/ship-state-machine.ts`:

- Parse metadata.
- Build policy inputs from ship/task/context.
- Switch on decision kind.
- Execute side effects there (API, DB, cache tags, logging).
- Reuse shared helpers when possible:
  - `advanceTravelToWaypoint(...)` for movement
  - `ensureShipStatusAtWaypoint(...)` for posture transitions

## Test Standards

For each policy, add/update `__tests__/lib/automation/*-policy.test.ts` with
focused branch coverage:

- transit wait
- travel decision
- posture decision with expected `desiredStatus`
- flight mode decision (if used)
- success action branch
- failure/guard branches

## Migration Checklist For New Extractions

When extracting or editing a task policy:

1. Add/update policy module and decision union.
2. Refactor tick handler to consume decision output.
3. Standardize to canonical action vocabulary.
4. Update policy tests to match decision shapes.
5. Run:
   - `npm test -- __tests__/lib/automation/*.test.ts`
   - `npm run build`
6. Update documentation:
   - `.opencode/plans/fleet-orchestration.md`
   - `.opencode/plans/progress.md`
   - this standards file if vocabulary/contracts evolve.
