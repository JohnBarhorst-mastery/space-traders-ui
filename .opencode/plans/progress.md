# Space Traders UI — Progress Notes

## Project

Next.js 16.2.7 app for playing space-traders.io. Fresh install with TypeScript, Tailwind v4, Geist fonts.

OAS spec at project root: `space-traders-oas.json` (OpenAPI 3.0.1, 78 schemas, 60 paths, SpaceTraders v2.3.0).

## Completed

### 53. Contract automation — Phase 3: smart accept + upfront strategy

- **Scope**: Replaces the mining-era `shouldAcceptContract` heuristic (compared
  contract payout to _sell prices_ of mineable goods — meaningless post-mining
  removal) with a real buy-to-fulfill valuation modeling market acquisition
  cost, route fuel, deadline, and margin. Gated behind
  `settings.contracts.enabled && settings.contracts.autoAccept`. Default: off.
- **Grill decisions** (from Phase 3 plan interview):
  1. **No legacy fallback** — `shouldAcceptContract` and its test file deleted;
     `rankMinableGoods` retained as dormant code (was the only caller).
  2. **REJECTED contracts stick** until server withdraws the offer (orphan-prune
     in `reconcileFromServer` handles cleanup). No market-refresh re-eval this
     phase.
  3. **`credit_events.ship_symbol = "CONTRACT"` sentinel** for accept events
     (column is NOT NULL and no ship is attributable to a contract accept).
  4. **UPFRONT_ONLY** stores `projectedNetProfit = onAccepted, projectedCost = 0`
     for post-mortem clarity.
- **New module** (`lib/automation/contracts/acquisition.ts`):
  `findCheapestAcquisitionInReach(tradeSymbol, destinationSymbol, systemSymbol,
  resetDate): AcquisitionPlan | null`. Iterates in-system marketplaces, filters
  to `EXPORT`/`EXCHANGE` snapshots for the good, validates reachability to the
  contract destination via `planSameSystemRoute` (`navigation/route-planner.ts`)
  using a hypothetical fuel-full hauler (capacity 1200, CRUISE). Selects the
  plan with the lowest `unitPurchasePrice`; ties broken by lower `fuelCost`,
  then lex source-waypoint symbol. Returns `null` if no viable path. Cross-system
  acquisition via jump gate is deferred.
- **New module** (`lib/automation/contracts/valuation.ts`): pure
  `evaluateContract(contract, ctx, systemSymbol): AcceptDecision`. Implements
  the decision tree from the plan doc §Phase 3 verbatim. Returns one of
  `REJECT { reason }`, `ACCEPT_FOR_FULFILL { projectedNetProfit, projectedCost,
  acquisitionPlans }`, or `ACCEPT_UPFRONT_ONLY { onAcceptedCredits, expiresAt }`.
- **Rewired `fleet-orchestrator/contracts.ts`**:
  - Removed `rankMinableGoods` + `shouldAcceptContract` imports.
  - Added `shouldRunAutoAccept(ctx)` gate helper (checks `enabled && autoAccept`);
    when off, `evaluateContracts` skips the accept path entirely — users still
    accept manually via the UI.
  - New `filterEvaluableOffered(offered, rejectedIds)` skips contracts we've
    locally-recorded REJECTED (fetched via `listContractsByStatus(["REJECTED"])`).
  - For each evaluable offer, calls `evaluateContract`; branches:
    - `REJECT` → `recordRejection({ contract, reason })` + info log.
    - `ACCEPT_FOR_FULFILL` → POST `/accept` → `recordAccept({ strategy: "FULFILL",
      projectedNetProfit, projectedCost })` + `recordCreditEvent({ eventType:
      "CONTRACT", shipSymbol: "CONTRACT", creditDelta: onAccepted, creditsAfter:
      agent.credits })`.
    - `ACCEPT_UPFRONT_ONLY` → POST `/accept` → `recordAccept({ strategy:
      "UPFRONT_ONLY", projectedNetProfit: onAccepted, projectedCost: 0 })` +
      credit event.
  - All state-write paths are best-effort try/catch — the loop never breaks on
    persistence failure.
- **Deleted**: `shouldAcceptContract` from `lib/automation/trade-valuation.ts`
  and its test file `__tests__/lib/automation/trade-valuation.test.ts` (9
  tests). `rankMinableGoods` remains with a deprecation comment noting it is
  currently unused.
- **Testing** (+24 net new tests, 210 total):
  - `__tests__/lib/automation/contracts/acquisition.test.ts` (11 tests):
    empty-cache/missing-dest/no-market/no-snapshot rejects; cheapest-by-price
    selection; EXCHANGE goods accepted; tie-breaks by fuel; MARKETPLACE-trait
    filter enforced; source==destination → 0 fuel; invalid price/volume
    skipped; refuel-stop field default.
  - `__tests__/lib/automation/contracts/valuation.test.ts` (11 tests): full
    decision-matrix — no-deliver-terms, no-acquisition-path (with & without
    upfront), deadline too close, negative net profit, margin below threshold,
    happy-path single-term with correct projections, multi-term aggregation,
    fuel exclusion via `includeFuelCostInMargin=false`, UPFRONT_ONLY happy
    path, UPFRONT_ONLY rejects on low upfront or too-far deadline.
  - `__tests__/lib/automation/contract-state/index.test.ts` (+3): `recordRejection`
    describe block — transitions to REJECTED, stores reason, preserves
    projections, forces strategy=null.
  - `__tests__/lib/automation/fleet-orchestrator/contracts.test.ts` (+7):
    `shouldRunAutoAccept` gate (4 cases across toggle combinations) +
    `filterEvaluableOffered` (3 cases).
- **UI**: none. Settings section shipped in Phase 2; Phase 3 only adds
  behavior behind the existing toggles.
- Validation: `yarn tsc --noEmit` ✅, `yarn test` 210/210 pass.
- **Not yet implemented (Phase 4+)**: synthetic contract trade routes (buy-to-
  fulfill injection into `trade-route-policy`), SELL protection for contract
  goods, auto-negotiate loop, deliver/fulfill credit_events writes.

### 52. Contract automation — Phase 2: settings section + local state manager (scaffolding, no behavior change)

- **Scope**: Adds the infrastructure Phases 3–5 will consume — no policy changes yet. Master
  `settings.contracts.enabled` defaults to `false`; when off (default) only the Phase 1 fulfill
  sweep runs, and all Phase 3+ consumers read the same durable state we'd already be tracking.
- **Settings** (`lib/settings/sections/contracts.ts`, `types.ts`, `index.ts`): New
  `ContractsSettings` section with `enabled`, `autoAccept`, `autoNegotiate`, `autoBuyToFulfill`,
  `minMargin` (default 0.15), `minHoursBeforeDeadline` (12), `includeFuelCostInMargin`,
  `upfrontOnlyStrategy` (false), `upfrontOnlyMinCredits` (20k), `upfrontOnlyMaxDeadlineHours` (24).
  Wired into `AutomationSettings`, `DEFAULT_SETTINGS`, `mergeWithDefaults`.
- **DB tables** (`lib/db/schema.ts` + `client.ts`):
  - `contract_state` — one row per contract with `status` (OFFERED | ACCEPTED | FULFILLED |
    EXPIRED | ABANDONED | REJECTED), lifecycle timestamps, per-contract payment values,
    `strategy` (FULFILL | UPFRONT_ONLY), and projection fields for post-mortem analysis
  - `contract_term_state` — composite PK on (contractId, tradeSymbol, destinationSymbol);
    stores `unitsRequired`/`unitsFulfilled` (server truth). In-flight units are derived
    per-tick, not persisted.
  - Indexes on `status` and `trade_symbol` for common query patterns.
- **CRUD helpers** (`lib/db/contracts.ts`): `upsertContractState`, `upsertContractTerm`,
  `getContractStateRow`, `listContractsByStatus`, `getContractTermRows`,
  `getAcceptedContractTermRows`, `updateContractStatus`, `deleteContractState`,
  `markContractsExpiredIfPastDeadline` (bulk-transition ACCEPTED/OFFERED past deadline to
  EXPIRED).
- **State manager** (`lib/automation/contract-state/index.ts`): Business-logic wrapper.
  Public API: `reconcileFromServer` (sync local rows to server snapshot with orphan pruning
  for OFFERED/REJECTED/ABANDONED but not ACCEPTED — defensive), `recordAccept` (stores
  strategy + projections), `recordDelivery` (per-term update, no status change),
  `recordFulfill` (transition to FULFILLED + stamp), `recordNegotiation` (creates OFFERED),
  `recordRejection` (persists reason, prevents re-eval), `markExpiredIfPastDeadline`,
  `getOutstandingNeeds` (multi-term-aware pricePerUnit = onFulfilled / totalUnits, filters
  UPFRONT_ONLY), `canReserveUnits` (caps at unfulfilled remaining), status-projection helper
  with precedence: server-fulfilled → server-accepted → expired → preserved-local-reject-or-abandon → offered.
- **Wired into loop**: `evaluateContracts` now calls `reconcileFromServer(contracts)` +
  `markExpiredIfPastDeadline(now)` at the top of every invocation. `deliver-contract.ts`
  calls `recordDelivery` after each delivery response and `recordFulfill` after successful
  fulfill. Sweep-fulfilled contracts also mirror to `recordFulfill`. All errors are
  best-effort — the local state cannot break the automation loop.
- **UI**: New "Contracts" section added to `components/dashboard/SettingsForm.tsx`, following
  the existing SectionCard pattern. Exposes all 10 settings with dirty-state tracking and
  section-scoped save; reset-to-defaults clears the dirty flag.
- **Testing**: 30 new unit tests in `__tests__/lib/automation/contract-state/index.test.ts`
  cover `projectStatus` (9 cases including local-preservation and server-precedence),
  `parseIsoOrNull`, reconcile lifecycle (new row / persistence / orphan pruning / accepted
  ghost preservation / rejected pruning), record{Accept,Delivery,Fulfill}, `getOutstandingNeeds`
  (single-term, multi-term price distribution, fully-delivered exclusion, UPFRONT_ONLY
  exclusion, offered-not-included), `canReserveUnits` cap behavior, and
  `markExpiredIfPastDeadline`. DB layer is mocked (`vi.mock('@/lib/db/contracts')`) with an
  in-memory map so tests are pure.
- Validation: `yarn tsc --noEmit` ✅, `yarn test` 186/186 pass (30 new + 156 pre-existing).
- **Not yet implemented (Phase 3+)**: Valuation using `onAccepted` + market buy prices,
  synthetic trade routes injecting contract destinations, SELL protection for contract goods,
  auto-negotiate loop, `credit_events` writes on accept/deliver/fulfill.

### 51. Contract automation — Phase 1: auto-fulfill delivered contracts (bug fix)

- **Root cause**: `deliver-contract.ts` computed `isFulfilled` locally after the final delivery
  but never posted `POST /my/contracts/{id}/fulfill`. `onFulfilled` credits sat unclaimed on the
  server until a user clicked the "Fulfill" button in the UI. Grep confirmed the fulfill
  endpoint was called from exactly one place — the manual server action in
  `lib/actions/contracts.ts:45`.
- **Plan**: See `.opencode/plans/contract-automation.md` for the full six-phase rollout.
  Phase 1 is a standalone always-on bug fix; Phases 2–6 introduce a Contracts settings section
  with valuation, buy-to-fulfill trade route injection, SELL protection, and auto-negotiate,
  all gated behind `settings.contracts.enabled` (default `false`).
- **Fix 1** (`lib/automation/ship-state-machine/tasks/deliver-contract.ts`): After a delivery
  where every term reaches `unitsFulfilled >= unitsRequired`, immediately `POST /fulfill`.
  On success: fire `ctx.onContractStateChanged`, invalidate `my-contracts` + `my-agent` cache
  tags, log `onFulfilledCredits`. On failure: log warn (the sweep will retry). Delivery task
  still returns `"complete"` either way — the delivery itself succeeded.
- **Fix 2** (`lib/automation/fleet-orchestrator/contracts.ts`): New
  `sweepFulfillableContracts(ctx, contracts)` runs at the top of `evaluateContracts` on every
  cadence (every tick in bootstrap, every 20 ticks in growth). Catches drift between deliver
  and fulfill from prior versions, crashes between the two calls, or manual UI deliveries that
  never fulfilled. Runs unconditionally — this is a bug fix, not new feature functionality.
- **Testing**: New `__tests__/lib/automation/fleet-orchestrator/contracts.test.ts` covers the
  pure filter logic (`contractIsFullyDelivered`, `findFulfillableContracts`) with 12 unit
  tests spanning offered/accepted/fulfilled/partial/no-terms/multi-term cases.
- Validation: `yarn tsc --noEmit` ✅, `yarn test` 156/156 pass (12 new + 144 pre-existing).

### 50. Fix trade sell loop — trade volume overflow + reroute back to same waypoint

- **Root cause**: `executeSellAction` sent all cargo units in a single API call
  (`cargoItem.units`). SpaceTraders rejects transactions exceeding `tradeVolume` per call.
  Ships at X1-G62-H57 (tradeVolume=6) carrying 7–15 units of SHIP_PARTS/SHIP_PLATING hit
  this every tick.
- **Compounding bug A**: `shouldJettisonAfterSellError` matched "trade volume" errors and
  routed to `handleUnsellableGood`. Rerouting is wrong — the market accepts the good; it
  just needs smaller batches.
- **Compounding bug B**: `getBestNetSellMarketForCargo` gave the current waypoint a fuel cost
  of 0 (already there), making it always the highest-ranked reroute target. New H57 leg
  appended → ship advances through empty prior leg → tries same sell → fails again → hundreds
  of empty H57 legs accumulated in task metadata.
- **Fix 1** (`executeSellAction`): Added a live market fetch (mirrors `executeBuyAction`)
  before every sell. If the good is absent from live data → reroute. Otherwise cap
  `unitsToSell = min(cargoItem.units, liveGood.tradeVolume)` (fallback: snapshot tradeVolume,
  then uncapped). Only remove the SELL action from the leg when cargo reaches zero — leaving
  it in place for subsequent batch ticks.
- **Fix 2** (`handleUnsellableGood`): Passes `excludeWaypointSymbols: [ship.nav.waypointSymbol]`
  to `getBestNetSellMarketForCargo` so the current (failed) market is never the reroute target.
  Caps rerouted sell leg units to the target market's snapshot tradeVolume.
- **Fix 3** (`getBestNetSellMarketForCargo`): Added optional `excludeWaypointSymbols?: string[]`
  parameter; skips those waypoints during ranking.
- Validation: `yarn tsc --noEmit` ✅

### 49. Fix MINER initial positioning — DRIFT for new drones + block ACQUIRE_PRICING_DATA fallback

- **Root cause A**: `ASSIGNABLE_SCOUT_ROLES` in `scout-assignment.ts` included `"MINER"` and `"SIPHONER"`. After 3 idle ticks with `NO_MINABLE_WAYPOINT`, `handleIdleShip` escalated to `assignScoutFallbackTask`, which assigned `ACQUIRE_PRICING_DATA`. Producers must never do pricing runs.
- **Root cause B**: `createAndAssignMineTask` in `task-assigners.ts` (team path) called `canShipReachWaypointWithFuelCapacity(ship, targetWp, ship.fuel.capacity)` using the ship's **current position**. MINING_DRONEs have only 80 fuel capacity (CRUISE cost = distance). A freshly-purchased drone at a shipyard may be >80 units from the team's `primaryMiningWaypoint` → check fails → task not assigned → silent failure → idle escalation → ACQUIRE_PRICING_DATA.
- **Fix 1** (`lib/automation/fleet-orchestrator/scout-assignment.ts`):
  - Removed `"MINER"` and `"SIPHONER"` from `ASSIGNABLE_SCOUT_ROLES`.
  - Extended the guard in `assignScoutFallbackTask` from `roleHint === "HAULER"` to also block `"MINER"` and `"SIPHONER"`, with a comment explaining the policy.
- **Fix 2** (`lib/automation/fleet-orchestrator/task-assigners.ts`):
  - Removed the early `return false` in the team path when fuel capacity check fails.
  - Replaced it with a `logger.info` noting DRIFT is needed — the MINE task executor handles the mode switch.
  - Added `logger.warn` for the silent `!targetWp` early-return so waypoint-cache misses surface in logs.
- **Fix 3** (`lib/automation/ship-state-machine/tasks/mine.ts`):
  - In the TRAVEL case, before calling `advanceTravelToWaypoint`, added a check: if the drone is not in DRIFT mode AND the CRUISE fuel needed exceeds `ship.fuel.capacity`, call `PATCH /my/ships/{symbol}/nav` to switch to DRIFT mode, log it, and return "continue". On the next tick, the `/navigate` call uses DRIFT (cost = 1 fuel), and the drone reaches its mining waypoint regardless of initial distance.
  - Added imports: `getCachedSystemWaypoints`, `calcDistance`, `calcFuelCost`, `extractApiErrorMeta`, `failedTick`.
- Validation: `npx tsc --noEmit` ✅ (pre-existing phase.test.ts errors only).

### 48. Fix COMMAND idle when credit reserve blocks purchase + GROWTH_CREDIT_FLOOR

*(Deferred — the JBARHORST-A issue takes priority; COMMAND became active once the phase was confirmed as GROWTH and credits accumulated. Will revisit if COMMAND goes idle again after the fleet grows past 10 ships.)*

### 47. Fix HAULER SELL-phase stuck when cargo contains non-sellable items (JBARHORST-8)
- Root cause: `classifyMinerTeamCargo` puts items not buyable at the team's base market into `jettisonSymbols`. When the hauler arrived at the sell market IN_ORBIT with free capacity (not full), `shouldCollectBeforeDelivery` was `true` (miners still active), which gated the jettison check. The ship would then dock (`ENSURE_POSTURE DOCKED`). Once docked, `hasSellableCargo = false` caused `decideHaulStep` to return `{ kind: "WAIT" }`, which silently returned `"continue"` with no action and no logging — permanent silent loop.
- Fix 1 (`lib/automation/ship-state-machine/tasks/haul.ts`):
  - Replaced `if (!shouldCollectBeforeDelivery)` jettison guard with `canJettisonHere`:
  - `canJettisonHere = ship.nav.status === "IN_ORBIT" && (!shouldCollectBeforeDelivery || ship.nav.waypointSymbol === meta.sellMarket)`
  - This allows jettison any time the ship is IN_ORBIT at the sell market, regardless of remaining capacity. Non-sellable cargo is now jettisoned before docking so sell always has sellable items or an empty hold.
- Fix 2 (`lib/automation/tasks/haul-policy.ts`):
  - When `shouldSell = true`, DOCKED at sell market, `hasSellableCargo = false`, `nonFuelCargoUnits > 0`: return `ENSURE_POSTURE (IN_ORBIT)` instead of `WAIT`. This handles restart/edge cases where the ship is already docked with non-sellable cargo — it undocks so Fix 1 can run on the next tick.
- Added tests in `__tests__/lib/automation/haul-policy.test.ts`:
  - DOCKED at sell market, non-sellable cargo only → `ENSURE_POSTURE IN_ORBIT` (not WAIT)
  - DOCKED at sell market, empty hold → TRAVEL to mining waypoint
- Validation:
  - `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/market-intelligence.test.ts __tests__/lib/automation/purchase-orchestrator.test.ts` ✅ (34 tests)
  - `npx tsc --noEmit` ✅

### 46. COMMAND hauling handoff to permanent team HAULER
- Updated `coordinateHaulers(...)` in `lib/automation/fleet-orchestrator/index.ts` so COMMAND hauling is truly last-resort during team build-up.
- New behavior:
  - If a producer waypoint's team has a permanent HAULER member in `fleet_team_members`, COMMAND is no longer kept as that waypoint's hauler.
  - Any active COMMAND `HAUL` task for that waypoint is failed/cleared, allowing immediate reassignment to the team HAULER.
  - When assigning new haulers:
    - teams with a permanent HAULER member only select from those team HAULER ships,
    - teams without a permanent HAULER prefer non-COMMAND candidates first and COMMAND only as fallback.
- This keeps COMMAND available for expansion/intel work once a team is fully staffed.
- Validation:
  - `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/market-intelligence.test.ts __tests__/lib/automation/purchase-orchestrator.test.ts` ✅

