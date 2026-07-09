# Fleet Orchestration System

## Status: ACTIVE — phase-separated tick architecture (2026-07-09)

This document reflects the current automation architecture implemented in:

- `lib/automation/automation-loop.ts`
- `lib/automation/tick-context.ts` — Plan/Execute type separation
- `lib/automation/fleet-orchestrator/*` (index, maintenance, purchase, tick-ships, contracts, …)
- `lib/automation/ship-state-machine/**`
- `lib/db/fleet.ts`, `lib/db/contract-intents.ts`

For the type-level enforcement design, see `.opencode/plans/phase-separated-tick-refactor.md`.
For task-policy standards, see `.opencode/plans/automation-policy-standards.md`.

## Core Runtime Model

Server-side daemon loop with a strict per-tick discipline:

```
SNAPSHOT → PLAN (many phases, DB writes only) → EXECUTE (tickShips + executeContractOps)
```

- Every tick starts by fetching `GET /my/ships` and `GET /my/agent` and building an
  immutable `TickSnapshot`.
- All Plan phases run against that snapshot only — they never re-read state mid-tick.
- All API mutations happen in Execute phases, which receive an `ExecuteContext` (a
  compile-time marker that gates access to mutating client helpers).
- Ships whose task completes during Execute are reassigned on the **next** tick, from
  a fresh snapshot — never the same tick.
- API client is centralized and rate-limit aware.
- Contract state is cached in-memory with event-driven invalidation + TTL refresh.

The compile-time enforcement is captured in `lib/automation/tick-context.ts`:

- `PlanContext` — carries snapshot + token; used by Plan phases; cannot obtain a
  mutating API client.
- `ExecuteContext extends PlanContext` — adds a `canMutate: true` marker; the ONLY way
  to reach `getMutatingApiClient(ctx)`.

## Hierarchy (Role -> Task -> Action)

- Role layer (strategic):
  - Persistent `ShipRole` intent (`COMMAND`, `TRADER`, `HAULER`, `BEACON`, `IDLE`, …)
  - Determines default task families and fallback priorities.
  - `BEACON` role is used exclusively by SHIP_PROBE sentinels stationed at markets/shipyards.
- Task layer (operational):
  - `FleetTaskType` objective (`TRADE`, `SELL`, `REFUEL`, `ACQUIRE_PRICING_DATA`, …)
  - Stored in `fleet_tasks` with metadata and lifecycle status.
- Action layer (atomic):
  - One concrete mutation/posture step per tick (dock/orbit/navigate/sell/refuel/…)
  - Encoded in task policy decisions + state-machine execution.

Task policies live in `lib/automation/tasks/*-policy.ts` — pure decision functions per
`.opencode/plans/automation-policy-standards.md`.

## Tick Phase Ordering

### `growthTick` (post-bootstrap steady state)

Plan (in order):

1. `prewarmWaypointCaches` — fetch waypoints for uncached systems
2. `emitRoutingDiagnostics` — DRIFT usage + fuel source inventory logging
3. `electCommandShip` — pick COMMAND if none set
4. `detectPhase` — decide BOOTSTRAP vs GROWTH (this branch)
5. `checkMaintenance` — REFUEL/REPAIR preemption
6. `deployProbes` — station uncovered market probes
7. `assignIdleShips` — SELL / DELIVER_CONTRACT / JETTISON / MARKET_SCAN
8. `tryPurchaseNextShip` — queue PURCHASE task (executes next tick via tickShips)
9. `tryLaunchConstruction` (expansion-gated) — assign CONSTRUCT_JUMP_GATE to COMMAND
10. `assignTradeRoutes` — TRADE tasks to idle TRADER ships
11. `tryLaunchExpansion` (expansion-gated, skipped if construction just launched)
12. `planContractOps` (every 20 ticks) — write accept/fulfill intents to `contract_intents`

Execute:

13. `tickShips` — advance each ship's task by one step (single API mutation per ship)
14. `executeContractOps` — process rows from `contract_intents` (accept/fulfill POSTs)

### `bootstrapTick` (pre-first-purchase / early growth)

Same phase set, minus the expansion gates, plus `planContractOps` runs every tick
(contracts change fast during bootstrap).

## Task Coverage (Implemented)

- `TRADE` — buy-and-sell loop; supports supplemental cargo fills and circuit routing.
- `SELL` — dispose of cargo at best net market; falls back to JETTISON when no market
  accepts.
