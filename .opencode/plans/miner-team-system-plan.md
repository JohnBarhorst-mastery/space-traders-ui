# MINER Team System Plan

## Status

Active implementation in progress.

Related plan:

- See `/.opencode/plans/siphon-team-system-plan.md` for the SIPHON-specific
  team contract (goal, responsibilities, requirements, drift guards).

## Goal

Build a persistent MINER team system that maximizes same-system profit while
preventing cargo clogs.

## Locked Rules

- Same-system only for team behavior and routing.
- Setup phase allows DRIFT so ships can get into position.
- Active phase requires HAULER loop legs to be CRUISE-viable on full tank.
- MINER ships may still DRIFT as needed.
- Team expansion order:
  1. One team per MARKET location first.
  2. After market saturation, add extra teams at highest-profit locations.
- Contract delivery is secondary. If contract goods are not locally
  deliverable for a team, they must flow through refine/sell/jettison policy.

## Current Implementation Snapshot

Completed in code:

- Team data model + persistence:
  - `fleet_teams`
  - `fleet_team_members`
- Team CRUD layer (`lib/db/fleet-teams.ts`).
- Team policy module (`lib/automation/tasks/miner-team-policy.ts`) for:
  - market candidate ranking,
  - team naming,
  - CRUISE loop viability checks,
  - cargo classification.
- Orchestrator integration (`lib/automation/fleet-orchestrator.ts`):
  - team sync pass,
  - market saturation seeding,
  - profit-biased post-saturation team creation,
  - setup/active transitions,
  - local-contract filtering fallback behavior.
- Team context surfaced in:
  - `/api/automation/status`
  - `/api/fleet/live`
  - fleet dashboard panels.
- Tests added for miner-team policy behavior.

## SIPHON Parity Progress (2026-06-07)

Completed in this session:

- Added first-class SIPHON team support in automation types and orchestrator flows.
- Added SIPHON-aware policy helpers and test coverage in
  `__tests__/lib/automation/miner-team-policy.test.ts`.
- Extended team cargo policy to carry `refineSellSymbols` and support
  `HYDROCARBON -> FUEL` refine/sell decisions.
- Updated UI role badge maps for the new `SIPHONER` role in:
  - `components/dashboard/FleetAutomationPanel.tsx`
  - `components/dashboard/FleetLivePanel.tsx`
- Implemented cargo-first refuel behavior in the state machine so REFUEL steps
  try `fromCargo: true` before market refuel.

Validation performed:

- `npx vitest run __tests__/lib/automation/miner-team-policy.test.ts __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/refuel-policy.test.ts __tests__/lib/ship-capabilities.test.ts` (pass)
- `npx tsc --noEmit` (pass)

Additional progress after validation:

- Team summary UI now labels producer slots by team type:
  - MINER teams show `miners`
  - SIPHON teams show `siphoners`
- Missing-member badge text now uses team-appropriate labels (`miner` vs
  `siphoner`) while reusing the shared fill counters.
- Fleet automation task descriptions now include explicit SIPHON wording in the
  dashboard panel.

- Team fill terminology is being standardized from miner-specific naming to
  producer naming in shared team-fill surfaces:
  - config now exposes `PRODUCERS_PER_TEAM_TARGET`
  - status payload and dashboard use producer count/target fields
  - policy helpers now accept producer-target inputs

Known unrelated baseline issues:

- `npm run lint` fails in pre-existing UI files outside this change set
  (React hooks lint rules in ContractsList/NavControls/FleetShipCard and
  RevenueData purity warnings).

## Next Steps (Priority Order)

1. Team-aware task execution hardening
   - ✅ `tickHaul` and `tickSell` now enforce team cargo policy at runtime.
   - ✅ `tickMine` now enforces team anti-clog behavior by jettisoning
     policy-classified unusable cargo before continuing extraction.
2. Team assignment and lifecycle tests
   - ✅ Added policy-level tests for:
     - one-team-per-market saturation planning,
     - post-saturation profit-max extra-team planning,
     - setup vs active status evaluation (miner position + hauler CRUISE loop viability).
   - Remaining: add deeper orchestrator integration tests around member assignment
     and status transitions.
3. Team health visibility
   - Add compact fleet UI indicators for:
     - teams in setup vs active,
     - blocked teams and reason,
     - market coverage percentage.
4. Optional follow-up hardening
   - Add a maintenance pass to clean stale memberships for deleted/disabled
     ships and rebalance teams faster after fleet changes.

## Definition of Done for V1

- Persistent MINER teams are created and maintained automatically.
- Teams spread across markets before creating extras.
- HAULER ships in active teams do not depend on DRIFT for loop legs.
- Non-local contract goods do not clog cargo flow.
- Fleet API and dashboard clearly show team assignment and team status.

## Recent Phase Progress

- Team orchestration creation/status logic extracted into reusable policy helpers:
  - `planMinerTeamCreations(...)`
  - `evaluateMinerTeamStatus(...)`
- Orchestrator now uses those helpers to keep creation rules and status criteria
  centralized and testable.
