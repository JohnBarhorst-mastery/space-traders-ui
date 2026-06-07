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

## Task Coverage (Implemented)

- `MINE`
  - Extract flow supports survey-aware extraction.
  - Handles low-fuel/reachability by failing with structured reasons.
  - Supports miner hold mode for hauler handoff (`waitingForHauler`).
  - Full miners classify cargo into self-sell, keep-for-hauler, or jettison.
- `HAUL`
  - Pulls cargo from waiting miners at mining waypoint.
  - Sells hauled goods and returns to station.
- `SELL`
  - Uses reachable-market routing (fuel-aware).
  - Distinguishes reachable-after-refuel vs unreachable-even-at-full-tank.
  - Uses jettison fallback to prevent repeat sell/fail loops for unsellable goods.
- `DELIVER_CONTRACT`
  - Prioritized ahead of non-contract disposal paths.
  - Marks contract cache dirty on successful delivery.
- `REFUEL`
  - Uses reachable fuel source targeting.
  - Attempts DRIFT mode when current mode cannot reach fuel target.
  - Restores CRUISE after successful refuel.
  - Supports local cargo-fuel fallback in maintenance paths.
- `REPAIR`
  - Navigates and repairs at reachable shipyards.
- `SCAN_MARKET`
  - Probe/scout market freshness rotation with next-tick scheduling.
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