- `JETTISON` — explicit disposal for unsellable non-contract cargo.
- `DELIVER_CONTRACT` — prioritized ahead of non-contract disposal; marks contract cache
  dirty on successful delivery.
- `REFUEL` — maintenance-triggered or route-planned; supports FUEL cargo, market refuel,
  and short-circuits when the tank is already full.
- `REPAIR` — navigates and repairs at reachable shipyards.
- `ACQUIRE_PRICING_DATA` — SHIP_PROBE sentinels stationed one-per-waypoint; also usable
  as a fallback roving task for stuck haulers.
- `PURCHASE` — automated shipyard purchasing (delegated to stationed probe when available).
- `SCAN_MARKET` — one-off market pricing refresh.
- `ESTABLISH_SYSTEM` — COMMAND jump + probe deployment in a new system.
- `CONSTRUCT_JUMP_GATE` — COMMAND supplies materials to build the gate.
- `SCRAP` — dispose of excess probes at a shipyard.

## Assignment and Policy Highlights

- Maintenance preempts normal work for low fuel/condition.
- Reachability checks gate mining and selling assignments.
- The route planner (A*, with Dijkstra fallback) uses fuel-aware multi-hop routing;
  callers trust the planner's result rather than layering additional single-hop guards
  on top (the removed belt-and-braces `isWaypointReachableWithCurrentFuel` check).
- Dedicated hauler path allows miners to hold cargo miners cannot self-sell.
- Dedicated haulers: explicit role `HAULER`, OR threshold-qualified non-miner ships from
  fleet config.
- BOOTSTRAP purchasing is phase-aware and uses `BOOTSTRAP_CREDIT_FLOOR`.
- Team creation fills existing MINER teams to target composition before creating new
  ones; new teams follow saturation + profit-biased placement.

## Failure Telemetry and Backoff

- Ship role rows track bounded failure metadata (`last_failure_key`, `failure_count`,
  `last_failure_at`, `failure_backoff_until`).
- Exponential backoff with `TASK_FAILURE_BACKOFF_BASE_MS` / `TASK_FAILURE_BACKOFF_MAX_MS`.
- Failure metadata self-cleans via `TASK_FAILURE_TTL_MS`.
- Surfaced through `/api/fleet/live`, `/api/automation/status`, and
  `components/dashboard/FleetLivePanel.tsx`.

## Contract Handling

- `CONTRACT_CACHE_TTL_MS` (30 min) controls the snapshot refresh window.
- `getContractsSnapshot` returns a cached snapshot; refreshes when dirty or stale.
- Cache is invalidated on successful `accept` / `deliver` / `fulfill` events.
- `planContractOps` (Plan) decides which contracts to accept/reject/fulfill; writes
  intent rows to `contract_intents`. Never POSTs to the API.
- `executeContractOps` (Execute) reads those intents, POSTs `/accept` or `/fulfill`,
  persists local state, and deletes the intent row. On error the row is left for retry.

## Runtime Safety Notes

- Automation-safe cache invalidation uses `lib/cache/safe-revalidate-tag.ts`.
- Loop startup is guarded for idempotence and self-heals via status/live endpoints.
- The `PlanContext` / `ExecuteContext` split makes it impossible for a Plan phase to
  accidentally reach a mutating API helper — the TypeScript compiler catches it at edit
  time.

## Operational Checklist for Future Changes

- Keep thresholds/config in `lib/automation/fleet-config.ts`.
- Add new task metadata to `lib/automation/types.ts` before assignment/execution logic.
- Emit structured failure reasons from task ticks for consistent backoff grouping.
- Update live/status API payloads and dashboard when adding new diagnostics fields.
- Follow policy naming and extraction standards in
  `.opencode/plans/automation-policy-standards.md`.
- **When adding a new orchestrator phase:** classify it as Plan or Execute at design time.
  Plan phases receive `PlanContext`; Execute phases receive `ExecuteContext`. If in doubt,
  Plan (read snapshot + write DB) is almost always what you want — API mutations should
  flow through `tickShips` (via a fleet task) or `executeContractOps` (via a contract
  intent).
- **Never call `createApiClient(ctx.token)` directly from automation code.** Use
  `getMutatingApiClient(ctx: ExecuteContext)` for mutations. For GET-only reads from
  helpers already typed with `PlanContext`, prefer routing through the snapshot; if a
  fresh GET is truly needed, use `getReadApiClient(ctx)`.