### 45. Fleet automation UI role mismatch fix for team-assigned haulers
- Fixed status/live API role presentation when `ship_roles.role` is stale `IDLE` but the ship is team-assigned with active work.
- Updated:
  - `app/api/automation/status/route.ts`
  - `app/api/fleet/live/route.ts`
- Both routes now compute displayed role as:
  - persisted `ship_roles.role` when non-`IDLE`, otherwise
  - fallback to team membership role (`teamMemberRole`) when available.
- This prevents HAULER team members with active tasks from showing as `IDLE` in automation/fleet UI role badges.
- Validation:
  - `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/market-intelligence.test.ts __tests__/lib/automation/purchase-orchestrator.test.ts` ✅
  - `npx tsc --noEmit` ⚠️ existing unrelated errors remain in `__tests__/lib/automation/phase.test.ts`.

### 44. Remove ACQUIRE_PRICING_DATA fallback from HAULER paths
- Updated fallback assignment guard in `lib/automation/fleet-orchestrator/scout-assignment.ts`:
  - `assignScoutFallbackTask(...)` now returns `false` when `roleHint === "HAULER"`.
  - Removed `"HAULER"` from `ASSIGNABLE_SCOUT_ROLES`.
- Updated orchestrator idle handling in `lib/automation/fleet-orchestrator/index.ts`:
  - Dedicated/role hauler contexts now skip pricing-intel fallback assignment in idle branch.
  - Idle escalation in `handleIdleShip(...)` now excludes dedicated/role hauler contexts from scout fallback assignment.
  - Haulers remain in `HAULER_WAITING_PICKUP`/idle behavior until producer work is available.
- Documented policy in `.opencode` plans:
  - `/.opencode/plans/miner-team-system-plan.md`
  - `/.opencode/plans/siphon-team-system-plan.md`
  - pricing intel fallback is SCOUT/COMMAND only.
- Validation:
  - `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/market-intelligence.test.ts __tests__/lib/automation/purchase-orchestrator.test.ts` ✅
  - `npx tsc --noEmit` ⚠️ existing unrelated errors remain in `__tests__/lib/automation/phase.test.ts`.

### 43. MINER team docs update — HAULER net sell routing behavior
- Updated `.opencode/plans/miner-team-system-plan.md` to document new HAULER runtime sell behavior for miner teams.
- Documented locked-rule behavior:
  - HAUL still prioritizes local contract delivery when deliverable.
  - Otherwise HAUL picks best in-system market by estimated net credits (sale value minus estimated loop fuel cost).
  - Falls back to team/base sell market when pricing intel is missing.
- Documented implementation anchors:
  - `lib/automation/market-intelligence.ts#getBestNetSellMarketForCargo`
  - `lib/automation/ship-state-machine/tasks/haul.ts`
  - `lib/automation/tasks/haul-policy.ts`
- Added clarification in docs that refining remains capability-gated by installed modules, and current mining drones lack cargo capacity for refine batches.

### 42. Graceful shutdown wiring for automation loop (Ctrl+C)
- Updated `instrumentation.ts` to register one-time Node signal handlers for `SIGINT` and `SIGTERM` when automation is enabled.
- Signal handling now calls `requestStop()` from `lib/automation/daemon-state.ts` so the automation loop can exit cleanly.
- Added a forced-exit fallback timer (10s) to prevent stuck shutdowns if background handles/timers keep the process alive.
- Added second-signal behavior: pressing Ctrl+C again exits immediately.
- Added global guards to avoid duplicate handler registration during repeated initialization in the same process.
- Follow-up fix for Next 16 Edge/runtime validation:
  - moved all Node-only signal/process APIs out of root `instrumentation.ts` and into `lib/automation/shutdown-hooks.ts` (`server-only`),
  - `instrumentation.ts` now dynamically imports shutdown hooks only inside Node runtime path.
- Validation:
  - `npx eslint instrumentation.ts` ✅
  - `npx eslint instrumentation.ts lib/automation/shutdown-hooks.ts` ✅
  - `npm run build` ✅

### 41. Automation team summary fix for full membership counts
- Fixed `/api/automation/status` to build team fill summaries from all persisted team memberships rather than only automation-enabled ships.
- Added DB helpers in `lib/db/fleet-teams.ts`:
  - `getFleetTeams()` for full team enumeration.
  - `getFleetTeamMembersByTeamIds(teamIds)` for full per-team membership reads.
- Updated status payload in `app/api/automation/status/route.ts` to:
  - include team member ships in `ships` payload even when not automation-enabled,
  - compute `producerCount` / `missingProducers` against full team membership,
  - expose `automatedProducerCount` and `automatedHaulerCount` so UI can show active automation participation separately.
- Updated `components/dashboard/FleetAutomationPanel.tsx` team row rendering to show separate automation-participation counts alongside total team composition.
- Added tests in `__tests__/lib/automation/miner-team-status-summary.test.ts` to lock expected behavior for full team composition counts and separate automated counts.
- Validation:
  - `npm test -- __tests__/lib/automation/miner-team-policy.test.ts __tests__/lib/automation/miner-team-status-summary.test.ts` ✅
  - `npx eslint app/api/automation/status/route.ts components/dashboard/FleetAutomationPanel.tsx lib/db/fleet-teams.ts __tests__/lib/automation/miner-team-status-summary.test.ts` ✅

### 40. COMMAND shipyard-intel loop for bootstrap purchases
- Updated `lib/automation/fleet-orchestrator/purchase.ts` so COMMAND no longer stalls when target ship prices are unknown at reset.
- Purchase targeting now resolves from known priced shipyard snapshots **across all shipyards in-system** (instead of a single nearest live shipyard call).
- When no in-system shipyard has pricing for the current preferred ship type, COMMAND is assigned a persistent `ACQUIRE_PRICING_DATA` shipyard-only route (non-`singlePass`) to keep scanning until the needed hull is discovered.
- Added command-task preemption support for `HAUL`, `ACQUIRE_PRICING_DATA`, and legacy `SCAN_MARKET` so purchase assignment/intel assignment can take over immediately.
- Added helper test coverage in `__tests__/lib/automation/purchase-orchestrator.test.ts` for full shipyard route generation, command-intel task detection, known-shipyard target resolution, and unknown-target fallback.
- Validation:
  - `npm test -- __tests__/lib/automation/purchase-orchestrator.test.ts __tests__/lib/automation/scan-market-policy.test.ts` ✅

### 39. Market/Shipyard last-known pricing + refreshed timestamps
- Added pricing-specific snapshot readers in `lib/db/market.ts` and `lib/db/shipyard.ts` to return the latest **post-reset snapshot with price data** (markets with `tradeGoods`, shipyards with `ships`).
- Updated detail pages to show persisted last-known prices when live payloads are sparse:
  - `components/markets/MarketView.tsx` now falls back to latest known pricing rows and labels them as last known.
  - `components/shipyards/ShipyardView.tsx` now adds a read-only "Last Known Listing Prices" table when live ship listings are unavailable.
- Added explicit "Last refreshed at" timestamps on both market and shipyard detail headers, sourced from persisted snapshot times.
- Updated overview pages to use pricing-aware snapshot selectors so cards reflect last-known pricing intel (`Known prices` stats) rather than sparse non-priced scans.
- Updated discovered waypoint cards to display a concrete "Last refreshed at" datetime plus relative age.

### 38. HAUL universal producer collection before delivery/sell
- Updated HAUL behavior to treat producer pickup as a universal rule across both MINER and SIPHONER sources.
- `tickHaul(...)` now keeps collecting in the pickup phase until the hauler cargo is full or all waiting producer cargo at the waypoint is exhausted in that tick.
- Adjusted producer handoff behavior so `waitingForHauler` is only cleared when a producer has been fully drained by transfers.
- Added a pre-delivery guard so HAUL does not run team-contract delivery/jettison-first behavior while there is still free capacity and waiting producers to collect from.
- Updated haul decision policy to leave pickup phase only when cargo is full or no waiting producers remain.
- Added/updated haul policy tests for the new decision thresholds and “keep collecting while not full” behavior.
- Validation:
  - `npm test -- __tests__/lib/automation/haul-policy.test.ts` ✅

### 37. Ship state machine refactor — extract MINE task module
- Completed extraction of the last large inlined task handler by moving `tickMine(...)` out of `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/tasks/mine.ts` with the full MINE execution flow:
  - team cargo policy + contract-demand fetch,
  - team cargo jettison handling,
  - survey selection + mine decision policy evaluation,
  - travel/posture execution,
  - waiting-for-hauler metadata updates,
  - extract-with-survey, create-survey, and extract action execution.
- Updated `lib/automation/ship-state-machine/index.ts` to delegate MINE handling to the new module and pass `getCurrentWaypoint` dependency.
- Updated `.opencode/plans/ship-state-machine-refactor-plan.md` with extraction and validation entries.
- Validation:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/tasks/mine.ts` ✅
  - `npx tsc --noEmit` ✅
  - `npm test -- __tests__/lib/automation/mine-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` ✅

### 36. Ship state machine refactor — extract HAUL task module
- Continued the refactor by moving `tickHaul(...)` out of `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/tasks/haul.ts` with the full HAUL execution flow:
  - team cargo policy + contract-demand fetch,
  - team cargo jettison handling,
  - contract delivery detour and delivery API execution,
  - single-run cargo persistence behavior,
  - producer pickup flow from waiting miners/siphoners,
  - refine/sell execution and sell error fallback handling.
- Updated `lib/automation/ship-state-machine/index.ts` to delegate HAUL handling to the new module while preserving `tickShip(...)` external behavior.
- Updated `.opencode/plans/ship-state-machine-refactor-plan.md` with extraction and validation entries.
- Validation:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/tasks/haul.ts` ✅
  - `npx tsc --noEmit` ✅
  - `npm test -- __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` ✅

### 35. Ship state machine refactor — extract SIPHON task module
- Continued the refactor by moving `tickSiphon(...)` out of `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/tasks/siphon.ts` with the full SIPHON execution flow:
  - team cargo policy + contract-demand fetch,
  - team cargo jettison handling,
  - contract delivery detour and delivery API execution,
  - hauler coordination (`waitingForHauler`) transitions,
  - siphon policy decisions and siphon cooldown scheduling.
- Updated `lib/automation/ship-state-machine/index.ts` to delegate SIPHON handling to the new module and pass `getCurrentWaypoint` dependency for capability checks.
- Updated `.opencode/plans/ship-state-machine-refactor-plan.md` with extraction and validation entries.
- Validation:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/tasks/siphon.ts` ✅
  - `npx tsc --noEmit` ✅
  - `npm test -- __tests__/lib/automation/siphon-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` ✅

### 34. Ship state machine refactor — extract SELL task module
- Continued the refactor by moving `tickSell(...)` out of `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/tasks/sell.ts` with the full SELL execution flow:
  - team cargo policy + contract-demand fetch,
  - jettison guard for non-team cargo,
  - refine/sell routing decisions,
  - sell retry/jettison fallback error handling,
  - credit event recording and market snapshot persistence.
- Updated `lib/automation/ship-state-machine/index.ts` to delegate SELL handling to the extracted module without changing external `tickShip(...)` behavior.
- Updated `.opencode/plans/ship-state-machine-refactor-plan.md` with extraction and validation entries.
- Validation:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/tasks/sell.ts` ✅
  - `npx tsc --noEmit` ✅
  - `npm test -- __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts` ✅

### 33. Ship state machine refactor — extract ACQUIRE_PRICING_DATA task module
- Continued the state-machine directory split by moving the pricing-intel tick handler out of `lib/automation/ship-state-machine/index.ts`.
- Added `lib/automation/ship-state-machine/tasks/acquire-pricing-data.ts` with the full `tickAcquirePricingData(...)` execution flow, including:
  - legacy `SCAN_MARKET` metadata normalization,
  - route decision + route-state execution wiring,
  - market/shipyard snapshot acquisition,
  - single-pass completion and route-index persistence.
- Updated `lib/automation/ship-state-machine/index.ts` to delegate `ACQUIRE_PRICING_DATA` and legacy `SCAN_MARKET` task handling to the extracted module.
- Updated `.opencode/plans/ship-state-machine-refactor-plan.md` progress log with this extraction and verification results.
- Validation:
  - `npx eslint lib/automation/ship-state-machine/index.ts lib/automation/ship-state-machine/tasks/acquire-pricing-data.ts` ✅
  - `npx tsc --noEmit` ✅
  - `npm test -- __tests__/lib/automation/scan-market-policy.test.ts __tests__/lib/automation/pricing-route.test.ts` ✅

### 32. COMMAND purchase guardrails — save known ship prices + HAUL fallback
- Added last-known ship price persistence in `lib/db/shipyard.ts` by writing rich shipyard listing prices to `app_meta` keys (`ship_price_last_known:{SHIP_TYPE}`) whenever snapshots are saved.
- Added `getLastKnownShipPrice(shipType)` helper for orchestrator purchase gating.
- Updated `lib/automation/fleet-orchestrator/purchase.ts` purchase flow to:
  - resolve concrete ship price from live listing first, then last-known price for the current goal ship type,
  - require strict affordability checks against phase reserve policy,
  - skip PURCHASE assignment when price is unknown or unaffordable (allowing COMMAND to remain on HAUL fallback),
  - preempt COMMAND HAUL only when a real PURCHASE task is actually assigned.
- Added test coverage in `__tests__/lib/automation/purchase-orchestrator.test.ts` for live-price selection, last-known fallback, unknown-price no-op behavior, and affordability thresholds.

### 10. Ship state machine refactor kickoff (incremental)
- Started incremental migration from monolith file to directory module structure
- Moved `lib/automation/ship-state-machine.ts` -> `lib/automation/ship-state-machine/index.ts`
- Added local shared type module: `lib/automation/ship-state-machine/types.ts`
- Extracted first shared helper modules:
  - `lib/automation/ship-state-machine/shared/api-errors.ts`
  - `lib/automation/ship-state-machine/shared/route-state.ts`
  - `lib/automation/ship-state-machine/shared/timing.ts`
  - `lib/automation/ship-state-machine/shared/refining.ts`
  - `lib/automation/ship-state-machine/shared/contracts.ts`
- Extracted shared navigation + waypoint/tag helpers:
  - `lib/automation/ship-state-machine/shared/navigation.ts`
  - `lib/automation/ship-state-machine/shared/waypoints.ts`
  - `lib/automation/ship-state-machine/shared/update-tag.ts`
- Extracted low-risk task handlers to `tasks/` modules:
  - `lib/automation/ship-state-machine/tasks/jettison.ts`
  - `lib/automation/ship-state-machine/tasks/survey.ts`
  - `lib/automation/ship-state-machine/tasks/repair.ts`
  - `lib/automation/ship-state-machine/tasks/purchase.ts`
- Extracted medium-complexity task handlers to `tasks/` modules:
  - `lib/automation/ship-state-machine/tasks/deliver-contract.ts`
  - `lib/automation/ship-state-machine/tasks/refuel.ts`
- Preserved public import path compatibility (`@/lib/automation/ship-state-machine`) to avoid orchestrator call-site changes
- Added detailed phase plan and progress log in `.opencode/plans/ship-state-machine-refactor-plan.md`

### 1. Type generation
- Installed `openapi-typescript` as devDependency
- Added `"codegen": "openapi-typescript space-traders-oas.json -o lib/api/types.ts"` script
- Generated `lib/api/types.ts` (4263 lines) — exports `paths`, `components`, `operations`
- Regenerate anytime with `npm run codegen`

### 2. Dashboard scaffold
- Dark sci-fi theme (zinc-950 bg, green-400 accents, Geist Mono labels)
- Tab navigation via URL search params (`/?tab=agent`, `/?tab=contracts`, `/?tab=fleet`)
- Three tabs with skeleton placeholder panels: Agent, Contracts, Fleet

### 3. Agent tab — full API layer
- `lib/api/queries/agent.ts` — `getMyAgent`, `getMyAgentEvents`, `getMyAccount` with `'use cache'`
- `lib/dal.ts` — server-only React.cache wrappers; reads `SPACETRADERS_TOKEN`
- `components/dashboard/AgentData.tsx` — async Server Component; parallel fetch agent + account
- Real stat cards: callsign, credits, HQ, ships, faction badge, account details
- `components/dashboard/AgentPanelSkeleton.tsx` — skeleton fallback

### 3a. Shipyard cache-boundary fix (automation crash)
- Root cause: automation tick (`tickAcquirePricingData`) called `getShipyard`, which used
  `cacheTag`/`cacheLife` and intermittently executed outside a React `"use cache"` work unit,
  throwing `cacheTag() can only be called inside a "use cache" function.`
- `lib/api/queries/shipyard.ts` split into:
  - `getLiveShipyard(...)` (uncached, background-safe; still persists SQLite snapshot)
  - `getShipyard(...)` (`"use cache"` wrapper for RSC/UI reads)
- `lib/automation/ship-state-machine.ts` now calls `getLiveShipyard(...)` in
  `tickAcquirePricingData` so automation never touches Next cache APIs.
- `AGENTS.md` updated with **Next Cache Boundaries (Automation)** guidance.
- `.opencode/ARCHITECTURE.md` updated with the `getXxx/getLiveXxx` split pattern and explicit
  prohibition on using `cacheTag`/`cacheLife` in automation/background paths.

### 4. Contracts tab — full implementation
- `lib/api/queries/contracts.ts` — `getMyContracts` with `'use cache'`, `cacheTag('my-contracts')`
- `lib/actions/contracts.ts` — `acceptContract`, `fulfillContract`, `loadMoreContracts`, `negotiateContract`
- `components/dashboard/ContractsData.tsx` — async Server Component; parallel fetch contracts + ships
- `components/dashboard/ContractsList.tsx` — `'use client'`:
  - Two sections: Available / Accepted
  - Delivery progress bars per contract term
  - Accept / Fulfill Server Actions with per-contract pending + error state
  - Load-more pagination via `useTransition` + data-returning Server Action
  - `router.refresh()` + `useEffect` sync on mutation success
  - **Negotiate Contract section** — shown when no offered AND no active+unfulfilled contracts; dropdown of eligible ships (excludes IN_TRANSIT); calls `negotiateContract(shipSymbol)` Server Action; error display
- Fixed `Content-Type: application/json` global header bug — openapi-fetch sets it per-request only when a body is present

### 5. Fleet tab — full API layer
- `lib/api/queries/fleet.ts` — `getMyShips` with `'use cache'`, `cacheTag('my-ships')`, `cacheLife('minutes')`
- `lib/dal.ts` — added `getMyShips` DAL wrapper
- `components/dashboard/FleetData.tsx` — async Server Component; ship cards now link to `/ships/[symbol]`
- Per-ship cards: callsign, role badge, nav status badge, waypoint, fuel bar, cargo bar

### 6. Ship detail page + navigation controls
- `app/layout.tsx` — extracted header (Space Traders title + back-link to `/`) from `page.tsx`; shared across all routes
- `lib/api/queries/ships.ts` — `getMyShip` (cached, `my-ships` tag), `getShipCooldown` (uncached)
- `lib/dal.ts` — added `getMyShip`, `getSystemWaypoints` wrappers
- `lib/actions/ships.ts` — `orbitShip`, `dockShip`, `navigateShip`, `patchShipNav`, `refuelShip`
  - All return `{ error?: string }` and call `updateTag('my-ships')`; refuel also busts `my-agent`
- `components/ships/ShipDetail.tsx` — async Server Component; fetches ship then system waypoints (conditionally); renders:
  - Ship header: name, role badge, nav status badge, system/waypoint/frame/flight-mode detail rows
  - `ETABanner` (when IN_TRANSIT)
  - `NavControls`
  - Resources panel (fuel bar)
  - Condition panel (frame/reactor/engine condition + integrity bars)
  - Cargo manifest (inventory table)
  - Mounts + Modules panels (side by side)
- `components/ships/NavControls.tsx` — `'use client'`; context-sensitive per `nav.status`:
  - DOCKED → Orbit + Refuel buttons + flight mode selector
  - IN_ORBIT → Dock button + Navigate-to `<select>` + flight mode selector
  - IN_TRANSIT → locked message
  - `useEffect([ship])` syncs fresh data after `router.refresh()`; per-action pending state
