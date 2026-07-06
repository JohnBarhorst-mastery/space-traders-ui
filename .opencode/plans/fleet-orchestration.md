# Fleet Orchestration System

## Status: ACTIVE (Phase 4 hardening in progress)

This document reflects the current automation architecture implemented in:

- `lib/automation/fleet-orchestrator.ts`
- `lib/automation/ship-state-machine.ts`
- `lib/automation/automation-loop.ts`
- `lib/automation/market-intelligence.ts`
- `lib/db/fleet.ts`

## Core Runtime Model

- Server-side daemon loop ticks every 5s with 15s backoff on loop errors.
- Orchestrator performs assignment, maintenance preemption, and idle remediation.
- Ship state machine executes at most one action per tick per ship.
- API client is centralized and rate-limit aware.
- Contract state is cached in-memory with event-driven invalidation + TTL refresh.

Team intent references:

- MINER team contract: `/.opencode/plans/miner-team-system-plan.md`
- SIPHON team contract: `/.opencode/plans/siphon-team-system-plan.md`

## Hierarchy (Role -> Task -> Action)

- Role layer (strategic):
  - Persistent `ShipRole` intent (`COMMAND`, `MINER`, `HAULER`, `SURVEYOR`, `SCOUT`, `IDLE`)
  - Determines default task families and fallback priorities.
  - `SCOUT` role is used exclusively by SHIP_PROBE sentinels (set by `deployProbesWithWaypoints`).
- Task layer (operational):
  - `FleetTaskType` objective (`MINE`, `HAUL`, `SELL`, `REFUEL`, `ACQUIRE_PRICING_DATA`, etc.)
  - Stored in `fleet_tasks` with metadata and lifecycle status.
- Action layer (atomic):
  - One concrete mutation/posture step per tick (dock/orbit/navigate/sell/refuel/etc.)
  - Encoded in task policy decisions + state-machine execution.

Current implementation status:
- ✅ `ACQUIRE_PRICING_DATA` policy implemented in `lib/automation/tasks/scan-market-policy.ts`
- ✅ `MINE` policy extracted to `lib/automation/tasks/mine-policy.ts`
- ✅ `HAUL` policy extracted to `lib/automation/tasks/haul-policy.ts`
- ✅ `SELL` policy extracted to `lib/automation/tasks/sell-policy.ts`
- ✅ `REFUEL` policy extracted to `lib/automation/tasks/refuel-policy.ts`
- ✅ `SIPHON` policy extracted to `lib/automation/tasks/siphon-policy.ts`
- ✅ `SURVEY` policy extracted to `lib/automation/tasks/survey-policy.ts`
- ✅ `DELIVER_CONTRACT` policy extracted to `lib/automation/tasks/deliver-contract-policy.ts`
- ✅ `PURCHASE` policy extracted to `lib/automation/tasks/purchase-policy.ts`
- ✅ `REPAIR` policy extracted to `lib/automation/tasks/repair-policy.ts`
- ⏳ Remaining tasks still partially inline in `lib/automation/ship-state-machine.ts`

Target organization for future work:
- `lib/automation/tasks/*-policy.ts`
  - Pure decision functions (no API calls, deterministic from inputs).
- `lib/automation/ship-state-machine.ts`
  - Executes decisions into API actions and persists side effects.
- `lib/automation/fleet-orchestrator.ts`
  - Role/task assignment and fleet-wide coordination only.

## Task Coverage (Implemented)

- `MINE`
  - Extract flow supports survey-aware extraction.
  - Handles low-fuel/reachability by failing with structured reasons.
  - Supports miner hold mode for hauler handoff (`waitingForHauler`).
  - Full miners classify cargo into self-sell, keep-for-hauler, or jettison.
  - Decision policy extracted to `tasks/mine-policy.ts`.
- `HAUL`
  - Pulls cargo from waiting miners at mining waypoint.
  - Sells hauled goods and returns to station.
  - Decision policy extracted to `tasks/haul-policy.ts`.
- `SELL`
  - Uses reachable-market routing (fuel-aware).
  - Distinguishes reachable-after-refuel vs unreachable-even-at-full-tank.
  - Uses jettison fallback to prevent repeat sell/fail loops for unsellable goods.
  - Decision policy extracted to `tasks/sell-policy.ts`.
- `DELIVER_CONTRACT`
  - Prioritized ahead of non-contract disposal paths.
  - Marks contract cache dirty on successful delivery.
- `REFUEL`
  - Uses reachable fuel source targeting.
  - Attempts DRIFT mode when current mode cannot reach fuel target.
  - Restores CRUISE after successful refuel.
  - Supports local cargo-fuel fallback in maintenance paths.
  - Decision policy extracted to `tasks/refuel-policy.ts`.
- `REPAIR`
  - Navigates and repairs at reachable shipyards.
- `ACQUIRE_PRICING_DATA`
  - SHIP_PROBE satellites are permanently stationed one-per-waypoint as market/shipyard sentinels.
  - Each probe loops a single waypoint forever, keeping pricing data fresh without travel overhead.
  - Probes stationed at shipyards can be preempted to execute PURCHASE tasks, keeping COMMAND free to trade.
  - `deployProbesWithWaypoints` handles assignment in both BOOTSTRAP and GROWTH phases (requires `traderTeamsEnabled`).
  - Probes are prioritised to market waypoints first (by trade volume), then shipyard-only waypoints.
  - One-per-waypoint safeguard is enforced by the `probe_assignments` DB table (unique constraint on probe_symbol; guarded insert on waypoint/system pair).
  - Excess probes (more probes than uncovered waypoints) are sent to the nearest shipyard to be scrapped.
  - Non-probe ships with no better work can still receive a full-system roving ACQUIRE_PRICING_DATA task via `assignScoutFallbackTask` as a last-resort fallback.
