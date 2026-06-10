# SIPHON Team System Plan

## Status

Active implementation in progress.

## Purpose

Define the SIPHON team type as a stable implementation contract so behavior,
tests, and UI stay aligned with intent as the automation system evolves.

## Team Type Definition

- `FleetTeamType`: `"SIPHON"`
- Goal: maximize same-system gas profit while preventing siphoner cargo clogs.
- Core shape: producer team anchored to one market and one primary gas giant.

## Team Goal and Success Criteria

- Keep SIPHONER ships continuously producing at the assigned gas giant.
- Keep HAULER loop sustainable at CRUISE between base market and gas giant.
- Convert gas cargo into the highest-throughput disposal path:
  1. local contract delivery (same-system),
  2. refine-then-sell when refined output is market-sellable,
  3. raw sell when market-sellable,
  4. jettison only when blocked.
- Prefer cargo fuel usage before market fuel purchases during refuel.

## Locked Rules

- Same-system only for SIPHON team routing and coordination.
- Setup phase allows DRIFT repositioning as needed.
- Active phase requires HAULER loop legs to be CRUISE-viable on full tank.
- Existing teams are filled before creating additional teams.
- Team expansion order:
  1. one team per market location first,
  2. post-saturation teams at highest-profit locations.
- Contract delivery is secondary to safe flow and must be local to team system.

## Responsibilities by Role

### SIPHONER

- Execute `SIPHON` task at `primaryMiningWaypoint` (gas giant).
- Hold for assigned hauler at handoff threshold when applicable.
- Maintain team cargo policy behavior (deliver/refine/sell/jettison ordering).
- Use team metadata fields (`teamId`, `teamBaseMarket`, `haulerSymbol`,
  `waitingForHauler`) as the source of truth.

### HAULER

- Execute `HAUL` loop between gas giant and base market.
- Pull from waiting siphoners, clear `waitingForHauler`, and unload at market.
- Pickup-phase readiness must account for all waiting producers at the waypoint
  (MINER + SIPHONER), not miners-only.
- Maintain loop viability and service assigned producer group first.
- Refuel from cargo first (`fromCargo: true`) before buying market fuel.
- Do not use `ACQUIRE_PRICING_DATA` fallback tasks for HAULER role; pricing
  intel fallback is SCOUT/COMMAND only.

### ORCHESTRATOR

- Create, fill, and status SIPHON teams (`SETUP` -> `ACTIVE`) using policy helpers.
- Pair haulers to producer waypoints and persist producer-side hauler metadata.
- Keep assignments fuel-aware and preempt with `REFUEL` when required.
- Surface team state via automation/live APIs for observability.

## Technical Requirements (Current Contract)

- Team composition target uses shared producer target
  (`PRODUCERS_PER_TEAM_TARGET`) + one hauler.
- Base candidate ranking for SIPHON teams:
  - base must be a marketplace waypoint,
  - producer waypoint is nearest `GAS_GIANT`,
  - contract proximity contributes bonus scoring.
- `evaluateSiphonTeamStatus(...)` rules:
  - at least one SIPHONER member,
  - SIPHONERs in-position (or in transit to position),
  - at least one hauler with CRUISE-viable round trip.
- Cargo classification must include fuel refining path:
  - `HYDROCARBON -> FUEL` in refine-when-sellable logic.

## Non-Goals (For This Phase)

- Cross-system SIPHON logistics.
- Multi-hauler balancing per single SIPHON team.
- Dynamic team-specific producer target sizing.

## Drift Guards

- Policy tests must cover:
  - SIPHON team base ranking,
  - SIPHON setup/active transition,
  - cargo classification for `HYDROCARBON -> FUEL`.
- Type contracts must keep `SIPHON` and `SIPHONER` first-class in
  `lib/automation/types.ts`.
- UI/API payloads must expose team type and member role for live inspection.
- Any behavior change to SIPHON flow requires:
  1. plan update in this file,
  2. matching test update,
  3. note in progress log.

## Parallel Workstreams

These can move in parallel with low coupling:

1. Policy and tests
   - Add/adjust policy decisions and unit tests in `tasks/*-policy.ts` and
     `__tests__/lib/automation/*`.
2. Orchestrator lifecycle
   - Team fill, pairing, and status transitions in
     `lib/automation/fleet-orchestrator.ts`.
3. State-machine execution
   - Handoff/refine/refuel execution details in
     `lib/automation/ship-state-machine.ts`.
4. Observability/UI
   - Status route fields and dashboard wording for team role clarity.

## Definition of Done

- SIPHON teams are created and maintained automatically.
- SIPHON teams fill before expansion and spread across markets first.
- ACTIVE status only when producer positioning and hauler CRUISE loop are valid.
- SIPHON cargo does not clog (deliver/refine/sell/jettison policy enforced).
- HAULER refuel prefers cargo fuel before market buy.
- API and dashboard clearly show SIPHON team assignment and state.