- `components/ships/ETABanner.tsx` — `'use client'`; live countdown to `nav.route.arrival`; calls `router.refresh()` 500ms after arrival
- `components/ships/ShipDetailSkeleton.tsx` — pulse skeleton matching detail layout sections
- `app/ships/[shipSymbol]/page.tsx` — `◐` Partial Prerender; static back-nav shell; `ShipDetailContent` async Server Component inside `<Suspense>` awaits `params`
- `app/ships/[shipSymbol]/loading.tsx` — Next.js file convention skeleton (initial page navigation)

### 7. SQLite waypoint cache (persistent DB)
- Deployed target: VPS/Docker with persistent volume mount for `/data/`
- Installed: `better-sqlite3`, `drizzle-orm` (prod), `@types/better-sqlite3`, `drizzle-kit` (dev)
- `lib/db/schema.ts` — Drizzle table definitions:
  - `waypoints` — symbol (PK), system_symbol (indexed), type (indexed), x, y, data (full JSON blob), cached_at (unix ms)
  - `market_snapshots` — id (autoincrement PK), waypoint_symbol (indexed), snapshot_at, data (full JSON blob) — stubbed for P2
  - `app_meta` — key/value pairs for e.g. server reset tracking
- `lib/db/client.ts` — singleton `BetterSQLite3Database`; file path from `SQLITE_DB_PATH` env var (default `./data/cache.db`); WAL mode; creates tables + indexes via raw SQL on startup (no `drizzle-kit push` needed in container); `globalThis` singleton pattern to survive HMR restarts
- `lib/db/waypoints.ts` — `getCachedSystemWaypoints(systemSymbol, ttlMs?)` + `setCachedSystemWaypoints(waypoints[])` helpers; TTL default 7 days
- `lib/api/queries/systems.ts` — rewritten DB-backed; removed `'use cache'`; fetches ALL pages (loop until `meta.total` satisfied, max 20/page); stores full system in SQLite on cache miss; in-memory filter for `type`/`traits` opts; pagination applied in-memory
- `components/ships/ShipDetail.tsx` — conditional waypoints fetch: only calls `getSystemWaypoints` when `ship.nav.status === 'IN_ORBIT'`; DOCKED and IN_TRANSIT get empty `[]`
- `/data/` added to `.gitignore`

## Architecture decisions

**Next.js 16 cacheComponents pattern:**
With `cacheComponents: true`, `await searchParams` / `await params` are dynamic accesses that MUST live inside a local `<Suspense>`. Both `page.tsx` and `app/ships/[shipSymbol]/page.tsx` follow this pattern.

**Shared layout:**
`app/layout.tsx` now holds the `<header>` (title + v2.3.0 badge; title is a home Link). All routes inherit it. The `min-h-screen bg-zinc-950 flex flex-col` wrapper also lives in layout.

**Cache strategy:**
| Query | Strategy | Notes |
|---|---|---|
| getMyAgent | `'use cache'` minutes / `my-agent` tag | bust after trades |
| getMyAgentEvents | `'use cache'` seconds | near real-time |
| getMyAccount | `'use cache'` hours / `my-account` tag | email/ID rarely change |
| getMyContracts | `'use cache'` minutes / `my-contracts` tag | bust on accept/fulfill/negotiate |
| getMyShips | `'use cache'` minutes / `my-ships` tag | bust after all fleet mutations |
| getMyShip | `'use cache'` minutes / `my-ships` tag | same tag; single ship fetch |
| getSystemWaypoints | **SQLite** 7-day TTL | persistent across restarts; full system cached |
| getShipCooldown | uncached | real-time |

**Key patterns:**
- `router.refresh()` is required after `updateTag` — cache bust alone doesn't push to client
- `useEffect([ship])` in NavControls syncs fresh server data and resets pending state
- Server Components cannot be rendered inside Client Components — panels rendered server-side and passed as `children`
- `Content-Type` must NOT be set globally — empty-body POSTs cause API error 3001
- `useTransition` + data-returning Server Action for "load more" (appends to client state)
- `params` in dynamic routes is a `Promise<{...}>` — must be awaited inside `<Suspense>`
- `PageProps<'/ships/[shipSymbol]'>` helper provides strong typed params
- SQLite `globalThis` singleton survives Next.js HMR cycles without opening duplicate connections

**Cooldown 204 type cast:**
openapi-fetch unions 200 + 204 response bodies into `{}`. After the `response.status === 204` guard, cast with `data as { data: Cooldown } | undefined`.

**File structure:**
```
lib/
  api/
    types.ts                ← generated (npm run codegen)
    client.ts               ← createApiClient(token?)
    queries/
      agent.ts              ← getMyAgent, getMyAgentEvents, getMyAccount
      contracts.ts          ← getMyContracts
      fleet.ts              ← getMyShips
      ships.ts              ← getMyShip, getShipCooldown
      systems.ts            ← getSystemWaypoints (DB-backed, all pages)
  dal.ts                    ← server-only React.cache wrappers
  actions/
    contracts.ts            ← acceptContract, fulfillContract, loadMoreContracts, negotiateContract
    ships.ts                ← orbitShip, dockShip, navigateShip, patchShipNav, refuelShip
  db/
    schema.ts               ← Drizzle table definitions (waypoints, market_snapshots, app_meta)
    client.ts               ← singleton BetterSQLite3Database; auto-creates tables on startup
    waypoints.ts            ← getCachedSystemWaypoints, setCachedSystemWaypoints

components/dashboard/
  Dashboard.tsx             ← 'use client'; TabBar + children
  TabBar.tsx                ← Link-based tab nav
  AgentPanel.tsx            ← Suspense wrapper
  AgentData.tsx             ← async Server Component
  AgentPanelSkeleton.tsx
  ContractsPanel.tsx        ← Suspense wrapper
  ContractsData.tsx         ← async Server Component; fetches contracts + ships in parallel
  ContractsList.tsx         ← 'use client'; full contracts UI + negotiate
  ContractsPanelSkeleton.tsx
  FleetPanel.tsx            ← Suspense wrapper
  FleetData.tsx             ← async Server Component; ship cards link to /ships/[symbol]
  FleetPanelSkeleton.tsx

components/ships/
  ShipDetail.tsx            ← async Server Component; full ship detail layout; conditional waypoints fetch
  NavControls.tsx           ← 'use client'; orbit/dock/navigate/flight-mode/refuel
  ETABanner.tsx             ← 'use client'; live countdown + router.refresh on arrival
  ShipDetailSkeleton.tsx    ← pulse skeleton

app/
  layout.tsx                ← Geist fonts, metadata, shared header
  page.tsx                  ← ◐ PPR; DashboardContent inside <Suspense>
  globals.css               ← Tailwind v4
  ships/[shipSymbol]/
    page.tsx                ← ◐ PPR; static back-nav; ShipDetailContent in <Suspense>
    loading.tsx             ← Next.js loading convention; skeleton
```

**Build output:**
```
◐ /                         Partial Prerender
◐ /ships/[shipSymbol]       Partial Prerender
```

### 8. Rate limit retry + error boundaries

**Rate limit retry + proactive throttle (`lib/api/rate-limit.ts`):**
- `retryingFetch(input: Request): Promise<Response>` — custom fetch passed to `createClient`
- **Proactive queue**: global promise-chain (`globalThis._apiRequestChain`) serializes all outgoing API calls at ≤1.5 req/sec (667ms between dispatches). Configurable via `SPACETRADERS_RATE_LIMIT_RPS` env var. Persists on `globalThis` to survive HMR cycles.
- **Reactive retry**: if a 429 slips through despite the queue, retries up to 3 times inline (holds the queue slot, waits `retryAfter` seconds from the 429 body, min 100ms + 50ms buffer). After 3 failures returns the final 429 response for the caller to surface as an error.
- **Dev logging**: `console.info` on each dispatch (`[rate-limit] dispatching METHOD /path`), `console.warn` on each 429 retry, `console.info` on retry recovery — all gated on `NODE_ENV === 'development'`
- Clones the `Request` before each attempt to preserve the body stream for replay
- Wired into `lib/api/client.ts` via `fetch: retryingFetch` on `createClient` — covers all queries and server actions automatically
- **Why both**: queue prevents thundering-herd on cold cache (multiple concurrent requests racing); retry handles edge cases (another process sharing the IP, burst spike)
- **DB caching note**: `getSystemWaypoints` uses SQLite (7-day TTL) and bypasses the queue entirely on cache hits. `getMyShips`/`getMyAgent`/etc. use `'use cache'` (in-memory); the queue only fires when that cache is cold (after dev restart)

**Human-readable error messages (`lib/api/error.ts`):**
- `formatApiError(error: unknown): string` — extracts `error.error.message` from the SpaceTraders error shape
- Code 429 overridden to `"Rate limit reached — please try again."` (raw message mentions IP/burst details)
- Falls back to `"Something went wrong. Please try again."` for unrecognized shapes
- Replaces all `JSON.stringify(error)` calls in `lib/actions/ships.ts` and `lib/actions/contracts.ts`

**`PanelErrorBoundary` (`components/ui/PanelErrorBoundary.tsx`):**
- `'use client'` React class component (class required for error boundaries without a library)
- Catches render errors from child async Server Components inside `<Suspense>`
- Shows inline error card: `label — Error` heading + error message + "Try Again" button
- "Try Again" calls `setState({ hasError: false })` — remounts child tree for immediate retry
- Added to: `AgentPanel`, `ContractsPanel`, `FleetPanel` (wraps each `<Suspense>`)
- Added to: `app/ships/[shipSymbol]/page.tsx` (wraps `<Suspense>` only; `← Fleet` back-nav is above it and unaffected)

**Route-level fallback boundaries:**
- `app/error.tsx` — last-resort for dashboard route; calls `router.refresh()` + `reset()` on retry
- `app/ships/[shipSymbol]/error.tsx` — last-resort for ship route; includes `← Fleet` link since back-nav isn't in static shell at this level

**Boundary hierarchy:**
```
app/error.tsx                          ← last resort: full page
  └─ PanelErrorBoundary               ← inline: panel replaced, tab bar intact
       └─ <Suspense> → AgentData | ContractsData | FleetData

app/ships/[shipSymbol]/error.tsx       ← last resort: full page
  └─ ← Fleet (static — outside all boundaries)
  └─ PanelErrorBoundary               ← inline: back-nav preserved
       └─ <Suspense> → ShipDetailContent
```

### 9. System/waypoint browser (`/systems/[systemSymbol]`)

- `app/systems/[systemSymbol]/page.tsx` — `◐` PPR; static `← Fleet` back-nav; `SystemContent` async Server Component inside `<Suspense>` + `PanelErrorBoundary`; `toUpperCase()` normalises the symbol
- `app/systems/[systemSymbol]/loading.tsx` — pulse skeleton: map placeholder + list rows
- `app/systems/[systemSymbol]/error.tsx` — route-level error boundary; "Try Again" + `← Fleet` link
- `components/systems/SystemView.tsx` — async Server Component; calls `getSystemWaypoints(systemSymbol)` from DAL (no filter, all waypoints); renders header, `<SystemMapClient>`, and waypoint list
  - `WaypointRow` — symbol + type label, (x, y) coords, up to 4 trait badges, overflow count, "Under Construction" badge
- `components/systems/SystemMap.tsx` — `'use client'`; SVG 600×600 coordinate normalisation (x/y → padding-inset canvas); star at (0,0); color-coded dots per type; hover tooltip (symbol, type, coords, traits); glow ring on highlight; dot radius varies by type importance; legend bar
- `components/systems/SystemMapClient.tsx` — thin `'use client'` wrapper managing `highlighted` state; on hover scrolls matching `#wp-{symbol}` row into view via `document.getElementById`
- `components/ships/ShipDetail.tsx` — "System" detail row now renders as a `<Link href="/systems/{systemSymbol}">` (green underlined text)

**Build output after this step:**
```
◐ /                          Partial Prerender
◐ /ships/[shipSymbol]        Partial Prerender
◐ /systems/[systemSymbol]    Partial Prerender   ← new
```

**WaypointType colour mapping:**
| Type | Colour |
|---|---|
| PLANET | green-400 |
| GAS_GIANT | orange-400 |
| MOON | slate-400 |
| ORBITAL_STATION | sky-400 |
| JUMP_GATE | violet-400 |
| ASTEROID / ASTEROID_FIELD | stone |
| ENGINEERED_ASTEROID | yellow-400 |
| ASTEROID_BASE | orange-500 |
| NEBULA | indigo-400 |
| DEBRIS_FIELD | gray-500 |
| GRAVITY_WELL / ARTIFICIAL_GRAVITY_WELL | pink / rose |
| FUEL_STATION | teal-400 |

### 10. Travel time + fuel estimates in NavControls destination picker

- `lib/nav-estimates.ts` (new) — pure client-safe utility:
  - `calcDistance(x1, y1, x2, y2)` — Euclidean distance
  - `calcFuelCost(dist, mode)` — DRIFT=1, BURN=max(2,2×d), CRUISE/STEALTH=max(1,d)
  - `calcTravelTime(dist, mode, engineSpeed)` — `round(round(max(1,d))*(multiplier/speed)+15)` seconds
    - Multipliers: CRUISE=25, DRIFT=250, BURN=12.5, STEALTH=30
  - `formatDuration(secs)` — `"45s"` / `"1m 23s"` / `"2m"`
  - Source: https://github.com/SpaceTradersAPI/api-docs/wiki/Travel-Fuel-and-Time
- `components/ships/NavControls.tsx` changes:
  - Added `selectedFlightMode` state (init from `ship.nav.flightMode`; reset in `useEffect([ship])`)
  - `FlightModeSelector` now controlled via `selectedFlightMode` so estimate labels update immediately on dropdown change before API call resolves
  - `handleFlightModeChange` sets local state first, then fires API
  - `NavigatePicker` receives `currentX/Y` (from `waypoints.find(w => w.symbol === ship.nav.waypointSymbol)`), `engineSpeed` (`ship.engine.speed`), `flightMode` (`selectedFlightMode`)
  - Each `<option>` label: `SYMBOL — TYPE | ~1m 15s | ~234 fuel`

### 50. Settings page — sectioned, DB-persisted automation settings

**Goal:** Replace hard-coded `fleet-config.ts` constants with runtime-configurable settings persisted in SQLite `app_meta`. Added a Settings tab to the dashboard.

**New files:**
- `lib/settings/sections/fleet.ts` — `FleetSettings` type + defaults (strategy toggles, team caps, producers per team)
- `lib/settings/sections/purchase.ts` — `PurchaseSettings` type + defaults (ordered priority list, phase thresholds); `expandPurchasePriority` helper to flatten `PurchaseEntry[]` to `string[]`
- `lib/settings/sections/credits.ts` — `CreditSettings` type + defaults (credit reserve, bootstrap floor, contract multiplier)
- `lib/settings/sections/maintenance.ts` — `MaintenanceSettings` type + defaults (fuel/condition thresholds, miner handoff)
- `lib/settings/sections/trading.ts` — `TradingSettings` type + defaults (placeholder for future trading system)
- `lib/settings/types.ts` — `AutomationSettings` top-level interface; re-exports all section types
- `lib/settings/index.ts` — `getSettings()` / `updateSettings()` / `resetSettings()`; reads/writes JSON blob to `app_meta["automation_settings"]`; deep-merge with section defaults; version field + migration hook
- `lib/actions/settings.ts` — `getSettingsAction`, `updateSettingsAction`, `resetSettingsAction`, `updatePurchasePriorityAction`
- `components/dashboard/SettingsData.tsx` — async server component (fetches settings, passes to form)
- `components/dashboard/SettingsPanel.tsx` — server wrapper with Suspense + PanelErrorBoundary
- `components/dashboard/SettingsForm.tsx` — `'use client'` form with 5 sections: Fleet Strategies, Purchase Priority, Credit Management, Maintenance Thresholds, Trading (placeholder)

**Modified files:**
- `lib/automation/types.ts` — added `settings: AutomationSettings` to `TickContext`
- `lib/automation/automation-loop.ts` — calls `getSettings()` once per tick, attaches to `TickContext`
- `lib/automation/fleet-orchestrator/phase.ts` — `detectPhase` accepts `TickContext | {haulerTransitionAt, maturePhaseAt}` (backward-compat for tests)
- `lib/automation/fleet-orchestrator/maintenance.ts` — reads `ctx.settings.maintenance` thresholds instead of module-level constants
- `lib/automation/fleet-orchestrator/contracts.ts` — removed `CONTRACT_CACHE_TTL_MS` import (inlined); wires `ctx.settings.credits.contractProfitMultiplier` into `shouldAcceptContract`
- `lib/automation/fleet-orchestrator/purchase.ts` — reads `ctx.settings.fleet` (team enables, caps) and `ctx.settings.credits` (reserves); `resolveFallbackShipType` uses settings priority; `canAffordShipPurchase` has optional params with defaults
- `lib/automation/fleet-orchestrator/team-sync.ts` — reads `ctx.settings.fleet` (enables, producersPerTeamTarget); early-return guards honor strategy toggles
- `lib/automation/tasks/mine-policy.ts` — `decideMineStep` accepts optional `handoffThreshold` param (defaults to fleet-config constant)
- `lib/automation/ship-state-machine/tasks/mine.ts` — passes `ctx.settings.maintenance.minerHandoffThreshold` to `decideMineStep`
- `lib/automation/trade-valuation.ts` — `shouldAcceptContract` now accepts `profitMultiplier` param (default 1.0)
- `lib/navigation/main-nav.ts` — added "settings" tab
- `app/page.tsx` — renders `<SettingsPanel />` for `tab=settings`
- `__tests__/lib/automation/phase.test.ts` — updated to pass 4th arg `DEFAULT_THRESHOLDS`

**Architecture:**
- Settings stored as single JSON blob in `app_meta["automation_settings"]`
- Sectioned shape: `{ _version, fleet, purchase, credits, maintenance, trading }` — new sections just add a key
- Deep-merge on read means new fields always fall back to defaults without migration
- `_version` field enables forward migrations when shape changes
- `fleet-config.ts` becomes defaults-only (constants remain, just no longer the runtime source)
- All automation reads settings from `ctx.settings` (loaded once per tick) — no per-call DB reads in the hot path

**Validation:** `npx tsc --noEmit` ✅, `npx vitest run` ✅ (198 tests pass)

## Next steps (prioritized)

- [x] P2 — Market view + buy/sell cargo ✓
- [x] Fix `getSystemWaypoints` pagination — `limit` now optional; callers that omit it receive all waypoints ✓
- [x] Per-waypoint send-ship accordion in system view ✓
- [x] Contract delivery + sell cargo on ship detail page (DOCKED section) ✓
- [ ] P5 — Shipyard + ship purchase
- [ ] P6 — Ship outfitting (install/remove mounts & modules)
- [ ] Agent events display in Agent tab

### 11. Market view + buy/sell cargo (`/markets/[waypointSymbol]`)

**New files:**
- `lib/db/market.ts` — `saveMarketSnapshot(market)` (append-only INSERT), `getLatestMarketSnapshot(waypointSymbol)` (SELECT latest row); follows same `server-only` + Drizzle pattern as `lib/db/waypoints.ts`
- `lib/api/queries/market.ts` — `getMarket(token, systemSymbol, waypointSymbol)`: `'use cache'`, `cacheTag('market-{symbol}')`, `cacheLife('minutes')`; calls `saveMarketSnapshot` after each live fetch
- `lib/actions/market.ts` — `purchaseCargo(shipSymbol, tradeSymbol, units)` + `sellCargo(...)`: bust `my-ships`, `my-agent`, `market-{waypointSymbol}` tags; `waypointSymbol` comes from `transaction.waypointSymbol` in the response
- `app/markets/[waypointSymbol]/page.tsx` — PPR; `<Suspense>` + `PanelErrorBoundary` wrapping `<MarketView>`
- `app/markets/[waypointSymbol]/loading.tsx` — pulse skeleton
- `app/markets/[waypointSymbol]/error.tsx` — `useTransition` retry + `← Home` link
- `components/markets/MarketViewSkeleton.tsx` — exported skeleton (also used by loading.tsx)
- `components/markets/MarketView.tsx` — async Server Component:
  - Parallel: `getMarket(waypointSymbol)` + `getMyShips()` (to find DOCKED ships at this waypoint)
  - Header: waypoint symbol + `← SYSTEM` link; "N ships docked" badge; "Dock a ship to see live prices" when no tradeGoods
  - **Rich mode** (`tradeGoods` present — ship here): price table with columns: Good | Type | Supply | Activity | Buy | Sell | Vol; supply color-coded (SCARCE=red, LIMITED=yellow, MODERATE=zinc, HIGH/ABUNDANT=green); inline `<TradePanel>` per row
  - **Sparse mode** (no ship): Exports / Imports / Exchange goods lists (symbol pills with description tooltip)
  - Recent transactions table (last 20; PURCHASE=red debit, SELL=green credit)