- `PURCHASE`
  - Automated shipyard purchasing in bootstrap/growth flows.
- `JETTISON`
  - Explicit unsellable-cargo disposal for non-contract/non-fuel goods.

## Assignment and Policy Highlights

- Maintenance preempts normal work for low fuel/condition.
- Reachability checks gate mining and selling assignments.
- Known sell markets that are unreachable at max fuel are treated as unsellable for that ship.
- Dedicated hauler path allows miners to hold cargo that miners cannot self-sell.
- Dedicated haulers include:
  - explicit role `HAULER`, and
  - threshold-qualified non-miner ships from fleet config.
- BOOTSTRAP purchasing is phase-aware and uses a reduced credit floor
  (`BOOTSTRAP_CREDIT_FLOOR`) to prioritize early fleet growth.
- Team creation is fill-first:
  - existing MINER teams are filled to target composition before new teams are
    created,
  - then new teams follow market saturation and profit-biased placement.

## Failure Telemetry and Backoff

- Ship role rows track bounded failure metadata:
  - `last_failure_key`
  - `last_failure_message`
  - `failure_count`
  - `last_failure_at`
  - `failure_backoff_until`
- Backoff uses exponential delay with config caps:
  - `TASK_FAILURE_BACKOFF_BASE_MS`
  - `TASK_FAILURE_BACKOFF_MAX_MS`
- Failure metadata self-cleans via TTL:
  - `TASK_FAILURE_TTL_MS`
- Failures are surfaced through:
  - `/api/fleet/live`
  - `/api/automation/status`
  - `components/dashboard/FleetLivePanel.tsx`

## Contract Fetch Strategy

- `CONTRACT_CACHE_TTL_MS` controls cache refresh safety window (default 30m).
- Orchestrator reads contracts from in-memory snapshot by default.
- Snapshot is invalidated on successful contract-affecting events:
  - accept
  - deliver
- First access and TTL expiry trigger refresh from API.

## Runtime Safety Notes

- Automation-safe cache invalidation uses `lib/cache/safe-revalidate-tag.ts`.
- Invalid Next static-store cache calls were removed from automation-executed paths.
- Loop startup is guarded for idempotence and self-heals via status/live endpoints.

## Current Open Work

- 2026-06-07 naming standardization applied across extracted task policies:
  - posture action naming now uses `ENSURE_POSTURE` consistently
  - explicit `desiredStatus` is now included in posture decisions
  - removes mixed `DOCK` / `ENSURE_ORBIT` naming from policy layer
- 2026-06-07 travel-action naming standardization applied:
  - refuel policy now uses shared action vocabulary (`TRAVEL`, `ENSURE_POSTURE`, `SET_FLIGHT_MODE`)
  - removed task-specific legacy names (`ORBIT_TO_TRAVEL`, `SET_DRIFT_FOR_RANGE`, `NAVIGATE`, `DOCK_AT_TARGET`)
  - state-machine execution branches now align with the shared policy action terms
- 2026-06-07 hotfix applied: SCAN_MARKET no longer forces post-scan orbit.
- 2026-06-07 hotfix applied: SCAN_MARKET now advances rotation from the
  scanned waypoint index (prevents stale-target re-scan loops).
- 2026-06-07 refactor applied: SCAN_MARKET decision logic extracted to
  `lib/automation/tasks/scan-market-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: SELL and REFUEL decision logic extracted to
  `lib/automation/tasks/sell-policy.ts` and
  `lib/automation/tasks/refuel-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: MINE decision logic extracted to
  `lib/automation/tasks/mine-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: HAUL decision logic extracted to
  `lib/automation/tasks/haul-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: SIPHON decision logic extracted to
  `lib/automation/tasks/siphon-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: SURVEY decision logic extracted to
  `lib/automation/tasks/survey-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: DELIVER_CONTRACT decision logic extracted to
  `lib/automation/tasks/deliver-contract-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: PURCHASE decision logic extracted to
  `lib/automation/tasks/purchase-policy.ts` with focused unit tests.
- 2026-06-07 refactor applied: REPAIR decision logic extracted to
  `lib/automation/tasks/repair-policy.ts` with focused unit tests.
- Validate live behavior that repeated REFUEL failures now increase streaks as expected.
- Add/expand targeted tests for:
  - DRIFT-to-refuel and CRUISE restore behavior.
  - SELL branching for reachable-after-refuel vs unreachable-at-full-tank.
  - Contract snapshot TTL + dirty refresh behavior.

## Operational Checklist for Future Changes

- Keep all thresholds/config in `lib/automation/fleet-config.ts`.
- Add new task metadata to `lib/automation/types.ts` before assignment/execution logic.
- Emit structured failure reasons from task ticks for consistent backoff grouping.
- Update live/status API payloads and dashboard when adding new diagnostics fields.
- Follow policy naming and extraction standards in
  `.opencode/plans/automation-policy-standards.md`.
