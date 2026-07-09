# Phase-Separated Tick Architecture Refactor

**Status**: IMPLEMENTED (2026-07-09) — pending final integration test + docs polish
**Owner**: John + agent session
**Supersedes**: Fix A/B/C in `refuel-recovery-loop-diagnosis.md`

## Motivating problem

Ships were bouncing between REFUEL tasks and idle states because Plan and Execute
phases interleaved within a single tick. Post-`tickShips` Plan phases
(`assignIdleShips`, `assignTradeRoutes`, etc.) were making decisions using stale
`ship.*` state that `tickShips` had already invalidated via API mutations.

## Root cause (architectural)

The orchestrator runs three logically distinct kinds of work each tick:

1. **Snapshot** — fetch fresh state from the API
2. **Plan** — decisions that read state + write DB task assignments (no API mutations)
3. **Execute** — API mutations against SpaceTraders

Today Plan and Execute are interleaved:

```
checkMaintenance (Plan) → tickShips (Execute) → tryPurchaseNextShip (Plan) →
deployProbes (Plan) → assignIdleShips (Plan) → tryLaunchConstruction (Plan) →
assignTradeRoutes (Plan) → tryLaunchExpansion (Plan) → evaluateContracts (Hybrid)
```

Any Plan after Execute risks reading stale state.

## Target architecture

Strict per-tick ordering: **Snapshot → Plan → Execute → tick ends**.

- All decisions run against the top-of-tick Snapshot
- No new decisions run after Execute
- Ships that change state during Execute are re-evaluated on the NEXT tick with a fresh Snapshot
- Type-level enforcement: `PlanContext` doesn't expose `ApiClient`; only `ExecuteContext` does

## Latency tradeoff (accepted)

Ships that complete a task in Execute don't get a new task assigned until the next
tick. With a 5s tick that's a ~5s hitch per task transition. Confirmed acceptable.

## Phase call classification (from audit)

Only ONE genuine violation exists today:

- `evaluateContracts` directly POSTs `/my/contracts/{id}/accept` and `.../fulfill` — Hybrid, needs splitting.

Everything else classified cleanly:

- Plan: `prewarmWaypointCaches`, `emitRoutingDiagnostics`, `electCommandShip`,
  `detectPhase`, `checkMaintenance`, `tryPurchaseNextShip`, `deployProbes`,
  `assignIdleShips`, `tryLaunchConstruction`, `assignTradeRoutes`, `tryLaunchExpansion`
- Execute: `tickShips`

`tryPurchaseNextShip`, `tryLaunchConstruction`, `tryLaunchExpansion` — despite
their names — only write fleet tasks to DB. The actual API mutation happens next
tick when `tickShips` picks up the task. Nice.

## Rollout plan

- **Phase 0** — Introduce `TickSnapshot`, `PlanContext`, `ExecuteContext` types
- **Phase 1** — Reorder growthTick/bootstrapTick; assignIdleShips uses top-of-tick idle;
  delete `purchaseCompletedThisTick`; migrate signatures to enforce Plan/Execute typing
- **Phase 2** — Split `evaluateContracts` into `planContractOps` + `executeContractOps`;
  new `contract_intents` DB table
- **Phase 3** — Consolidate `/my/agent` GETs (currently 3 inline calls) — read snapshot.agent
- **Phase 4** — Delete belt-and-braces `isWaypointReachableWithCurrentFuel` in task-assigners;
  add full-tank short-circuit in `performRefuel`
- **Phase 5** — Documentation: revise `fleet-orchestration.md`, mark
  `refuel-recovery-loop-diagnosis.md` superseded, update `ARCHITECTURE.md` Automation section
- **Phase 6** — Tests: unit for Plan/Execute separation; integration for REFUEL→SELL across ticks

## Open decisions (locked)

- Q1 Latency: acceptable (~5s per transition)
- Q2 Growth-loop purchases: keep 1-fleet-wide-per-tick; TRADE purchases per-ship unchanged
- Q3 checkMaintenance stays in Plan (unchanged)
- Q4 Type-level Plan/Execute enforcement (PlanContext without client)
- Q5 Rollout: dealer's choice — going with staged phases as above
- Q6 Everything conforms; docs updated
- Q7 Mid-execute `/my/agent` GET in `tickTrade` stays for now (flagged for future
  work: coordinated purchase budgeting across ships in one tick)
- Q8 Docs live in `.opencode/`
- Q9 New `contract_intents` table (cleaner than mixing into `contract_state`)
- Q10 Ship it — no feature flag

## Files touched (running list)

Track here as implementation progresses.

- [x] `lib/automation/tick-context.ts` (new) — TickSnapshot, PlanContext, ExecuteContext,
      `getMutatingApiClient`, `getReadApiClient`, `makePlanContext`, `makeExecuteContext`
- [x] `lib/automation/types.ts` — `TickContext` now a deprecated alias for `PlanContext`
- [x] `lib/automation/automation-loop.ts` — builds snapshot (ships + agent + busy set),
      constructs PlanContext
- [x] `lib/automation/fleet-orchestrator/index.ts` — Plan→Execute ordering in growthTick +
      bootstrapTick; deleted `purchaseCompletedThisTick`; construct ExecuteContext at
      `tickShips` / `executeContractOps` boundaries; removed inline `/my/agent` GET
- [x] `lib/automation/fleet-orchestrator/tick-ships.ts` — typed with ExecuteContext;
      removed `TickShipsResult` return
- [x] `lib/automation/fleet-orchestrator/purchase.ts` — removed inline `/my/agent` GET;
      reads `ctx.snapshot.agent.credits`
- [x] `lib/automation/fleet-orchestrator/expansion-trigger.ts` — same; removed inline GET
- [x] `lib/automation/fleet-orchestrator/task-assigners.ts` — deleted belt-and-braces
      `isWaypointReachableWithCurrentFuel` check
- [x] `lib/automation/fleet-orchestrator/contracts.ts` — split into `planContractOps` +
      `executeContractOps`; queues to `contract_intents`
- [x] All 11 task handlers under `lib/automation/ship-state-machine/tasks/*.ts` — typed
      with ExecuteContext; use `getMutatingApiClient(ctx)`
- [x] `lib/automation/ship-state-machine/index.ts` — dispatcher typed with ExecuteContext
- [x] `lib/automation/ship-state-machine/shared/navigation.ts` — ExecuteContext
- [x] `lib/automation/ship-state-machine/shared/sell-execution.ts` — ExecuteContext
- [x] `lib/automation/ship-state-machine/shared/unsellable-cargo.ts` — ExecuteContext
- [x] `lib/automation/ship-state-machine/tasks/refuel.ts` — full-tank short-circuit added
- [x] `lib/db/schema.ts` — added `contract_intents` table
- [x] `lib/db/client.ts` — CREATE TABLE for `contract_intents`
- [x] `lib/db/contract-intents.ts` (new) — DB helpers for contract intents
- [x] `.opencode/ARCHITECTURE.md` — rewrote Automation → Tick loop section
- [x] `.opencode/plans/fleet-orchestration.md` — rewrote for new architecture
- [x] `.opencode/plans/refuel-recovery-loop-diagnosis.md` — marked superseded
- [ ] Tests to add — integration test for REFUEL→SELL across ticks

## Session resume notes

If the session dies mid-refactor, restart at the last checked box above. Each
phase should leave the codebase compiling + passing existing tests before moving on.