- `components/markets/TradePanel.tsx` — `'use client'`:
  - Per-row buy/sell with `<input type="number">` (min=1, max=tradeVolume or cargo limit)
  - Buy cap: `min(tradeVolume, freeCargoSlots)`; sell cap: `min(tradeVolume, unitsInHold)`
  - Credit cost preview: `=1,234cr` beside input
  - "hold full" / "none in hold" hints when action is disabled
  - Multi-ship selector (dropdown) when >1 ship docked — hidden when only 1
  - `useTransition` + `router.refresh()` on success; per-row error display

**Modified files:**
- `lib/dal.ts` — added `getMarket(waypointSymbol)` cache wrapper; derives `systemSymbol` from first two dash-parts
- `components/systems/SystemView.tsx` — `WaypointRow` now renders a `<Link href="/markets/{symbol}">Market →</Link>` button for waypoints with the `MARKETPLACE` trait

**Build output after this step:**
```
◐ /markets/[waypointSymbol]    Partial Prerender   ← new
```

### 12. Dynamic ship controls — extract / siphon / survey

**New files:**
- `lib/ship-capabilities.ts` — pure functions deriving capability booleans from `Ship` + `Waypoint`:
  - `canOrbit`, `canDock`, `canNavigate`, `canChangeFlightMode`
  - `canExtract(ship, wp)` — IN_ORBIT + extractable type + MOUNT_MINING_LASER_*
  - `canSiphon(ship, wp)` — IN_ORBIT + GAS_GIANT + MOUNT_GAS_SIPHON_* + MODULE_GAS_PROCESSOR_I
  - `canSurvey(ship, wp)` — IN_ORBIT + extractable type + MOUNT_SURVEYOR_*
  - `canJump(ship, wp)` — IN_ORBIT + JUMP_GATE type
  - `canWarp(ship)` — IN_ORBIT + MODULE_WARP_DRIVE_*
  - `canScan(ship)` — IN_ORBIT + MOUNT_SENSOR_ARRAY_*
  - `canRefuel(ship, wp)` — DOCKED + MARKETPLACE trait + fuel not full
  - `canRepair`, `canUseShipyard`, `canBuyOrSell`
  - `getCooldownRemaining(ship)` — returns `ship.cooldown.remainingSeconds ?? 0`
- `.opencode/plans/ship-actions.md` — permanent reference: all action conditions, waypoint types, hardware requirements, response shapes

**Modified files:**
- `lib/actions/ships.ts`:
  - Added `ActionResult` discriminated union + `ExtractActionResult | SiphonActionResult | SurveyActionResult` types
  - Added `extractResources(shipSymbol)` → `POST /my/ships/{s}/extract` → returns `{ result, cooldown }`
  - Added `siphonResources(shipSymbol)` → `POST /my/ships/{s}/siphon` → returns `{ result, cooldown }`
  - Added `createSurvey(shipSymbol)` → `POST /my/ships/{s}/survey` → returns `{ result, cooldown }`
- `components/ships/ShipDetail.tsx`:
  - Waypoints now fetched when `status !== "IN_TRANSIT"` (was `=== "IN_ORBIT"`), so DOCKED ships also get waypoint data for trait checks
  - Computes `currentWaypoint` (the specific waypoint object for the ship's location) and passes it to `NavControls`
- `components/ships/NavControls.tsx` — full rewrite:
  - Imports capability functions from `lib/ship-capabilities`
  - New state: `lastResult: ActionResult | null` (toast), `cooldownExpiry: number | null` (ms timestamp), `cooldownRemaining: number` (seconds)
  - Countdown `useEffect([cooldownExpiry])` — ticks every 1s, clears expiry when reaches 0
  - Ship-sync `useEffect([ship])` — resets pending/error/flightMode + re-initialises cooldown from `ship.cooldown.remainingSeconds`; leaves `lastResult` untouched (toast survives refresh)
  - `runExtraction` helper — like `run` but also sets `lastResult` and `cooldownExpiry` from action return
  - DOCKED section: Orbit always; Refuel only when `canRefuel(ship, wp)`
  - IN_ORBIT section: Dock always; Extract/Siphon/Survey shown when hardware+waypoint qualifies; disabled also when `isCooldown`
  - Jump/Warp/Scan: shown-but-disabled ("dim" variant) when hardware qualifies — signals capability without implementing
  - `ResultToast` component: dismissable green banner, formats extract/siphon (symbol + units) and survey (count + sizes)
  - `CooldownIndicator` component: yellow countdown text, hidden when 0

**Key decisions:**
- `cooldownExpiry` calculated as `Date.now() + remainingSeconds * 1000` — always from `remainingSeconds`, never from optional `expiration` field
- `lastResult` NOT cleared on ship sync — ensures toast persists across `router.refresh()` calls
- "Shown but disabled" buttons for Jump/Warp/Scan — communicates capability without requiring full implementation
- Refuel moved behind `canRefuel` gate — no longer shown for ships at non-marketplace waypoints or already full

**Build:** `✓ Compiled successfully` — no type errors, all routes still PPR.

### 13. Auto-extract loop with SQLite persistence

**Goal:** Repeatedly extract resources until cargo is full or a contract delivery term is satisfied. Persists across browser reloads via SQLite; loop is client-driven.

**New files:**
- `lib/db/schema.ts` — added `miningJobs` Drizzle table: `id`, `shipSymbol`, `contractId?`, `deliverSymbol?`, `status` ('running'|'stopped'), `extractions` (persisted count), `createdAt`, `updatedAt`. No `targetUnits` column — always derived live from contract.
- `lib/db/client.ts` — added `CREATE TABLE IF NOT EXISTS mining_jobs` + index `(ship_symbol, status)` to startup SQL block.
- `lib/db/mining-jobs.ts` — synchronous better-sqlite3 helpers: `getActiveMiningJob(shipSymbol)`, `createMiningJob(params)`, `stopMiningJobById(id)`, `incrementJobExtractions(id)` (uses `sql\`extractions + 1\`` to avoid race).
- `lib/actions/mining.ts` — server actions: `startMiningJob(shipSymbol, { contractId?, deliverSymbol? })`, `stopMiningJob(jobId)`, `recordExtraction(jobId)`.

**Modified files:**
- `components/ships/ShipDetail.tsx`:
  - Imports `getActiveMiningJob`, `canExtract`, `getMyContracts`.
  - Synchronous `getActiveMiningJob(shipSymbol)` — no await.
  - Fetches contracts when: active job has a `contractId` (live target units) OR ship canExtract + no job (creation form dropdown).
  - Filters `acceptedContracts` as `c.accepted && !c.fulfilled && deliver terms remain` — NOTE: Contract OAS type uses `accepted: boolean` + `fulfilled: boolean`, not a `status` field.
  - Passes `activeJob`, `activeJobContract`, `acceptedContracts` to `NavControls`.
- `components/ships/NavControls.tsx`:
  - New props: `activeJob: MiningJob | null`, `activeJobContract: Contract | null`, `acceptedContracts: Contract[]`.
  - `liveTargetUnits` — derived each render from `activeJobContract.terms.deliver` (option 2: always fresh).
  - `inCargoUnits` — `cargo.inventory.find(deliverSymbol)?.units`.
  - `shouldAutoExtract` — `running && IN_ORBIT && cooldown=0 && !pending && canExtract`.
  - `useEffect([shouldAutoExtract])` — checks stop conditions (cargo full; contract met), then fires `runExtraction("auto-extract", ...)`.
  - `useEffect([ship.nav.status])` — stops job if ship leaves orbit.
  - `runExtraction` updated: accepts `onSuccess` + `onError` callbacks; `onError` stops the job on API failure (e.g. 4218 cargo full).
  - Manual Extract/Siphon/Survey buttons hidden while auto-extract job is running.
  - `AutoExtractPanel` sub-component:
    - **Running**: pulsing indicator, extraction count, cargo ratio, cooldown/extracting status, optional contract delivery progress bar, Stop button.
    - **Creation form**: disclosure toggle (`▸ Auto-Extract`); single dropdown: `— stop when cargo full —` plus one option per contract×delivery-term (`PROCUREMENT: 30× IRON_ORE → X1-AB-C1 (12 remaining)`); Start button.
  - `buildDropdownOptions(acceptedContracts)` — flattens contract×term into `{value: "contractId::tradeSymbol", label}[]`.

**Reload data flow:**
1. `ShipDetail` reads `activeJob` from SQLite (sync) — job persists across reloads.
2. Passes `activeJob` + live contract to `NavControls`.
3. `NavControls` initializes `cooldownExpiry` from `ship.cooldown.remainingSeconds`.
4. When countdown hits 0, `shouldAutoExtract` flips true → effect fires → extracts → `recordExtraction` → `router.refresh()` → repeat.

**Key decisions:**
- Contract filtered with `c.accepted && !c.fulfilled` — not `c.status` (that field doesn't exist in OAS).
- `contract.terms.deliver` is optional in OAS — always access as `?? []`.
- Cooldown indicator hidden in auto-extract mode (panel shows its own "next in Xs" status).
- Only one running job per ship enforced in `startMiningJob` server action.

### 14. Routing engine + SendShipPanel (`/markets/[waypointSymbol]`)

**Goal:** From any market page, show all non-docked ships with a computed route to that market, and a "Send" button that dispatches the first leg.

**New files:**
- `lib/db/systems.ts` — `getCachedSystem(symbol, ttlMs?)` + `setCachedSystem(system)`; 1-day TTL; stores full System JSON blob in SQLite
- `lib/db/jump-gates.ts` — `getCachedJumpGate(symbol, ttlMs?)` + `setCachedJumpGate(symbol, connections[])`; 1-day TTL; stores connections as JSON string array
- `lib/api/queries/jump-gate.ts` — `getJumpGate(token, systemSymbol, waypointSymbol)`: SQLite-first, falls back to `GET /systems/{s}/waypoints/{w}/jump-gate`
- `lib/routing.ts` — full routing engine (see below)
- `components/markets/SendShipPanel.tsx` — `'use client'`; ship list with route summaries + Send buttons
- `components/markets/ShipRoutingSection.tsx` — async server component; runs `findRoute` in parallel for all non-docked ships; renders `<SendShipPanel>`

**Modified files:**
- `lib/db/schema.ts` — added `systems` + `jumpGates` Drizzle table definitions
- `lib/db/client.ts` — added `CREATE TABLE IF NOT EXISTS systems` + `jump_gates` to startup SQL block
- `lib/api/queries/systems.ts` — added `getSystem(token, systemSymbol)`: SQLite-first (1-day TTL), falls back to `GET /systems/{systemSymbol}`
- `lib/dal.ts` — added `getSystem(systemSymbol)` + `getJumpGate(waypointSymbol)` React.cache wrappers
- `lib/actions/ships.ts` — added `warpShip`, `jumpShip`, `sendShipToWaypoint(symbol, waypointSymbol, legType)`
- `components/markets/MarketView.tsx` — computes `remoteShips` (non-docked ships); wraps `<ShipRoutingSection>` in `<Suspense fallback={<SendShipPanelSkeleton />}>`; added `SendShipPanelSkeleton` component

**Routing engine (`lib/routing.ts`) — key design:**
- `findRoute(token, ship, destinationWaypointSymbol) → Promise<RouteResult>`
- Types: `LegType = "navigate" | "warp" | "jump"`, `RouteLeg`, `RouteResult`
- **Same system**: Dijkstra with state `(waypointSymbol, fuelLevel)`; edges = navigate legs; at fuel-source nodes fuel resets to capacity; DRIFT (1 fuel) is unconditional fallback; minimizes total seconds
- **Fuel source detection** (SQLite-only, no live API): `FUEL_STATION` type always; `MARKETPLACE` trait + SQLite market snapshot includes FUEL export/exchange
- **Cross-system via jump** (preferred): find JUMP_GATE waypoints in origin system → fetch connections → if dest system is directly connected: navigate to gate (same-system Dijkstra) + jump leg + navigate within dest system; jump travelSecs = `round(15 + 0.3 × galacticDist)`
- **Cross-system via warp** (fallback, requires `MODULE_WARP_DRIVE_*`): galactic distance from `System.x/y`; warp time = `round(round(max(1,d)) × (warpMult/engineSpeed) + 15)`; warp multipliers: CRUISE=50, DRIFT=300, BURN=25, STEALTH=60
- Only direct jump connections (one hop); multi-hop BFS deferred
- Returns `viable: false` if no path found (fuel-locked, no warp drive, no jump connection)

**SendShipPanel UX:**
- Shows each non-docked ship with: name, status badge, current waypoint
- Route summary: leg chain breadcrumb (→ Navigate X1-AA-01 → Jump X1-BB-JG → Navigate X1-BB-03), total time, total fuel
- IN_TRANSIT ships: shows arrival time, no Send button
- Send button label: `{legType} → {shortWaypoint}` — dispatches first leg only; `router.refresh()` on success
- Non-viable routes: "No route found" in red
- Streams in after trade table via `<Suspense>` with pulse skeleton

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.


### 17. Jettison cargo

**Goal:** Allow players to eject unwanted cargo items from a ship's hold from the ship detail page.

**New files:**
- `components/ships/CargoManifest.tsx` — `'use client'`; full cargo panel extracted from `ShipDetail.tsx`:
  - Hold bar (ResourceBar — blue, yellow when >90% full)
  - Per-item row with **Jettison** button
  - Arm-confirm pattern: first click arms item (shows red "Confirm?" + Cancel), clicking elsewhere resets, second click fires action
  - `useTransition` + `router.refresh()` on success; inline error display

**Modified files:**
- `lib/actions/ships.ts` — added `jettisonCargo(shipSymbol, symbol, units)`: `POST /my/ships/{shipSymbol}/jettison`; body `{ symbol, units }`; busts `my-ships` tag
- `components/ships/ShipDetail.tsx` — removed inline `CargoManifest` function; imports `CargoManifest` from `./CargoManifest`

**Build:** `✓ tsc --noEmit` — zero type errors.

### 28. Orchestration hardening — SCAN_MARKET policy extraction

**Goal:** Continue the orchestration refactor by separating scan task decision policy from ship action execution, reducing regressions and making role->task->action layering clearer.

**New files:**
- `lib/automation/tasks/scan-market-policy.ts`
  - Added `decideScanMarketStep(...)` pure policy function
  - Added explicit decision union:
    - `SLEEP { sleepMs }`
    - `TRAVEL { targetWaypoint }`
    - `ENSURE_POSTURE { targetWaypoint, desiredStatus: "DOCKED" }`
    - `SCAN { targetWaypoint, nextRotationIndex }`
  - Uses `MARKET_FRESHNESS_MS` and rotation order to decide the next step deterministically

- `__tests__/lib/automation/scan-market-policy.test.ts`
  - Added focused unit coverage for policy behavior:
    - empty rotation sleep fallback
    - all-fresh sleep timing
    - rotated stale-target selection
    - dock vs travel decision split
    - scanned-index rotation advancement and wraparound

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickScanMarket` now delegates branching to `decideScanMarketStep`
  - Kept action execution in state machine (travel/dock/scan side effects)
  - Removed inlined stale-waypoint selection logic from `tickScanMarket`
  - Normalized `arrived` posture/travel helper outcomes to `TickResult` (`continue`)

**Validation:**
- `npm test` ✅ (71/71)
- `npm run build` ✅

### 29. Orchestration hierarchy expansion — SELL/REFUEL policy extraction

**Goal:** Continue role->task->action modularization by extracting policy logic for SELL and REFUEL tasks into pure decision modules, keeping side-effect execution in the state machine.

**New files:**
- `lib/automation/tasks/sell-policy.ts`
  - Added `decideSellStep(...)` pure decision function with explicit decisions:
    - `TRAVEL`, `ENSURE_POSTURE`, `REFINE`, `SELL`, `COMPLETE`
  - Encodes sell flow ordering (arrive, dock, optional refine, sell item, finish).

- `lib/automation/tasks/refuel-policy.ts`
  - Added `decideRefuelStep(...)` pure decision function with explicit decisions:
    - `WAIT_IN_TRANSIT`, `ENSURE_POSTURE`, `SET_FLIGHT_MODE`, `TRAVEL`, `REFUEL`
  - Encodes refuel progression + drift fallback trigger as deterministic policy.

- `__tests__/lib/automation/sell-policy.test.ts`
  - Added focused policy tests for travel/dock/refine/sell/complete branches.

- `__tests__/lib/automation/refuel-policy.test.ts`
  - Added focused policy tests for transit wait, posture ensure, flight-mode switch, travel, and refuel branches.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickSell` now delegates decision-making to `decideSellStep` and executes each returned decision branch.
  - `tickRefuel` now delegates decision-making to `decideRefuelStep` and executes each returned decision branch.
  - Preserved existing side effects, fallback behavior, failure formatting, and credit event recording.

- `lib/automation/types.ts`
  - Added documented `FleetActionType` union to formalize action layer vocabulary.
  - Clarified role/task/action hierarchy comments for long-term organization.

- `.opencode/plans/fleet-orchestration.md`
  - Added explicit hierarchy section (`Role -> Task -> Action`), status of extracted policies, and target file organization.
  - Updated task coverage notes for SCAN_MARKET/SELL/REFUEL policy extraction.

**Validation:**
- `npm test` ✅ (83/83)
- `npm run build` ✅

### 30. Orchestration hierarchy expansion — MINE policy extraction

**Goal:** Continue role->task->action modularization by extracting MINE task branching into a pure policy module while keeping all API side effects in the state machine.

**New files:**
- `lib/automation/tasks/mine-policy.ts`
  - Added `decideMineStep(...)` pure decision function with explicit decisions:
    - `WAIT_IN_TRANSIT`, `FAIL_LOW_FUEL`, `TRAVEL`, `ENSURE_POSTURE`, `WAIT_COOLDOWN`,
      `WAIT_FOR_HAULER`, `SET_WAITING_FOR_HAULER`, `COMPLETE`,
      `EXTRACT_WITH_SURVEY`, `CREATE_SURVEY`, `EXTRACT`
  - Encodes handoff threshold, contract-full completion, cooldown wait, and survey/extract branching.

- `__tests__/lib/automation/mine-policy.test.ts`
  - Added focused policy tests for transit/fuel/travel/orbit/cooldown/hauler/contract/survey/extract branches.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickMine` now delegates decision-making to `decideMineStep` and executes each returned decision branch.
  - Preserved existing behavior for:
    - low-fuel failure signaling,
    - hauler wait metadata updates,
    - survey exhaustion cleanup,
    - survey creation persistence,
    - extract fallback flow.

- `.opencode/plans/fleet-orchestration.md`
  - Updated hierarchy status and task coverage to mark `MINE` policy extraction.

**Validation:**
- `npm test` ✅ (95/95)
- `npm run build` ✅

### 31. Orchestration hierarchy expansion — HAUL policy extraction

**Goal:** Continue role->task->action modularization by extracting HAUL task branching into a pure policy module while keeping transfer/sell/refine API effects in the state machine.

**New files:**
- `lib/automation/tasks/haul-policy.ts`
  - Added `decideHaulStep(...)` pure decision function with explicit decisions:
    - `TRAVEL`, `ENSURE_POSTURE`, `PICKUP_FROM_MINERS`, `REFINE`, `SELL`, `COMPLETE`, `WAIT`
  - Encodes pickup-vs-sell phase selection, posture requirements, refine-before-sell ordering, and single-run completion behavior.

- `__tests__/lib/automation/haul-policy.test.ts`
  - Added focused policy tests for travel/posture/pickup/refine/sell/single-run-complete/wait branches.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickHaul` now delegates branching to `decideHaulStep`.
  - Preserved existing side effects for miner cargo transfer, miner waiting-flag clearing, refine, sell, sell fallback/jettison behavior, and credit-event recording.

- `.opencode/plans/fleet-orchestration.md`
  - Updated hierarchy extraction status and task coverage to mark `HAUL` policy extraction.

**Validation:**
- `npm test` ✅ (104/104)
- `npm run build` ✅

### 27. Travel posture decoupling in fleet tick handlers

**Goal:** Make same-system travel helper movement-only so task handlers own dock/orbit posture decisions explicitly.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `advanceTravelToWaypoint(...)` no longer accepts `desiredStatus` and no longer auto-docks/auto-orbits at destination; it now only:
    - returns `"arrived"` when at `targetWaypoint`
    - handles origin posture prep (dock->orbit), fuel-stop routing, flight-mode patching, and navigate requests
  - Added `ensureShipStatusAtWaypoint(...)` helper to own destination posture transitions with structured failures:
    - validates waypoint match
    - enforces `DOCKED` or `IN_ORBIT`
  - Updated all major task tick handlers to call travel + explicit posture steps:
    - `MINE`, `SIPHON`, `SURVEY`: travel to waypoint then explicitly ensure `IN_ORBIT`
    - `HAUL`: travel to destination then ensure `DOCKED` (sell) or `IN_ORBIT` (pickup)
    - `SELL`, `DELIVER_CONTRACT`, `REPAIR`, `PURCHASE`: travel then explicitly ensure `DOCKED`
    - `SCAN_MARKET`: travel only, then explicitly dock before scan; keeps post-scan orbit behavior

**Validation:**
- `npm run test` ✅ (65/65)
- `npx tsc --noEmit` ✅

### Task 3 — Market Intelligence & Trade Valuation

**New files:**
- `lib/automation/market-intelligence.ts` — `import "server-only"` SQLite-only helpers:
  - `getBestSellMarket(tradeSymbol, ship, resetDate)` — scans all MARKETPLACE waypoints in ship's system via `getCachedSystemWaypoints`; checks post-reset snapshots; returns `{ waypointSymbol, sellPrice }` for highest IMPORT/EXCHANGE sell price, or null on cache miss
  - `getFuelSourcesInSystem(waypoints, resetDate)` — ports `isFuelSource` logic from `routing.ts`: FUEL_STATION type always qualifies; MARKETPLACE waypoints qualify only if snapshot shows FUEL as EXPORT/EXCHANGE
  - `getNearestShipyard(waypoints, shipX, shipY)` — filters SHIPYARD trait, returns nearest by Euclidean distance (or null)
  - `getNearestFuelSource(waypoints, shipX, shipY, resetDate)` — delegates to `getFuelSourcesInSystem`, returns nearest (or null)

- `lib/automation/trade-valuation.ts` — `import "server-only"` trade ranking helpers:
  - `GoodValuation` interface (exported locally, not in types.ts): `tradeSymbol`, `bestSellPrice`, `bestMarketWaypoint`, `estimatedCreditsPerHour`
  - `RARITY_MULTIPLIERS` map: COMMON_METAL_DEPOSITS=1, PRECIOUS_METAL_DEPOSITS=1.5, RARE_METAL_DEPOSITS=2, MINERAL_DEPOSITS=1, ICE_CRYSTALS=0.8
  - Private `getBestSellPriceInSystem(tradeSymbol, waypoints, resetDate)` — waypoint-array version of `getBestSellMarket`; avoids needing a Ship object
  - `rankMinableGoods(systemSymbol, resetDate)` — iterates `MINEABLE_GOODS`; calls `getBestSellPriceInSystem`; applies rarity multiplier from `DEPOSIT_TRAIT_MAP`; excludes goods with no known sell market; returns descending by `estimatedCreditsPerHour`
  - `shouldAcceptContract(contract, goodValuations)` — returns false if already accepted/fulfilled, if any required good has no known valuation, or if `onFulfilled <= sum(unitsRequired * bestSellPrice)`; returns true when contract payment beats free market

**Build:** `✓ tsc --noEmit` — zero type errors.


**New files:**
- `lib/actions/automation.ts` — `"use server"` actions for fleet automation control:
  - `enableShipAutomation(shipSymbol)` — upserts ship_roles with `automationEnabled=true` via `enableAutomation()`
  - `disableShipAutomation(shipSymbol)` — fetches all tasks for ship, marks IN_PROGRESS→FAILED and ASSIGNED→PENDING, then calls `disableAutomation()`
  - `enableFleetAutomation(shipSymbols[])` — iterates and calls `enableShipAutomation` per ship; fail-fast on first error
  - `disableFleetAutomation()` — calls `getAutomatedShips()` then `disableShipAutomation` for each; fail-fast on first error
  - `pauseAutomation()` — calls `pauseDaemon()` from daemon-state
  - `resumeAutomation()` — calls `resumeDaemon()` from daemon-state
  - `overrideShipTask(shipSymbol, taskType, metadata)` — fails any IN_PROGRESS/ASSIGNED tasks, creates new task via `createFleetTask`, assigns via `assignFleetTask` + `updateFleetTaskStatus('ASSIGNED')`, sets `currentTaskId` via `setShipCurrentTask`; returns `{ taskId }`

All functions use `try/catch` with `return { error: String(err) }` (DB ops, not SpaceTraders API calls, so `formatApiError` is not needed).

**Build:** `✓ tsc --noEmit` — zero type errors.


**New files:**
- `lib/db/surveys.ts` — SQLite helpers: `saveSurveys(surveys[])` (upsert by signature), `getSurveysForWaypoint(waypointSymbol)` (filter non-expired), `deleteSurveyBySignature(signature)`, `deleteExpiredSurveys()`, `storedSurveyToApiSurvey(row)` (server-side only).
- `lib/mining-utils.ts` — client-safe pure utilities:
  - `StoredSurvey` type (mirrors Drizzle inferred type — defined here so client components can import without pulling in the DB layer)
  - `DEPOSIT_TRAIT_MAP: Record<string, WaypointTraitSymbol>` — maps trade symbols to waypoint traits (common/precious/rare metal, mineral, ice)
  - `waypointHasDeposit(waypoint, depositSymbol)` — checks extractable type + trait
  - `findBestMiningWaypoint(waypoints, depositSymbol, shipX, shipY)` — returns nearest qualifying waypoint by Euclidean distance
  - `pickBestSurvey(surveys, targetSymbol)` — filters non-expired + has target, sorts by deposit count descending
  - `storedSurveyToApiSurvey(row)` — client-safe version (no DB dependency)
- `lib/actions/surveys.ts` — `removeSurvey(signature)` server action; calls `deleteSurveyBySignature`.

**Modified files:**
- `lib/db/schema.ts` — added `surveys` table (signature PK, waypoint_symbol indexed, deposits JSON, expiration indexed, size, created_at); added `targetWaypoint` column to `miningJobs`.
- `lib/db/client.ts` — added `CREATE TABLE IF NOT EXISTS surveys` DDL + indexes; added try/catch `ALTER TABLE mining_jobs ADD COLUMN target_waypoint TEXT` migration (idempotent for existing DBs).
- `lib/db/mining-jobs.ts` — added `targetWaypoint?: string` to `createMiningJob` params + insert values.
- `lib/actions/ships.ts` — imported `saveSurveys`; updated `createSurvey` to call `saveSurveys(data.data.surveys)` before returning; added `extractResourcesWithSurvey(shipSymbol, survey)` server action (POST `/my/ships/{s}/extract/survey`).
- `lib/actions/mining.ts` — `startMiningJob` now: fetches ship + system waypoints (SQLite-cached) when `deliverSymbol` is set; calls `findBestMiningWaypoint`; returns error if no suitable waypoint in system; stores `targetWaypoint` on job row.
- `lib/dal.ts` — added `getSurveysForWaypoint(waypointSymbol)` React.cache wrapper (synchronous SQLite read); re-exports `StoredSurvey` from `lib/mining-utils.ts`.
- `components/ships/ShipDetail.tsx` — imports `getSurveysForWaypoint`; computes `surveyWaypoint` (job's targetWaypoint or current waypoint); passes `surveys: StoredSurvey[]` prop to `NavControls`.
- `components/ships/NavControls.tsx` — full loop rewrite:
  - New props: `surveys: StoredSurvey[]`
  - `shouldNavigateToTarget` — true when ship is not at `activeJob.targetWaypoint` and not IN_TRANSIT
  - `atTarget` — gates `shouldAutoExtract` (loop only fires at correct waypoint)
  - `useEffect([shouldNavigateToTarget])` — orbits (if DOCKED) then navigates to target waypoint
  - `useEffect([arrival, isTransit])` — arrival watcher: schedules `router.refresh()` 500ms after `nav.route.arrival` when IN_TRANSIT with active job
  - Loop branches in `useEffect([shouldAutoExtract])`:
    - **A** — no `deliverSymbol`: plain extract unchanged
    - **B** — `deliverSymbol` + valid `bestSurvey` (from `pickBestSurvey`): `extractResourcesWithSurvey`; on exhaustion error (`"exhaust"` or `"expir"` in message) → `removeSurvey` + clear error + refresh; on other errors → stop job
    - **C** — `deliverSymbol` + no surveys: re-survey if `canSurvey(ship, wp)`; else plain extract
  - Guard effect updated: allows IN_TRANSIT without stopping (auto-nav is intentional)
  - `AutoExtractPanel` updated: target waypoint row (with "not at target" badge), survey summary line (`N surveys held, best expires Xm` or `No surveys held`), `isSurveying` and `isNavigating` status lines, error display inside panel

**Loop state machine (per tick):**
1. `shouldAutoExtract` = IN_ORBIT + at target + cooldown=0 + !pending + canExtract
2. Stop conditions: cargo full OR contract term met
3. Branch A: no target symbol → plain extract
4. Branch B/C: target symbol → pick survey → extract with survey OR re-survey OR plain extract
5. Survey exhaustion: remove survey from SQLite → clear error → refresh → loop re-evaluates with fresh surveys prop

**Key decisions:**
- `StoredSurvey` canonical type lives in `lib/mining-utils.ts` (not `lib/db/surveys.ts`) so client components can import it without bundling better-sqlite3
- `storedSurveyToApiSurvey` also in `lib/mining-utils.ts` for the same reason
- Survey mismatch at target → re-survey (not navigate away)
- Error UX for no-valid-waypoint → `AutoExtractPanel` error state
- Survey display → summary line only (count + best expiry)
- `surveys` prop comes from `ShipDetail` (server read on every `router.refresh()` — no client-side survey state)

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.


### 18. Deliver-then-resume loop

**Goal:** When cargo is full (or contract amount reached), automatically navigate to the contract delivery destination, dock, deliver, auto-sell non-target cargo, then resume mining — until the contract term is fully fulfilled.

**Modified files:**

- `lib/db/schema.ts` — added `phase text NOT NULL DEFAULT 'mining'` column to `miningJobs` (`'mining' | 'delivering'`)
- `lib/db/client.ts` — added idempotent `ALTER TABLE mining_jobs ADD COLUMN phase TEXT NOT NULL DEFAULT 'mining'` try/catch migration
- `lib/db/mining-jobs.ts` — added `updateMiningJobPhase(id, phase)` helper
- `lib/actions/mining.ts` — imported `updateMiningJobPhase`; added `setMiningJobPhase(jobId, phase)` server action
- `lib/actions/contracts.ts` — replaced previous stub `deliverCargo` (returned only `{ error? }`) with full version returning `{ contract?, cargo?, error? }` — so callers can inspect fresh contract state and decide whether to continue mining or stop; added `ShipCargo` type import
- `components/ships/NavControls.tsx` — major additions:
  - Added imports: `setMiningJobPhase`, `deliverCargo`, `sellCargo`, `TradeSymbol`
  - Added derived values: `jobPhase`, `isDelivering`, `deliverTerm`, `destinationSymbol`
  - Added derived values: `showSell`, `deliverableTerms`, `sellableItems` (were undefined — pre-existing bug fixed)
  - Fixed pre-existing bug: `showRefuelFromCargo` → `canRefuelFromCargo(ship)`
  - Updated `shouldNavigateToTarget` and `shouldAutoExtract` — both gated on `!isDelivering`
  - Added delivery booleans: `shouldNavigateToDeliver`, `shouldDockForDelivery`, `shouldDeliverAndSell`
  - Updated extraction loop stop conditions: cargo full or contract met + has goods → `setMiningJobPhase('delivering')` instead of `stopMiningJob`; no goods → still stop
  - Updated guard effect: `!isDelivering` guard added so DOCKED-at-delivery doesn't kill the job
  - Added Effect 1 (deliver phase): navigate to delivery destination; cross-system → error + stop; DOCKED → orbit first
  - Added Effect 2 (deliver phase): dock at delivery waypoint
  - Added Effect 3 (deliver phase): deliver cargo (units = `min(inCargo, liveTargetUnits ?? inCargo)`); auto-sell non-target inventory if destination has MARKETPLACE (uses fresh cargo from delivery response); if term still unsatisfied → `setMiningJobPhase('mining')` to resume; if fulfilled → `stopMiningJob`
  - Moved `AutoExtractPanel` outside `{status === 'IN_ORBIT'}` gate — now shown whenever `showExtract || activeJob?.status === 'running'` (visible during delivery phase)
  - Added `AutoExtractPanel` props: `isNavigatingToDeliver`, `isDockingForDelivery`, `isDeliveringCargo`
  - Added delivery status lines in `AutoExtractPanel` running state: "Navigating to delivery…", "Docking…", "Delivering cargo…", "Ready to deliver…"

**Loop phases:**

| Phase | Trigger | Actions |
|---|---|---|
| `mining` | job start / after delivery | navigate → orbit → survey → extract loop |
| `delivering` | cargo full or target units reached | navigate → dock → deliver + sell → back to `mining` or stop |

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 19. MINEABLE_GOODS filter — raw-ore-only contract dropdown

**Goal:** Prevent the auto-extract loop from being offered contracts it cannot fulfill (processed metals require a refinery — not obtainable by direct extraction).

**Modified files:**

- `lib/mining-utils.ts`:
  - Fixed `DEPOSIT_TRAIT_MAP`: moved `PLATINUM_ORE` from `RARE_METAL_DEPOSITS` → `PRECIOUS_METAL_DEPOSITS` (matches game docs)
  - Added `export const MINEABLE_GOODS = new Set(Object.keys(DEPOSIT_TRAIT_MAP))` — set of all directly-extractable trade symbols; self-maintaining (stays in sync with map automatically)
- `components/ships/NavControls.tsx`:
  - Added `MINEABLE_GOODS` to import from `@/lib/mining-utils`
  - In `buildDropdownOptions`: added `if (!MINEABLE_GOODS.has(term.tradeSymbol)) continue;` guard — excludes `COPPER`, `IRON`, `ALUMINUM`, `SILVER`, `GOLD`, `PLATINUM`, `URANITE`, `MERITIUM` and any other processed/refined symbols from appearing in the start-job dropdown

**MINEABLE_GOODS set contents** (14 symbols): `IRON_ORE`, `COPPER_ORE`, `ALUMINUM_ORE`, `SILVER_ORE`, `GOLD_ORE`, `DIAMONDS`, `PLATINUM_ORE`, `URANITE_ORE`, `MERITIUM_ORE`, `QUARTZ_SAND`, `SILICON_CRYSTALS`, `PRECIOUS_STONES`, `ICE_WATER`, `AMMONIA_ICE`

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 20. Initialize mining loop from anywhere

**Goal:** Allow any ship with a mining laser to start the auto-extract loop regardless of current nav status or waypoint type. The loop navigates to the nearest extractable waypoint on its own.

**Modified files:**

- `lib/ship-capabilities.ts` — added `hasMiningLaser(ship): boolean`: checks for `MOUNT_MINING_LASER_*` mount; no waypoint required
- `lib/actions/mining.ts` — `startMiningJob` now **always** fetches ship + system waypoints and finds `targetWaypoint`:
  - With `deliverSymbol`: existing logic — nearest waypoint with the specific deposit trait
  - Without `deliverSymbol`: `findBestMiningWaypoint(waypoints, "", ...)` — empty string hits the "any extractable waypoint" fallback in `waypointHasDeposit`; error if no extractable waypoint in system
  - `targetWaypoint` is now always defined on every created job
- `components/ships/ShipDetail.tsx` — `needsContracts` condition now uses `hasMiningLaser(ship)` instead of `canExtract(ship, currentWaypoint)` — contracts fetched for any mining ship regardless of status/location
- `components/ships/NavControls.tsx`:
  - Added `hasMiningLaser` import from `lib/ship-capabilities`
  - Added `showAutoExtract = hasMiningLaser(ship)` derived value
  - Moved `AutoExtractPanel` **outside** the `isTransit` ternary — visible during transit (loop effects are all guarded on `status !== 'IN_TRANSIT'`; arrival watcher resumes loop after landing)
  - Gate changed: `showExtract || activeJob?.status === 'running'` → `showAutoExtract || activeJob?.status === 'running'`

**Result:** A mining ship docked at a space station (or mid-transit) can now open the Auto-Extract panel, select a contract, and hit Start. The loop will immediately navigate to the nearest suitable asteroid and begin the full mine → deliver → resume cycle.

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 21. Shipyard route + ship purchase/maintenance (`/shipyards/[waypointSymbol]`)

**New files:**
- `lib/api/queries/shipyard.ts` — `getShipyard(token, waypointSymbol)`: `'use cache'`, `cacheTag('shipyard-{wps}')`, `cacheLife('minutes')`
- `lib/actions/shipyard.ts` — 7 server actions: `purchaseShip`, `repairShip`, `scrapShip`, `installMount`, `removeMount`, `installModule`, `removeModule`; all revalidate `my-ships` + `my-agent`; `purchaseShip` also revalidates `shipyard-{wps}`
- `components/shipyards/ShipPurchasePanel.tsx` — `'use client'`; rich mode (ship cards with specs + buy) vs sparse mode (symbol list); cargo capacity derived from `MODULE_CARGO_HOLD_*` module capacities (ShipyardShip has no `cargo` field)
- `components/shipyards/ShipMaintenancePanel.tsx` — `'use client'`; condition bars + repair; mounts/modules install/remove; scrap with 2-click confirm
- `components/shipyards/ShipyardView.tsx` — async RSC; parallel fetches shipyard + ships; identifies docked ships; parallel `getRepairCost`/`getScrapValue` per docked ship
- `components/shipyards/ShipyardViewSkeleton.tsx` — pulse skeleton
- `app/shipyards/[waypointSymbol]/` — `page.tsx`, `loading.tsx`, `error.tsx`

**Modified files:**
- `lib/api/queries/ships.ts` — added `getRepairCost(token, shipSymbol)`, `getScrapValue(token, shipSymbol)` (uncached — live estimates)
- `lib/dal.ts` — added `getShipyard`, `getRepairCost`, `getScrapValue` React.cache wrappers
- `components/systems/WaypointItem.tsx` — `Shipyard →` link alongside `Market →`

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 22. Contract delivery UI in CargoManifest

**Goal:** Show a Deliver button in the cargo manifest when the ship is DOCKED at a contract delivery destination and has the required goods.

**Modified files:**
- `components/ships/ShipDetail.tsx` — computes `deliverableMap: DeliverableMap` (map of tradeSymbol → `{contractId, units}[]`) from `acceptedContracts` when DOCKED; passes it to `CargoManifest`
- `components/ships/CargoManifest.tsx` — added `DeliverableItem` + `DeliverableMap` exported types; added `deliverableMap` prop; renders green "Contract delivery — X units → Deliver" banner per eligible cargo item; calls `deliverCargo` server action + `router.refresh()`

**Key design:** Delivery units = `min(cargoUnits, unitsRequired - unitsFulfilled)` — delivers the max useful amount in one tap. Multiple contracts per trade symbol each get their own button.

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 23. Refactor: ShipRoutingSection + SendShipPanel → components/shared/

**Goal:** Both components were in `components/markets/` but used by shipyard, systems, and an actions file — tech debt.

**Changes:**
- Created `components/shared/` directory
- Moved `components/markets/ShipRoutingSection.tsx` → `components/shared/ShipRoutingSection.tsx`
- Moved `components/markets/SendShipPanel.tsx` → `components/shared/SendShipPanel.tsx`
- Updated all consumers: `MarketView.tsx`, `ShipyardView.tsx`, `WaypointSendShip.tsx`, `lib/actions/routing.ts`

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### 24. Persistent primary nav + Markets/Shipyards top-level hubs

**Goal:** Keep core navigation visible across all main routes and promote Markets/Shipyards to first-class top-level destinations.

**New files:**
- `lib/navigation/main-nav.ts` — shared nav model + helpers:
  - `MAIN_NAV_ITEMS` now includes `Agents`, `Contracts`, `Fleet`, `Revenue`, `Systems`, `Markets`, `Shipyards`
  - `resolveDashboardTab(raw)` preserves existing `/?tab=` behavior for dashboard tabs
  - `resolveActiveMainNav(pathname, tabParam)` maps active state by route (`/ships/*`→Fleet, `/systems/*`→Systems, `/markets/*`→Markets, `/shipyards/*`→Shipyards)
- `components/navigation/MainNav.tsx` — client nav component using `usePathname` + `useSearchParams` with active styling parity and a fallback export for Suspense

### 25. Command-role orchestration priority flow (in progress)

**Goal:** Keep the command frigate focused on growth priorities (purchase/contracts), and only use hauling as fallback work with finite start/end conditions.

**Implemented in this pass:**
- Added `COMMAND` to automation `ShipRole` in `lib/automation/types.ts`.
- Added command role styling in `components/dashboard/FleetAutomationPanel.tsx` and `components/dashboard/FleetLivePanel.tsx`.
- Updated orchestrator command selection in `lib/automation/fleet-orchestrator.ts`:
  - stable command election (prefer existing COMMAND row, fallback lexicographic)
  - sticky command role preservation across task assignment
  - phase detection excludes elected command ship from dedicated miner count
- Reordered tick flow to prioritize purchase attempts before idle assignment in bootstrap/growth phases.
- Changed command fallback behavior to hauling via hauler coordination (no scout/miner fallback assignment for idle command ship).
- Added finite command-haul metadata (`HaulTaskMeta.singleRun`) and lifecycle state (`singleRunCollectedCargo`).
- Updated `tickHaul` in `lib/automation/ship-state-machine.ts` so single-run command haul tasks complete after pickup/unload cycle (or immediately when no pickup work is available), enabling fast priority re-evaluation next tick.

### 26. Same-system unified travel execution (in progress)

**Goal:** Centralize same-system travel decisions/execution (fuel checks, flight mode changes, refuel-stop routing, orbit/dock transitions) so tasks do not duplicate fragile movement logic.

**Implemented in this pass:**
- Added shared travel planner/executor helpers in `lib/automation/ship-state-machine.ts`:
  - `planSameSystemTravelLeg(...)`
  - `runInPlaceTravelRefuel(...)`
  - `advanceTravelToWaypoint(...)`
- Unified movement handling for task handlers:
  - `MINE`, `HAUL`, `SIPHON`, `SURVEY`, `SELL`, `DELIVER_CONTRACT`, `REPAIR`, `SCAN_MARKET`, `PURCHASE`
- Travel helper now handles:
  - DOCKED/IN_ORBIT transitions
  - same-system fuel estimation with preferred mode first, `DRIFT` fallback
  - reachable fuel stop selection via `getNearestReachableFuelSource`
  - in-place refuel behavior (market first, cargo fallback)
  - structured failure messages (`failedTick`) for travel-blocked cases
- Added PURCHASE-specific failure backoff keying in `lib/automation/fleet-orchestrator.ts` (`PURCHASE:{shipyard}:{shipType}`) to prevent immediate fail/reassign loops when travel is temporarily impossible.
- `app/markets/page.tsx` — new top-level Markets hub page scaffold
- `app/shipyards/page.tsx` — new top-level Shipyards hub page scaffold
- `components/markets/MarketsOverview.tsx` — lightweight hub content + route handoff actions
- `components/shipyards/ShipyardsOverview.tsx` — lightweight hub content + route handoff actions

**Modified files:**
- `app/layout.tsx` — renders `MainNav` persistently under the header in a `<Suspense>` boundary (`cacheComponents` compatible)
- `app/page.tsx` — switched to shared `resolveDashboardTab`; removed duplicated tab constants
- `components/dashboard/Dashboard.tsx` — removed embedded tab bar; now content-only shell
- `components/dashboard/TabBar.tsx` — removed (replaced by shared persistent nav)
- `app/ships/[shipSymbol]/page.tsx` — removed per-page `← Fleet` strip; content now starts directly under persistent nav
- `app/ships/[shipSymbol]/loading.tsx` — removed static `← Fleet` loading strip
- `app/ships/[shipSymbol]/error.tsx` — removed redundant Fleet link; retry-only error card under persistent nav
- `app/systems/[systemSymbol]/page.tsx` — removed per-page `← Fleet` strip
- `app/systems/[systemSymbol]/error.tsx` — removed redundant Fleet link + stale import
- `app/markets/[waypointSymbol]/page.tsx` — aligned container with shared layout shell (`flex-1 px-6 py-8 max-w-5xl`)
- `app/markets/[waypointSymbol]/loading.tsx` — aligned loading shell with shared layout shell
- `app/markets/[waypointSymbol]/error.tsx` — aligned shell + changed fallback link to `← Markets`
- `app/shipyards/[waypointSymbol]/page.tsx` — aligned container with shared layout shell
- `app/shipyards/[waypointSymbol]/loading.tsx` — aligned loading shell with shared layout shell
- `app/shipyards/[waypointSymbol]/error.tsx` — aligned shell + changed fallback link to `← Shipyards`

**Key decisions:**
- Kept URL-based dashboard tab routing (`/?tab=...`) for backward compatibility and minimal impact.
- Added top-level `/markets` and `/shipyards` hubs as stable anchor routes for future expansion.
- Used route-prefix active matching for non-dashboard routes to avoid prop-drilling active tab state.
- Wrapped persistent nav in Suspense because `useSearchParams` + `usePathname` run in a client component and `cacheComponents` is enabled.

**Validation:**
- `npm run build` ✅

### 46. COMMAND purchase strategy: alternating MINER/SIPHON team expansion

**Goal:** Make COMMAND ship purchases team-aware in single-system play by
balancing MINER and SIPHON progression (fill existing teams first, then expand
market saturation), instead of relying only on static fleet-size indexing.

**Modified files:**
- `lib/automation/fleet-orchestrator/purchase.ts`
  - Added team expansion status modeling for `MINER` and `SIPHON` using:
    - in-system team counts,
    - team fill statuses (`evaluateTeamFillStatuses`),
    - per-type saturation caps from ranked base candidates.
  - Added helper selectors:
    - `summarizeTeamExpansionStatus(...)`
    - `chooseNextExpansionTeamType(...)`
    - `buildPreferredShipTypesForExpansion(...)`
    - `resolveFallbackShipType(...)`
  - Purchase selection now:
    1. computes actionable expansion demand for MINER vs SIPHON,
    2. picks the less-complete actionable type,
    3. prefers producer/hauler hulls to fill that type,
    4. falls back to configured `PURCHASE_PRIORITY` when needed.
  - Shipyard listing matching now selects first available hull from the preferred
    sequence instead of hard-failing on one static target type.
  - Purchase logs now include `expansionTarget` and `preferredShipTypes`.

- `__tests__/lib/automation/purchase-orchestrator.test.ts`
  - Added helper-level coverage for:
    - MINER/SIPHON balancing decision,
    - missing-hauler preference ordering,
    - fallback ship-type resolution beyond priority list length.

**Validation:**
- `npx vitest run __tests__/lib/automation/purchase-orchestrator.test.ts` ✅ (5/5)
- `npx tsc --noEmit` ✅

### 44. COMMAND shipyard-intel fallback for system-only fleet expansion

**Goal:** Ensure COMMAND prioritizes shipyard intel collection when fleet expansion needs ships but shipyard snapshots are missing, instead of defaulting into HAUL fallback.

**Modified files:**
- `lib/automation/fleet-orchestrator/purchase.ts`
  - Added shipyard snapshot awareness via `getLatestShipyardSnapshotsForWaypoints(...)`.
  - Added COMMAND intel gating helper logic:
    - `buildMissingShipyardIntelRoute(...)`
    - `isMissingShipyardIntelCoveredByScout(...)`
    - `shouldAssignCommandShipyardIntel(...)`
  - New behavior: when `PURCHASE_PRIORITY` indicates we still need ships and local shipyard snapshots are missing, COMMAND gets a high-priority `ACQUIRE_PRICING_DATA` task with `singlePass: true` (system-only route) unless a scout/probe already covers those shipyards.
  - Purchase flow now fetches shipyard details with `getLiveShipyard(...)` (background-safe + persists snapshots).
  - Exported `__test_only` helpers for focused orchestration tests.

- `lib/automation/types.ts`
  - Extended `AcquirePricingDataTaskMeta` with optional `singlePass?: boolean` for finite route runs.

- `lib/automation/tasks/scan-market-policy.ts`
  - Added `shouldCompleteAcquirePricingDataSinglePass(...)` helper.

- `lib/automation/ship-state-machine.ts`
  - Preserves and carries `singlePass` through normalized pricing metadata.
  - Completes `ACQUIRE_PRICING_DATA` task after one full loop when `singlePass` is enabled.

**New tests:**
- `__tests__/lib/automation/purchase-orchestrator.test.ts`
  - Covers command-intel assignment predicate and deterministic missing-shipyard route build.
- `__tests__/lib/automation/acquire-pricing-single-pass.test.ts`
  - Covers single-pass completion behavior through policy helper.

### 45. COMMAND hard-priority preemption over HAUL for missing shipyard intel

**Goal:** Make fleet expansion truly highest priority by forcing COMMAND to gather missing shipyard intel (and then purchase) even when probes/scouts have long routes and COMMAND is currently hauling.

**Modified files:**
- `lib/automation/fleet-orchestrator/purchase.ts`
  - Removed scout/probe coverage gate from command-intel assignment.
  - `shouldAssignCommandShipyardIntel(...)` now triggers whenever any local shipyard snapshot is missing.
  - Added `preemptCommandHaulTask(...)` helper and now preempts active COMMAND `HAUL` tasks by failing them before assigning:
    - `ACQUIRE_PRICING_DATA` (`singlePass: true`) for missing shipyard intel.
    - `PURCHASE` when affordable and eligible.
  - Preserves guard that COMMAND does **not** preempt non-HAUL tasks (e.g. REFUEL/REPAIR/PURCHASE itself).

- `__tests__/lib/automation/purchase-orchestrator.test.ts`
  - Updated predicate test to assert missing-intel-only behavior (independent of scout coverage).

**Validation:**
- `npm test -- __tests__/lib/automation/purchase-orchestrator.test.ts __tests__/lib/automation/acquire-pricing-single-pass.test.ts` ✅ (5/5)
- `npm run build` ✅


### SIPHON team haul pickup parity (waiting producer count)

**Goal:** Ensure HAUL pickup-phase behavior for SIPHON teams treats waiting
SIPHONERs as first-class producers in sell/pickup decisions.

**Modified files:**
- `lib/automation/tasks/haul-policy.ts`
  - Renamed policy input from `waitingMinersCount` to
    `waitingProducersCount` to reflect role-agnostic producer intent.
  - Updated pickup/sell decision checks to use producer count semantics.
- `lib/automation/ship-state-machine.ts`
  - `tickHaul(...)` now computes waiting producer count as
    `waitingMiners + waitingSiphoners` before calling `decideHaulStep(...)`.
  - Reuses the same pre-fetched `waitingSiphoners` list during
    `PICKUP_FROM_MINERS` execution to avoid duplicate reads.
- `__tests__/lib/automation/haul-policy.test.ts`
  - Updated decision input names to match the producer-count contract.
- `.opencode/plans/siphon-team-system-plan.md`
  - Documented that HAUL pickup readiness is based on all waiting producers
    (MINER + SIPHONER).

**Validation:**
- `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/siphon-policy.test.ts` ✅ (18/18)
- `npx tsc --noEmit` ✅

### 44. Zero-capacity scout DRIFT routing fix

**Goal:** Unblock `ACQUIRE_PRICING_DATA` travel for scout/probe ships with
`fuel.capacity === 0` while preserving normal refuel/cruise behavior for ships
that can carry fuel.

**Modified files:**
- `lib/automation/navigation/route-planner.ts`
  - Added `allowZeroFuelDrift` route-planning flag (`shipFuelCapacity === 0`).
  - Updated direct-leg and refuel-stop mode selection to allow DRIFT at
    `availableFuel === 0` only when `allowZeroFuelDrift` is true.
- `lib/routing.ts`
  - Updated same-system Dijkstra mode expansion to allow DRIFT edges from
    zero-fuel states only for capacity-0 ships.
  - Ensured the simulated edge fuel consumption is `0` for that special-case
    DRIFT leg so route summaries remain accurate.
- `__tests__/lib/automation/route-planner.test.ts`
  - Added coverage proving a capacity-0 ship at 0 fuel gets a direct DRIFT
    route.
  - Tightened blocked-route test to assert normal-capacity ships at 0 fuel
    still block when no reachable refuel stop exists.

**Validation:**
- `npm test -- __tests__/lib/automation/route-planner.test.ts` ✅ (6/6)
- `npm test -- __tests__/lib/automation/route-planner.test.ts __tests__/lib/nav-estimates.test.ts` ✅ (19/19)

### 45. Default all ships to automation ON

**Goal:** Make automation opt-out instead of opt-in so new ships and existing
ships without a `ship_roles` row are automatically managed.

**Modified files:**
- `lib/db/fleet.ts`
  - Changed `upsertShipRole(...)` insert fallback so missing
    `automationEnabled` defaults to enabled (`1`) instead of disabled (`0`).
  - Added `ensureShipRoleDefaults(shipSymbols)` helper that backfills missing
    `ship_roles` rows with `automationEnabled: true`.
- `lib/automation/fleet-orchestrator.ts`
  - Added `ensureShipRoleDefaults(...)` at start of `tick(...)` so ships fetched
    by the loop are immediately enrolled in automation by default.
- `app/api/fleet/live/route.ts`
  - Added `ensureShipRoleDefaults(...)` after live ship fetch so dashboard/live
    reads also self-heal missing role rows and reflect AUTO ON defaults.
- `components/dashboard/FleetData.tsx`
  - Added `ensureShipRoleDefaults(...)` during server-rendered dashboard data
    load to keep UI defaults aligned when opening the fleet page.

**Validation:**
- `npm run build` ✅
- `npm run lint` ⚠️ shows pre-existing unrelated repo lint issues (no new nav-related build blockers)

### 46. Fleet orchestrator directory refactor (balanced split)

**Goal:** Break up `lib/automation/fleet-orchestrator.ts` into a dedicated
directory with focused modules while preserving external imports and runtime behavior.

**New files:**
- `lib/automation/fleet-orchestrator.ts`
  - Compatibility shim that re-exports from the new directory entrypoint.
- `lib/automation/fleet-orchestrator/types.ts`
  - Shared local orchestrator types (`Ship`, `Waypoint`, contract/team context types, `GamePhase`).
- `lib/automation/fleet-orchestrator/pricing-route.ts`
  - Extracted pricing route helpers: `buildPricingDataTargets`, `partitionPricingRoute`.
- `lib/automation/fleet-orchestrator/helpers.ts`
  - Extracted utility/key helpers: task failure parsing, sell/purchase failure keys, waypoint-system parse.
- `lib/automation/fleet-orchestrator/state.ts`
  - Extracted module-level singleton state for eval tick counter + contract snapshot cache.
- `lib/automation/fleet-orchestrator/team-sync.ts`
  - Extracted MINER/SIPHON team synchronization flows.
- `lib/automation/fleet-orchestrator/phase.ts`
  - Extracted phase detection logic.
- `lib/automation/fleet-orchestrator/contracts.ts`
  - Extracted contract snapshot/term/evaluation flows.
- `lib/automation/fleet-orchestrator/tick-ships.ts`
  - Extracted ship task tick progression and failure bookkeeping.
- `lib/automation/fleet-orchestrator/maintenance.ts`
  - Extracted maintenance preemption flow.
- `lib/automation/fleet-orchestrator/waypoint-cache.ts`
  - Extracted waypoint prewarm flow.
- `lib/automation/fleet-orchestrator/scout-assignment.ts`
  - Extracted scout pricing-route assignment + scout fallback assignment.
- `lib/automation/fleet-orchestrator/purchase.ts`
  - Extracted purchase assignment flow.
- `lib/automation/fleet-orchestrator/task-assigners.ts`
  - Extracted task creation/assignment helpers (deliver, mine, siphon, survey, sell, jettison, hold-for-hauler).

**Modified files:**
- `lib/automation/fleet-orchestrator/index.ts`
  - Previous monolith moved into directory entrypoint and rewired to delegate to new modules.
  - Preserved public API (`FleetOrchestrator`, `__test_only`).
  - Reduced direct responsibilities to orchestration coordination + remaining high-coupling assignment flow.

**Compatibility notes:**
- Existing imports remain valid:
  - `@/lib/automation/fleet-orchestrator` (automation loop)
  - `@/lib/automation/fleet-orchestrator` `__test_only` (pricing route test)

**Validation:**
- `npx tsc --noEmit` ✅
- `npx eslint "lib/automation/fleet-orchestrator/index.ts" "lib/automation/fleet-orchestrator/*.ts"` ✅
- `npm test -- __tests__/lib/automation/pricing-route.test.ts` ✅ (3/3)

### 25. Markets/Shipyards hubs backed by discovered waypoints + SQLite snapshots

**Goal:** Populate `/markets` and `/shipyards` with cards for all discovered waypoints (from cached waypoint discovery), show last-known snapshot age, and provide per-card send-ship controls, while leaving automation behavior unchanged.

**New files:**
- `lib/db/shipyard.ts` — shipyard snapshot persistence/read helpers:
  - `saveShipyardSnapshot(shipyard)`
  - `getLatestShipyardSnapshot(waypointSymbol, resetDate)`
  - `getLatestShipyardSnapshotsForWaypoints(waypointSymbols, resetDate)`
- `components/shared/RelativeTime.tsx` — client relative time formatter (`just now`, `Xm ago`, `Xh ago`, `Xd ago`) with 1-minute refresh
- `components/shared/DiscoveredWaypointCard.tsx` — reusable hub card shell with:
  - waypoint/system labels
  - last-known timestamp (or `Never scanned`)
  - stat badges
  - `Open` link
  - inline send-ship accordion controls via existing `WaypointSendShip` components

**Modified files:**
- `lib/db/schema.ts`
  - added `shipyardSnapshots` table definition (`shipyard_snapshots`)
- `lib/db/client.ts`
  - added `CREATE TABLE IF NOT EXISTS shipyard_snapshots` + `idx_shipyard_snapshots_waypoint`
- `lib/db/reset.ts`
  - included `shipyard_snapshots` in reset purge path
- `lib/db/waypoints.ts`
  - added `getCachedWaypointsByTrait(traitSymbol, resetDate)` for discovered-waypoint hub reads
- `lib/db/market.ts`
  - added `MarketSnapshotRow` type
  - kept existing `getLatestMarketSnapshot` return shape (`Market | null`) for compatibility
  - added `getLatestMarketSnapshotsForWaypoints(waypointSymbols, resetDate)` for bulk latest-row lookup
- `lib/api/queries/shipyard.ts`
  - now best-effort persists every live shipyard response via `saveShipyardSnapshot`
- `components/markets/MarketsOverview.tsx`
  - replaced placeholder text with discovered market cards
  - source of truth:
    - discovered list from SQLite waypoint cache (`MARKETPLACE` trait)
    - latest-known data from `market_snapshots`
  - includes snapshot age + live-price/export/import counts + per-card send-ship
  - marks route as dynamic with `connection()` before reset-date read
- `components/shipyards/ShipyardsOverview.tsx`
  - replaced placeholder text with discovered shipyard cards
  - source of truth:
    - discovered list from SQLite waypoint cache (`SHIPYARD` trait)
    - latest-known data from `shipyard_snapshots`
  - includes snapshot age + listing/type/mod-fee stats + per-card send-ship
  - marks route as dynamic with `connection()` before reset-date read

**Key design decisions:**
- Show **all discovered** market/shipyard waypoints from cached discovery, even if never scanned.
- Last-known data is purely snapshot-backed (`market_snapshots` / `shipyard_snapshots`) and reset-safe.
- No automation changes: probe behavior remains market-scan only; shipyard snapshots are captured when shipyard endpoints are visited.
- Reused existing send-ship interaction model (`WaypointSendShip`) inside hub cards to avoid introducing a second routing UX.
- Preserved existing `getLatestMarketSnapshot()` return shape to avoid breaking automation/routing/test consumers; added bulk helper instead.

**Validation:**
- `npm test` ✅ (65/65)
- `npm run build` ✅
- `npm run lint` ⚠️ pre-existing unrelated lint errors remain elsewhere in repo

### 26. Hub card accordions for known imports/exports and prices

**Goal:** Extend market/shipyard hub cards with an accordion that shows detailed known snapshot data, while preserving the existing send-ship accordion and SQLite-backed data model.

**Modified files:**
- `components/shared/DiscoveredWaypointCard.tsx`
  - Added `KnownData` typed payload support (`market` / `shipyard` variants)
  - Added second accordion control: `Known data`
  - Added market details panel:
    - import/export/exchange counts
    - known live pricing table (`tradeGoods`) with good/type/buy/sell/supply
    - fallback guidance when no live pricing exists in snapshot
  - Added shipyard details panel:
    - known ship type badges (`shipTypes`)
    - listing price table from rich snapshots (`ships[]`)
    - modifications fee display when known
    - fallback guidance for sparse snapshots (types known, prices unavailable)
- `components/markets/MarketsOverview.tsx`
  - Maps snapshot data into `KnownData` payload per card
  - passes `knownData` into shared card component
- `components/shipyards/ShipyardsOverview.tsx`
  - Maps snapshot data into `KnownData` payload per card
  - passes `knownData` into shared card component

**Key decisions:**
- Shipyard card behavior follows option **1**:
  - always show known ship types from sparse/rich snapshots
  - show listing prices only when rich snapshot data exists
  - explicit note when price rows are unavailable
- Kept send-ship UI unchanged and parallel to known-data accordion.

**Validation:**
- `npm run build` ✅

### 27. Orchestration refactor: SIPHON policy extraction

**Goal:** Continue the role -> task -> action rewrite by extracting SIPHON task decision logic from the state machine into a pure policy module, matching the existing MINE/HAUL/SELL/REFUEL/SCAN_MARKET pattern.

**New files:**
- `lib/automation/tasks/siphon-policy.ts`
  - Added `SiphonDecision` union covering transit wait, low-fuel fail, travel, ensure-orbit, cooldown wait, full-cargo complete, capability-fail, and siphon action.
  - Added `decideSiphonStep(...)` pure decision function with deterministic branching and no side effects.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickSiphon` now delegates branching to `decideSiphonStep(...)`.
  - Kept action execution behavior unchanged (travel/orbit, siphon call, cooldown scheduling, logging/failure semantics).
  - Preserved waypoint-capability guard behavior by passing `canSiphonAtWaypoint` as `true | false | null` (null when cache is unavailable).
- `.opencode/plans/fleet-orchestration.md`
  - Updated policy extraction status and open-work notes to include SIPHON.

**New tests:**
- `__tests__/lib/automation/siphon-policy.test.ts`
  - Added focused unit coverage for all major SIPHON decision branches:
    - transit wait
    - low-fuel fail
    - travel to target
    - ensure orbit posture
    - cooldown wait
    - full-cargo complete
    - capability fail
    - siphon action when ready

**Validation:**
- Pending run in this pass (recommended: `npm test -- siphon-policy` then full `npm test`)

### 28. Orchestration refactor: SURVEY policy extraction

**Goal:** Continue the role -> task -> action rewrite by extracting SURVEY task decision policy from the state machine into a pure task policy module.

**New files:**
- `lib/automation/tasks/survey-policy.ts`
  - Added `SurveyDecision` union for transit wait, travel, ensure-orbit posture, cooldown wait, surveyor-mount fail, waypoint-capability fail, and survey action.
  - Added `decideSurveyStep(...)` pure decision function with deterministic inputs and no side effects.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickSurvey` now delegates branching to `decideSurveyStep(...)`.
  - Preserved existing behavior for travel/orbit execution, survey action invocation, cooldown next-tick scheduling, and completion semantics.
  - Preserved optional cache-based waypoint capability guard by passing `canSurveyAtWaypoint` as `true | false | null`.
- `.opencode/plans/fleet-orchestration.md`
  - Updated extraction status/open-work notes to include SURVEY.

**New tests:**
- `__tests__/lib/automation/survey-policy.test.ts`
  - Added focused unit coverage for all primary decision branches:
    - transit wait
    - travel to target
    - ensure orbit posture
    - cooldown wait
    - missing surveyor mount fail
    - unsurveyable waypoint fail
    - survey action when ready

**Validation:**
- Pending run in this pass (recommended: `npm test -- survey-policy` then full `npm test`)

### 29. Orchestration refactor: DELIVER_CONTRACT policy extraction

**Goal:** Continue the role -> task -> action rewrite by extracting DELIVER_CONTRACT decision policy from the state machine into a pure task policy module.

**New files:**
- `lib/automation/tasks/deliver-contract-policy.ts`
  - Added `DeliverContractDecision` union for transit wait, travel, dock, no-cargo fail, and deliver action.
  - Added `decideDeliverContractStep(...)` pure decision function with deterministic branching and no side effects.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickDeliverContract` now delegates branching to `decideDeliverContractStep(...)`.
  - Preserved existing behavior for travel/dock execution, delivery API call, contract cache invalidation callback, UI tag invalidation, and completion vs continue semantics.
- `.opencode/plans/fleet-orchestration.md`
  - Updated extraction status/open-work notes to include DELIVER_CONTRACT.

**New tests:**
- `__tests__/lib/automation/deliver-contract-policy.test.ts`
  - Added focused unit coverage for all primary decision branches:
    - transit wait
    - travel to destination
    - dock posture
    - fail when cargo missing/zero
    - deliver with held units

**Validation:**
- Pending run in this pass (recommended: `npm test -- deliver-contract-policy` then full `npm test`)

### 30. Orchestration refactor: PURCHASE policy extraction

**Goal:** Continue the role -> task -> action rewrite by extracting PURCHASE decision policy from the state machine into a pure task policy module.

**New files:**
- `lib/automation/tasks/purchase-policy.ts`
  - Added `PurchaseDecision` union for transit wait, travel, dock, and purchase action.
  - Added `decidePurchaseStep(...)` pure decision function with deterministic branching and no side effects.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickPurchase` now delegates branching to `decidePurchaseStep(...)`.
  - Preserved existing behavior for travel/dock execution, ship purchase action, and failure/completion semantics.
- `.opencode/plans/fleet-orchestration.md`
  - Updated extraction status/open-work notes to include PURCHASE.

**New tests:**
- `__tests__/lib/automation/purchase-policy.test.ts`
  - Added focused unit coverage for all primary decision branches:
    - transit wait
    - travel to target shipyard
    - dock posture at shipyard
    - purchase action when ready

**Validation:**
- Pending run in this pass (recommended: `npm test -- purchase-policy` then full `npm test`)

### 31. Orchestration refactor: REPAIR policy extraction

**Goal:** Continue the role -> task -> action rewrite by extracting REPAIR decision policy from the state machine into a pure task policy module.

**New files:**
- `lib/automation/tasks/repair-policy.ts`
  - Added `RepairDecision` union for transit wait, travel, dock, and repair action.
  - Added `decideRepairStep(...)` pure decision function with deterministic branching and no side effects.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - `tickRepair` now delegates branching to `decideRepairStep(...)`.
  - Preserved existing behavior for travel/dock execution, repair action, and failure/completion semantics.
- `.opencode/plans/fleet-orchestration.md`
  - Updated extraction status/open-work notes to include REPAIR.

**New tests:**
- `__tests__/lib/automation/repair-policy.test.ts`
  - Added focused unit coverage for all primary decision branches:
    - transit wait
    - travel to target shipyard
    - dock posture at target
    - repair action when ready

**Validation:**
- Pending run in this pass (recommended: `npm test -- repair-policy` then full `npm test`)

### 32. Policy naming standardization (posture decisions)

**Goal:** Normalize action naming across all extracted task policies so posture transitions are represented consistently.

**Standardization applied:**
- Replaced mixed posture decision names with one canonical action:
  - `ENSURE_ORBIT` -> `ENSURE_POSTURE`
  - `DOCK` -> `ENSURE_POSTURE`
- Added explicit posture target in decision payloads:
  - `desiredStatus: "IN_ORBIT" | "DOCKED"` (task-specific narrow union)

**Modified policy files:**
- `lib/automation/tasks/mine-policy.ts`
- `lib/automation/tasks/siphon-policy.ts`
- `lib/automation/tasks/survey-policy.ts`
- `lib/automation/tasks/sell-policy.ts`
- `lib/automation/tasks/scan-market-policy.ts`
- `lib/automation/tasks/deliver-contract-policy.ts`
- `lib/automation/tasks/purchase-policy.ts`
- `lib/automation/tasks/repair-policy.ts`

**Modified execution wiring:**
- `lib/automation/ship-state-machine.ts`
  - Updated task handlers to consume `ENSURE_POSTURE` uniformly and forward `decision.desiredStatus` to `ensureShipStatusAtWaypoint(...)`.

**Modified tests:**
- `__tests__/lib/automation/mine-policy.test.ts`
- `__tests__/lib/automation/siphon-policy.test.ts`
- `__tests__/lib/automation/survey-policy.test.ts`
- `__tests__/lib/automation/sell-policy.test.ts`
- `__tests__/lib/automation/scan-market-policy.test.ts`
- `__tests__/lib/automation/deliver-contract-policy.test.ts`
- `__tests__/lib/automation/purchase-policy.test.ts`
- `__tests__/lib/automation/repair-policy.test.ts`

**Validation:**
- Pending run in this pass (recommended: `npm test -- __tests__/lib/automation/*.test.ts` and `npm run build`)

### 33. Policy naming standardization (travel + flight-mode actions)

**Goal:** Extend policy vocabulary standardization beyond posture naming by normalizing refuel travel/flight-mode decisions to the shared action language used by other extracted tasks.

**Standardization applied:**
- Refuel policy decision names aligned with shared action vocabulary:
  - `ORBIT_TO_TRAVEL` -> `ENSURE_POSTURE` (`desiredStatus: "IN_ORBIT"`)
  - `DOCK_AT_TARGET` -> `ENSURE_POSTURE` (`desiredStatus: "DOCKED"`)
  - `SET_DRIFT_FOR_RANGE` -> `SET_FLIGHT_MODE` (`flightMode: "DRIFT"`)
  - `NAVIGATE` -> `TRAVEL`
- Resulting refuel decision set now uses:
  - `WAIT_IN_TRANSIT`, `ENSURE_POSTURE`, `SET_FLIGHT_MODE`, `TRAVEL`, `REFUEL`

**Modified files:**
- `lib/automation/tasks/refuel-policy.ts`
  - Updated decision union and output branches to canonical terms.
- `lib/automation/ship-state-machine.ts`
  - Updated `tickRefuel` switch branches to new decision names.
  - Reused `ensureShipStatusAtWaypoint(...)` for posture transitions (orbit/dock) to match other task handlers.
- `__tests__/lib/automation/refuel-policy.test.ts`
  - Updated expected decision names/payloads to standardized terms.
- `.opencode/plans/fleet-orchestration.md`
  - Added note for travel-action naming standardization in open-work/history section.
- `.opencode/plans/progress.md`
  - Updated historical extraction notes so older sections reflect current canonical naming.

**Remaining migration terminology check:**
- Searched automation task policies, state-machine handlers, tests, and planning notes for legacy terms (`DOCK`, `ENSURE_ORBIT`, `ORBIT_TO_TRAVEL`, `SET_DRIFT_FOR_RANGE`, `NAVIGATE`, `DOCK_AT_TARGET`).
- No active code/test usages remain; only intentionally historical mention retained in notes (`ENSURE_ORBIT` -> `ENSURE_POSTURE`).

**Validation:**
- `npm test -- __tests__/lib/automation/*.test.ts` ✅ (12 files, 79 tests)
- `npm run build` ✅

### 34. Policy standards documentation for future agents

**Goal:** Preserve canonical policy conventions in a durable doc so future agents continue the migration with consistent naming and structure.

**New file:**
- `.opencode/plans/automation-policy-standards.md`
  - Defines role/task/action contract and purity boundary for policy modules.
  - Defines canonical decision vocabulary (`TRAVEL`, `ENSURE_POSTURE`, `SET_FLIGHT_MODE`, etc.).
  - Documents prohibited legacy synonyms (`DOCK`, `ENSURE_ORBIT`, `ORBIT_TO_TRAVEL`, `DOCK_AT_TARGET`, etc.).
  - Documents policy module pattern, state-machine execution pattern, and test expectations.
  - Adds migration checklist for future task extractions and refactors.

**Cross-reference update:**
- `.opencode/plans/fleet-orchestration.md`
  - Added link in Operational Checklist to the new standards document.

**Validation:**
- Docs-only addition (no runtime behavior changes)

### 35. Scout pricing-intel loop expansion (same-system)

**Goal:** Rename scout scan task to reflect dual-source intel collection and move to deterministic in-system route loops with multi-scout partitioning.

**Modified files:**
- `lib/automation/types.ts`
  - Added `ACQUIRE_PRICING_DATA` fleet task/action naming.
  - Added `PricingDataRouteTarget` and `AcquirePricingDataTaskMeta` (`route`, `routeIndex`).
  - Kept legacy `SCAN_MARKET` + legacy metadata shape for persisted-row compatibility.

- `lib/automation/tasks/scan-market-policy.ts`
  - Reworked policy to `decideAcquirePricingDataStep(...)` with deterministic route behavior.
  - Removed staleness-based selection and freshness timing from normal scout loop behavior.
  - `SLEEP` now only applies when route is empty (fallback).

- `lib/automation/ship-state-machine.ts`
  - Replaced scout tick handler with `tickAcquirePricingData`.
  - At each waypoint, scans both data sources when available:
    - `getMarket(...)` when `hasMarket`
    - `getShipyard(...)` when `hasShipyard`
  - Supports legacy `SCAN_MARKET` metadata by upgrading old `waypointRotation` payloads in-memory.
  - Routes both `ACQUIRE_PRICING_DATA` and legacy `SCAN_MARKET` task types through the same handler.

- `lib/automation/fleet-orchestrator.ts`
  - Added waypoint target builder for both MARKETPLACE and SHIPYARD traits.
  - Added deterministic nearest-neighbor route ordering helper.
  - Added contiguous route partitioning helper for N scouts in a system.
  - Scout assignment now groups idle scouts by system and assigns partitioned `ACQUIRE_PRICING_DATA` tasks.
  - Fallback scout assignment now uses `ACQUIRE_PRICING_DATA` route metadata.

- `lib/automation/fleet-config.ts`
  - Replaced market-freshness scout constant with `SCOUT_ROUTE_EMPTY_SLEEP_MS`.
  - Updated idle fallback docs to reference `ACQUIRE_PRICING_DATA`.

- `components/dashboard/FleetLivePanel.tsx`
  - Updated task label display to `Task: ACQUIRE_PRICING_DATA` (including legacy case).

- `components/dashboard/FleetAutomationPanel.tsx`
  - Updated task description display for `ACQUIRE_PRICING_DATA` (including legacy case).

- `lib/db/fleet.ts`, `lib/db/market.ts`
  - Updated comments/docs to remove stale `SCAN_MARKET` freshness language.

- `.opencode/plans/fleet-orchestration.md`
  - Updated task naming/coverage docs for `ACQUIRE_PRICING_DATA` behavior.

**New files:**
- `__tests__/lib/automation/pricing-route.test.ts`
  - Validates pricing-target extraction (including dual-trait waypoint behavior).
  - Validates route partitioning coverage and partition caps.

**Modified tests:**
- `__tests__/lib/automation/scan-market-policy.test.ts`
  - Rewritten for `decideAcquirePricingDataStep` deterministic route behavior.

**Validation:**
- `npm test -- __tests__/lib/automation/scan-market-policy.test.ts __tests__/lib/automation/pricing-route.test.ts` ✅ (2 files, 8 tests)
- `npm run build` ✅

### 36. Transit-aware task execution hardening

**Goal:** Prevent command issuance while ships are in transit and reduce posture/travel loops by enforcing ETA-aware waiting at task execution level.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - Added top-level transit guard in `tickShip(...)`:
    - if `ship.nav.status === "IN_TRANSIT"`, sets `nextTickAt` via `calcNextTickAt(ship)` and returns `continue`.
  - Added transit guard in `ensureShipStatusAtWaypoint(...)` to avoid dock/orbit commands during transit.
  - Updated `advanceTravelToWaypoint(...)` ordering so same-waypoint refuel-stop handling runs before dock->orbit transition (prevents orbit/dock oscillation at refuel-stop points).
  - Added `WAIT_IN_TRANSIT` execution branches for policy-driven tasks where missing:
    - `HAUL`, `SELL`, `ACQUIRE_PRICING_DATA`.

- `lib/automation/tasks/haul-policy.ts`
  - Added explicit `WAIT_IN_TRANSIT` decision branch and early return when ship is moving.

- `lib/automation/tasks/sell-policy.ts`
  - Added explicit `WAIT_IN_TRANSIT` decision branch and early return when ship is moving.

- `lib/automation/tasks/scan-market-policy.ts`
  - Added explicit `WAIT_IN_TRANSIT` decision branch for scout pricing route policy.

- `lib/automation/fleet-orchestrator.ts`
  - Added assignment guard in `assignIdleShips(...)` to skip ships currently in transit.
  - Added maintenance guard in `checkMaintenance(...)` to skip in-transit ships so orchestrator avoids preemptive command churn while moving.

**Modified tests:**
- `__tests__/lib/automation/haul-policy.test.ts`
  - Added transit-wait coverage.
- `__tests__/lib/automation/sell-policy.test.ts`
  - Added transit-wait coverage.
- `__tests__/lib/automation/scan-market-policy.test.ts`
  - Added transit-wait coverage for pricing route decisions.

**Validation:**
- `npm test -- __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/scan-market-policy.test.ts __tests__/lib/automation/pricing-route.test.ts` ✅ (4 files, 26 tests)
- `npm run build` ✅

### 37. Travel and route architecture plan logged

**Goal:** Capture the phased architecture plan for task-level route execution before session rollover/compaction.

**New file:**
- `.opencode/plans/travel-route-architecture-plan.md`
  - Defines objective, current-state gap, target architecture, scope, and phased implementation.
  - Includes testing strategy, acceptance criteria, risk controls, and rollout notes.

**Execution status:**
- Planning only; no implementation work started from this plan.

### 38. Route execution migrated to task-level route state (orc/role/task alignment)

**Goal:** Implement the planned route architecture so destination tasks own deterministic route progression (including refuel stops) under the role->task->action model, with one explicit route action per tick.

**New files:**
- `lib/automation/navigation/route-planner.ts`
  - Added pure same-system route planner with explicit leg modeling.
  - Emits persisted route state with `NAVIGATE` and `REFUEL_STOP` legs.
  - Selects reachable direct leg (including `DRIFT` fallback) or best refuel-stop route.
- `lib/automation/navigation/route-policy.ts`
  - Added pure route progression policy producing explicit route decisions:
    - `WAIT_IN_TRANSIT`
    - `PLAN_ROUTE`
    - `ENSURE_POSTURE`
    - `SET_FLIGHT_MODE`
    - `NAVIGATE`
    - `REFUEL`
    - `ARRIVED`
    - `FAIL_BLOCKED`
- `__tests__/lib/automation/route-planner.test.ts`
  - Added direct-leg, drift, refuel-stop, in-place refuel-stop, and blocked-route coverage.
- `__tests__/lib/automation/route-policy.test.ts`
  - Added ETA wait, plan-route, posture, flight-mode, navigate, refuel-stop, and arrival progression coverage.

**Modified files:**
- `lib/automation/types.ts`
  - Added shared route model types:
    - `TaskRouteLegType`
    - `TaskRouteLeg`
    - `TaskRouteState`
  - Added optional `routeState` metadata to destination tasks:
    - `AcquirePricingDataTaskMeta`
    - `SellTaskMeta`
    - `DeliverContractMeta`
    - `RepairTaskMeta`
    - `PurchaseTaskMeta`
    - `HaulTaskMeta`
    - `LegacyScanMarketTaskMeta`
- `lib/automation/ship-state-machine.ts`
  - Removed mixed-leg planning/refuel side effects from generic `advanceTravelToWaypoint(...)`; it now performs movement-only navigation.
  - Added shared route executor integration that:
    - plans and persists route state in task metadata
    - executes one explicit route action per tick
    - updates `nextTickAt` on transit waits using ETA
  - Migrated destination task handlers to route-state execution path:
    - `tickAcquirePricingData`
    - `tickSell`
    - `tickDeliverContract`
    - `tickRepair`
    - `tickPurchase`
    - `tickHaul`
  - Keeps unchanged non-destination task flow (`MINE`, `SIPHON`, `SURVEY`) on existing travel helper as incremental fallback.
- `.opencode/plans/travel-route-architecture-plan.md`
  - Updated status and progress notes to reflect migration completion for core destination tasks.

**Validation:**
- `npm test -- __tests__/lib/automation/route-policy.test.ts __tests__/lib/automation/route-planner.test.ts __tests__/lib/automation/scan-market-policy.test.ts __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/deliver-contract-policy.test.ts __tests__/lib/automation/repair-policy.test.ts __tests__/lib/automation/purchase-policy.test.ts __tests__/lib/automation/haul-policy.test.ts` ✅ (8 files, 52 tests)
- `npm run build` ✅

### 35. Automation structured logger + agent logging guidance

**Goal:** Centralize automation logging behind a reusable helper so log formatting and transport can evolve without touching every task/orchestrator call site.

**New file:**
- `lib/automation/logger.ts`
  - Added `createAutomationLogger(scope)` with `info/warn/error` methods.
  - Added stable structured context formatting (`key=value`) with priority ordering for core fields (`shipSymbol`, `taskId`, `taskType`, waypoint/contract fields).
  - Added optional error passthrough for stack/object logging.

**Modified files:**
- `lib/automation/automation-loop.ts`
  - Replaced raw `console.*` loop lifecycle/error logs with scoped structured logger usage.
- `lib/automation/fleet-orchestrator.ts`
  - Replaced all orchestrator `console.log/warn/error` calls with `orchestratorLogger`.
  - Preserved existing event coverage while standardizing context-rich payloads.
- `lib/automation/ship-state-machine.ts`
  - Replaced all task-level `console.log/warn/error` calls with scoped loggers (`tickShip`, `tickHaul`, `tickJettison`, `tickPurchase`).
  - Added structured context for ship/task/action/error details.
- `AGENTS.md`
  - Added Automation Logging Standard instructing future agents to use `lib/automation/logger.ts` for `lib/automation/**` logging.

**Validation:**
- Pending run in this pass (recommended: `npm test -- __tests__/lib/automation/*.test.ts` and `npm run build`)

## Next Steps (prioritized)

1. P4 — Fulfill contract button: show on ship detail + contracts tab when all delivery terms met
2. P5 — Agent events display in Agent tab
3. P6 — System map improvements (orbital waypoint offset rendering)

2. Fixed TTL (7d/1d) is wrong — post-reset stale rows would corrupt routing silently.

**New files:**
- `lib/db/reset.ts` — `purgeStaleCache()`: deletes all rows from `waypoints`, `systems`, `jump_gates`, `market_snapshots`, `app_meta`; called on reset detection
- `lib/api/queries/server-status.ts` — `getServerResetDate() → Promise<{ resetDate: Date, resetNext: Date }>`:
  - Fallback chain: `globalThis._serverStatus` (in-process, zero I/O) → `app_meta` keys `server_reset_date`/`server_reset_next` (SQLite) → `GET https://api.spacetraders.io/v2` (network, no auth, `cache: 'no-store'`)
  - On step 3: detects reset by comparing fetched `resetDate` vs stored `app_meta` value; if different → calls `purgeStaleCache()` then writes fresh keys
  - All code paths update `globalThis._serverStatus` before returning

**Modified files:**
- `lib/db/client.ts` — added `sqlite.pragma("busy_timeout = 5000")` so Next.js build workers (7 parallel) don't get `SQLITE_BUSY` errors
- `lib/db/waypoints.ts` — replaced TTL param with `resetDate: Date`; `getCachedSystemWaypoints` now checks `app_meta` completion marker key `waypoints_complete:{systemSymbol}` (timestamp > resetDate.getTime()) instead of row count; `setCachedSystemWaypoints` writes completion marker after upsert
- `lib/db/systems.ts` — replaced TTL param with `resetDate: Date`; fresh if `row.cachedAt > resetDate.getTime()`
- `lib/db/jump-gates.ts` — same TTL→resetDate replacement; also fixed onConflictDoUpdate to use `sql` template refs
- `lib/db/market.ts` — `getLatestMarketSnapshot(waypointSymbol, resetDate)` rejects snapshots with `snapshotAt <= resetDate.getTime()` (pre-reset market data is wrong universe)
- `lib/api/queries/systems.ts` — both `getSystemWaypoints` and `getSystem` call `getServerResetDate()` first and pass `resetDate` to DB helpers
- `lib/api/queries/jump-gate.ts` — same pattern
- `lib/routing.ts` — `findRoute` calls `getServerResetDate()` once at top; `resetDate` threaded through `dijkstraInSystem` → `isFuelSource` → `getLatestMarketSnapshot`; `computeFuelAfterLegs` also receives `resetDate`

**Build:** `✓ Compiled successfully` — zero type errors, all routes still PPR.

### Task 1 — DB Schema & CRUD (fleet orchestration)

**Goal:** Add `fleet_tasks` and `ship_roles` tables and synchronous CRUD helpers as the foundation for the fleet automation system.

**Modified files:**
- `lib/db/schema.ts` — appended `fleetTasks` and `shipRoles` Drizzle table definitions
- `lib/db/client.ts` — appended `CREATE TABLE IF NOT EXISTS fleet_tasks` + `ship_roles` to the startup SQL block; added indexes `idx_fleet_tasks_ship (ship_symbol, status)` and `idx_fleet_tasks_status (status)`

**New files:**
- `lib/db/fleet.ts` — `import "server-only"` synchronous better-sqlite3 CRUD helpers:
  - `fleet_tasks`: `createFleetTask`, `getFleetTask`, `getFleetTasksForShip`, `getPendingFleetTasks`, `assignFleetTask`, `updateFleetTaskStatus`, `completeFleetTask`, `failFleetTask`
  - `ship_roles`: `getShipRoleRow` (maps `automationEnabled` int→bool), `upsertShipRole` (partial conflict-aware upsert via `onConflictDoUpdate`), `getAutomatedShips`, `enableAutomation`, `disableAutomation`, `setShipCurrentTask`
  - All mutating functions stamp `updatedAt: Date.now()`
  - Type casts use `as unknown as FleetTask` to bridge Drizzle's `string` column inference to the narrower union types in `lib/automation/types.ts`

**Build:** `✓ tsc --noEmit` — zero type errors.

### 36. Revenue ledger expansion — purchase events + location column

**Goal:** Include purchase spend in Revenue so bottom-line reflects both inflows and outflows, and show transaction waypoint directly in Recent Events.

**Modified files:**
- `components/dashboard/RevenueData.tsx`
  - Added `Location` column to the Recent Events table.
  - Renders `waypointSymbol` (fallback `-`) per event row.
- `lib/actions/market.ts`
  - Added credit ledger recording for cargo purchases (`eventType: "PURCHASE"`).
  - Persists negative `creditDelta`, `creditsAfter`, and market `waypointSymbol` using `recordCreditEvent`.
  - Uses current reset date from `getServerResetDate()` for ledger partitioning.
- `lib/actions/shipyard.ts`
  - Added credit ledger recording for ship purchases (`eventType: "PURCHASE"`).
  - Persists negative `creditDelta`, `creditsAfter`, and shipyard `waypointSymbol` from purchase transaction.
  - Stores purchased ship type in `tradeSymbol` and `units: 1` for consistency in the Revenue table.

**Notes:**
- Existing `credit_events` schema already includes `waypoint_symbol`, so no migration was needed.
- Revenue page now reflects ship purchases and cargo purchases as expenses in net credits.

**Validation:**
- Pending run in this pass (recommended: `npm test` and `npm run build`).

### 37. MINER teams docs + initial team system implementation

**Goal:** Add first-class MINER team architecture and implement foundational
team orchestration with setup/active lifecycle, market saturation strategy, and
cargo anti-clog behavior.

**Modified docs:**
- `.opencode/TEAMS/teams-overview.md`
  - Expanded global TEAM model and lifecycle guidance.
  - Added same-system-only constraint.
  - Added initialization-vs-steady-state framing.
  - Added expansion policy: one team per market first, then profit-max extras.
- `.opencode/TEAMS/MINING/OVERVIEW.md`
  - Rewrote MINER team spec with concrete rules:
    - setup phase allows drift,
    - active phase forbids hauler drift for loop legs,
    - TEAM_BASE priority (market first, faction/contract secondary),
    - anti-clog cargo policy (`deliver local -> refine -> sell -> jettison`).

**New files:**
- `lib/db/fleet-teams.ts`
  - Added fleet-team CRUD helpers:
    - team create/read/update,
    - membership upsert/read,
    - ship->team resolution.
- `lib/automation/tasks/miner-team-policy.ts`
  - Added pure team policy helpers:
    - team base candidate ranking with profit bias,
    - hauler CRUISE loop viability check,
    - cargo classification for local delivery/refine/sell/jettison,
    - incremental team-name generator (`MINER_TEAM_n`).
- `__tests__/lib/automation/miner-team-policy.test.ts`
  - Added policy coverage for:
    - team name generation,
    - cargo anti-clog classification,
    - market ranking + local contract bonus,
    - hauler CRUISE loop viability.

**Core implementation changes:**
- `lib/automation/types.ts`
  - Added team model types (`FleetTeam`, `FleetTeamMember`, team status/type/member-role).
  - Extended task metadata (`MineTaskMeta`, `HaulTaskMeta`, `SellTaskMeta`) with team routing context.
- `lib/db/schema.ts`
  - Added `fleet_teams` table.
  - Added `fleet_team_members` table.
- `lib/db/client.ts`
  - Added `CREATE TABLE IF NOT EXISTS` DDL + indexes for both team tables.
- `lib/automation/fleet-orchestrator.ts`
  - Added `syncMinerTeams(...)` pass before phase ticking.
  - Team seeding now follows:
    1. market saturation first (one team per market),
    2. post-saturation additional teams on top profit bases.
  - Added setup/active status transitions based on member + hauler CRUISE loop viability.
  - Added team membership assignment for miners/haulers.
  - Integrated local-contract-only filtering per ship/team.
  - Updated cargo handling to avoid non-local contract cargo clogging by falling back to sell/jettison.
  - Threaded team context into mine/haul/sell task creation metadata.
- `app/api/automation/status/route.ts`
  - Added team context fields in response payload (team id/name/type/status/member-role/base waypoints).
- `app/api/fleet/live/route.ts`
  - Added team context fields in live fleet payload.
- `components/dashboard/FleetAutomationPanel.tsx`
  - Added team badges/context rendering per ship row.
- `components/dashboard/FleetLivePanel.tsx`
  - Added team badges/context rendering in live cards.
- `components/dashboard/FleetData.tsx`
  - Extended local status typings for new team fields.

**Validation:**
- `npm test -- __tests__/lib/automation/miner-team-policy.test.ts` ✅ (4/4)
- `npm run build` ✅

### 38. MINER team plan checkpoint

**Goal:** Capture a single source-of-truth plan file for current state and next
implementation steps.

**New file:**
- `.opencode/plans/miner-team-system-plan.md`
  - Documents locked business/automation rules agreed for MINER teams.
  - Captures implementation snapshot of what is already built.
  - Lists prioritized next steps for execution hardening and tests.
  - Defines V1 done criteria.

**Validation:**
- Documentation-only update.

### 39. MINER team runtime policy hardening (HAUL/SELL)

**Goal:** Start next MINER-team phase by enforcing team cargo policy during live
task ticks, not only during orchestration assignment.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - Added team-policy-aware cargo handling in `tickHaul(...)`:
    - Fetches outstanding local contract demand for `teamBaseContractWaypoint`.
    - Prioritizes local contract delivery before market selling when applicable.
    - Immediately jettisons cargo classified by team policy as non-local/non-sellable.
    - Restricts refine/sell behavior to symbols allowed by team cargo policy.
  - Added team-policy-aware cargo handling in `tickSell(...)`:
    - Re-classifies current hold via `classifyMinerTeamCargo(...)` each tick.
    - Restricts `tradeSymbols` and refining to team-approved symbols.
    - Jettisons team-policy disallowed cargo instead of attempting to sell it.
  - Added shared helpers for runtime policy application:
    - `pickRefineProduceForSymbols(...)`
    - `getOutstandingContractDemandByDestinationWaypoint(...)`
    - `pickDeliverableCargo(...)`

**Validation:**
- `npm test -- __tests__/lib/automation/mine-policy.test.ts __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/miner-team-policy.test.ts` ✅ (33/33)
- `npm run build` ✅

### 40. MINER team policy extraction + lifecycle planning tests

**Goal:** Continue next phase by centralizing team creation/status decisions in
policy helpers and adding explicit tests for saturation/transition behavior.

**Modified files:**
- `lib/automation/tasks/miner-team-policy.ts`
  - Added `planMinerTeamCreations(...)` to encode:
    - phase 1: one-team-per-market saturation,
    - phase 2: post-saturation profit-based extras.
  - Added `evaluateMinerTeamStatus(...)` to encode team status criteria:
    - SETUP unless miners are in position (or in transit) and
    - at least one HAULER has CRUISE-viable loop legs.
  - Exported supporting types for creation reasons/plans.
- `lib/automation/fleet-orchestrator.ts`
  - Replaced inline team-creation loops with `planMinerTeamCreations(...)`.
  - Replaced inline ACTIVE/SETUP status calculation with `evaluateMinerTeamStatus(...)`.
  - Kept orchestration behavior unchanged while reducing duplicated logic paths.
- `__tests__/lib/automation/miner-team-policy.test.ts`
  - Added coverage for:
    - saturation-first then post-saturation creation planning,
    - ACTIVE vs SETUP evaluation based on miner placement + hauler loop viability.
- `.opencode/plans/miner-team-system-plan.md`
  - Updated next-step status and recorded completed phase items.

**Validation:**
- `npm test -- __tests__/lib/automation/miner-team-policy.test.ts` ✅ (6/6)
- `npm run build` ✅

### 41. MINER runtime parity hardening (`tickMine`)

**Goal:** Complete runtime cargo-policy parity by applying MINER team anti-clog
rules directly inside `tickMine(...)`.

**Modified files:**
- `lib/automation/ship-state-machine.ts`
  - Added team-policy cargo classification pass in `tickMine(...)` when
    `teamBaseMarket` metadata is present.
  - Pulls local contract demand for `teamBaseContractWaypoint` (when set) and
    classifies current cargo via `classifyMinerTeamCargo(...)`.
  - If cargo is policy-classified as `UNUSABLE` (`jettisonSymbols`), miner now
    jettisons that cargo before resuming normal mining decisions.
- `.opencode/plans/miner-team-system-plan.md`
  - Marked `tickMine` hardening item complete under team-aware runtime execution.

**Validation:**
- `npm test -- __tests__/lib/automation/mine-policy.test.ts __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/sell-policy.test.ts __tests__/lib/automation/miner-team-policy.test.ts` ✅ (35/35)
- `npm run build` ✅

### 42. COMMAND bootstrap spending + MINER team fill-first planning

**Goal:** Update COMMAND role rules so BOOTSTRAP spends aggressively with a
small operating floor, and team expansion fills existing teams before starting
new ones.

**Modified files:**
- `lib/automation/fleet-config.ts`
  - Added `BOOTSTRAP_CREDIT_FLOOR = 10_000`.
  - Added `MINERS_PER_TEAM_TARGET = 2` for fill-first team expansion planning.
- `lib/automation/fleet-orchestrator.ts`
  - `tryPurchaseNextShip(...)` now takes current phase and applies phase-aware
    affordability:
    - BOOTSTRAP uses `BOOTSTRAP_CREDIT_FLOOR`.
    - GROWTH keeps `CREDIT_RESERVE` behavior.
  - `syncMinerTeams(...)` now uses fill-first creation planning inputs
    (existing teams + members + miner target).
- `lib/automation/tasks/miner-team-policy.ts`
  - Added `evaluateTeamFillStatuses(...)` for team composition completeness.
  - Updated `planMinerTeamCreations(...)` to avoid creating new teams while
    existing teams are not full.
- `.opencode/TEAMS/COMMAND/OVERVIEW.md`
  - Expanded COMMAND role, phase credit policy, priority stack, and team-full
    definitions.
- `.opencode/TEAMS/teams-overview.md`
  - Added fill-first expansion guidance and BOOTSTRAP credit-floor rule.
- `.opencode/plans/fleet-orchestration.md`
  - Documented phase-aware purchase floor and fill-first team expansion model.

**Validation:**
- `npm test -- __tests__/lib/automation/miner-team-policy.test.ts` ✅ (8/8)
- `npm run build` ✅

### 43. Team fill visibility in automation status + dashboard

**Goal:** Expose team fullness diagnostics so COMMAND/fleet decisions are visible
in UI and status payloads.

**Modified files:**
- `app/api/automation/status/route.ts`
  - Added `teamSummaries` payload with per-team fill diagnostics:
    - miner/hauler counts,
    - missing miners/hauler,
    - `isFull`.
  - Added aggregate `teamCapacity` payload:
    - total/full/filling team counts.
  - Added per-ship `teamIsFull` flag for row-level badge rendering.
- `components/dashboard/FleetAutomationPanel.tsx`
  - Added team capacity summary badges (total/full/filling).
  - Added per-team detail rows showing composition and missing role counts.
  - Added per-ship team fullness badge (`TEAM FULL` / `TEAM FILLING`).
- `components/dashboard/FleetData.tsx`
  - Extended local status typings for new team summary/capacity/fullness fields.

**Validation:**
- `npm run build` ✅

### 44. Team composition update: 5 producers + BOOTSTRAP producer parity

**Goal:** Set initial team composition target to 5 producers (MINER or
SIPHONER) and make BOOTSTRAP phase transition use combined producer count.

**Modified files:**
- `lib/automation/fleet-config.ts`
  - Updated `HAULER_TRANSITION_AT` from `2` to `5`.
  - Updated `PRODUCERS_PER_TEAM_TARGET` from `2` to `5`.
  - Clarified phase-transition comment to use producer terminology
    (`MINER` + `SIPHONER`, excluding `COMMAND`).
- `lib/automation/fleet-orchestrator/phase.ts`
  - Updated phase detection to count both `MINER` and `SIPHONER` roles toward
    BOOTSTRAP exit threshold.
- `__tests__/lib/automation/phase.test.ts`
  - Added coverage for BOOTSTRAP detection with:
    - no automated ships,
    - combined producer count meeting threshold,
    - combined producer count below threshold.
- `.opencode/TEAMS/COMMAND/OVERVIEW.md`
  - Updated team-full definition to require at least 5 producer members
    (`MINER` or `SIPHONER` by team type).
- `.opencode/TEAMS/teams-overview.md`
  - Documented 5-producer team target and BOOTSTRAP producer threshold rule.

**Validation:**
- `npm test -- __tests__/lib/automation/phase.test.ts __tests__/lib/automation/miner-team-policy.test.ts __tests__/lib/automation/purchase-orchestrator.test.ts` ✅ (24/24)

### 45. Manual DB reset for fresh-agent start

**Goal:** Wipe local SQLite state so a newly registered agent starts with no
carried-over automation/cache data.

**Actions taken:**
- Deleted local SQLite files:
  - `data/cache.db`
  - `data/cache.db-shm`
  - `data/cache.db-wal`
- Verified `data/` is now empty.

**Validation:**
- Directory check: `data/` contains `0` entries.
