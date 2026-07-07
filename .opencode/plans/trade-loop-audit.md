# Trade Loop Audit — Session Notes
_Last updated: 2026-07-05_

## Goal
Understand the end-to-end automation trade loop, specifically:
- How tasks are assigned / executed / failed
- What happens when a ship can't afford a trade (credit floor / partial buy)
- The "partial buy not profitable after fuel" scenario
- What happens after a task completes with no actual trade done
- Existing escape hatches and fallback behaviors

## Key files

| File | Role |
|------|------|
| `lib/automation/automation-loop.ts` | Main loop: 5s tick, calls FleetOrchestrator.tick() |
| `lib/automation/fleet-orchestrator/index.ts` | Top-level orchestration: maintenance → tickShips → assignIdle → assignTradeRoutes |
| `lib/automation/fleet-orchestrator/tick-ships.ts` | Iterates ships, calls tickShip(), handles complete/failed |
| `lib/automation/fleet-orchestrator/trader-assignment.ts` | Assigns TRADE tasks to idle TRADER-eligible ships |
| `lib/automation/fleet-orchestrator/task-assigners.ts` | Creates MINE/SELL/HAUL/JETTISON etc. tasks |
| `lib/automation/fleet-orchestrator/maintenance.ts` | Preempts tasks for REFUEL/REPAIR |
| `lib/automation/ship-state-machine/index.ts` | Routes task type → tickX function |
| `lib/automation/ship-state-machine/tasks/trade.ts` | Core TRADE state machine (buy/sell per leg) |
| `lib/automation/tasks/trade-route-policy.ts` | Route ranking + supplemental enrichment |
| `lib/automation/market-intelligence.ts` | Sell market lookup helpers (snapshot-backed) |
| `lib/settings/sections/credits.ts` | Credit floor defaults (tradeCreditFloor=10_000) |
| `lib/settings/sections/trading.ts` | Trading settings (minProfitMarginPercent=20) |
| `lib/automation/types.ts` | All type defs: TradeTaskMeta, TradeLeg, TradeGoodAction, TickResult |

## Trade loop end-to-end

1. `automation-loop.ts`: Every 5s, fetches all ships, calls `FleetOrchestrator.tick(ships)`
2. Orchestrator calls `assignTradeRoutes(ships, automatedSymbols)` for idle TRADER-eligible ships
3. `trader-assignment.ts:assignTradeRoutes()` → `rankTradeRoutes()` → picks top route → `enrichRouteWithSupplementals()` → creates TRADE task with legs[]
4. On next tick, `tick-ships.ts:tickShips()` sees ship has task → calls `tickShip(ship, task, ctx)`
5. `ship-state-machine/index.ts` routes to `tickTrade()`
6. `tickTrade()` per tick:
   - If ship not at current leg's waypoint → travel (executeTaskRouteStep)
   - If arrived + not docked → dock
   - If BUY actions pending → executeBuyAction()
   - If SELL actions pending → executeSellAction()
   - If all actions done → advance leg (meta.currentLegIndex++)
   - If all legs done → return "complete"

## Credit floor logic (trade.ts lines 371-446)

On every BUY attempt:
1. Fetches `/my/agent` for live credit balance
2. `creditFloor = ctx.settings.credits.tradeCreditFloor` (default 10,000)
3. `maxAffordableUnits = floor((credits - creditFloor) / unitPrice)`
4. If maxAffordableUnits <= 0:
   - Primary good → return "complete" (graceful, no failure streak)
   - Supplemental → skip good, remove its sell legs, continue
5. If maxAffordableUnits < unitsToBuy (partial buy):
   - Primary good only: check `partialProfit = (expectedSellPrice - unitPrice) × maxAffordableUnits`
   - If `partialProfit <= fuelCostCredits` → **return "complete"** (the "partial buy not profitable after fuel" scenario)
   - Otherwise: cap unitsToBuy = maxAffordableUnits and proceed

## "Partial buy not profitable after fuel" scenario

File: `lib/automation/ship-state-machine/tasks/trade.ts`, lines 406-431

Conditions that trigger it:
- `maxAffordableUnits < unitsToBuy` (credits constrained, can't buy full tradeVolume)
- `action.isPrimary === true` (only checked for primary good)
- `meta.fuelCostCredits > 0` (route has a non-zero fuel cost estimate)
- `expectedSellPrice` found in future legs for this symbol
- `(expectedSellPrice - unitPrice) × maxAffordableUnits <= fuelCostCredits`

Result: returns `"complete"` immediately from `executeBuyOrder()`.

## What happens after "complete" with no trade done

In `tick-ships.ts` (lines 54-68):
```
if (result === "complete") {
  completeFleetTask(task.id);
  clearShipFailureTracking(ship.symbol);
  upsertShipRole(ship.symbol, { currentTaskId: null });
  orchestratorLogger.info("Completed task", ...);
}
```

- Task is marked COMPLETE (not FAILED)
- Failure streak is CLEARED (`clearShipFailureTracking`)
- Ship's `currentTaskId` set to null (idle)
- No cargo was bought, ship is still at the buy market waypoint

On the very next tick (`assignTradeRoutes` runs again):
- Ship is idle + TRADER-eligible → gets a new TRADE task
- If credits are still below floor, the same scenario repeats
- No backoff is applied (failure tracking was cleared, not incremented)

## Existing escape hatches / fallbacks

1. **Price gate (BUY)**: If live price > expected × 1.1 (BUY_PRICE_TOLERANCE), skip good or abort task (primary = complete, supplemental = skip)
2. **Good no longer traded**: Removes BUY action + corresponding SELL legs, continues to next action
3. **No cargo space**: Skips BUY action for that good
4. **Credit floor** (lines 371-446): Caps or aborts buy based on credits vs floor
5. **Partial-buy profitability guard** (lines 406-431): Aborts if reduced quantity can't cover fuel
6. **Sell reroute (mid-transit)**: Before traveling to sell leg, checks `getBestNetSellMarketForCargo` for better market (lines 132-167)
7. **Sell error handling**:
    - Rate limit → retry next tick
    - Market won't buy → `handleUnsellableGood()`:
      - Finds alt market with positive net revenue → adds new sell leg
      - No alt market → jettison
    - ⚠️ **Trade volume exceeded** → was incorrectly handled as "market won't buy" (see bug below)
8. **Maintenance preemption** (maintenance.ts): If fuel < threshold or condition < threshold, TRADE task is `failFleetTask()`-ed and REFUEL/REPAIR assigned
9. **Backoff system**: For FAILED tasks (not complete), `recordShipTaskFailure()` tracks streak + backoff window; `isShipTaskInBackoff()` checked before re-assigning

## Gap identified

When `"complete"` is returned with no trade done (credits too low or partial buy unprofitable):
- `clearShipFailureTracking` wipes any prior streak, so no backoff pressure builds
- Ship immediately qualifies for another TRADE task assignment
- If there are NO viable routes (because credits are too low for all routes), `rankTradeRoutes()` may return empty → ship enters "WAITING_FOR_TRADE_ROUTES" idle reason
- If there ARE technically affordable routes (at maxAffordableUnits), the cycle can tight-loop

## Status: audit complete

---

# Trade Volume Overflow Loop — Bug & Fix
_Last updated: 2026-07-07_

## Observed symptom

Ships stuck in a sell loop at X1-G62-H57 for 1+ hour. Logs showed:
```
[tickTrade] Rerouted unsellable good to alternative market | newWaypoint=X1-G62-H57 ...
[tickTrade] Advancing to next trade leg | waypointSymbol=X1-G62-H57 ...
(repeat every tick, forever)
```
Task metadata had hundreds of consecutive `{"waypointSymbol":"X1-G62-H57","actions":[]}` legs — proof the loop had been appending empty legs since the first failure.

## Root cause chain

1. **Trade volume is a per-transaction cap.** X1-G62-H57 has `tradeVolume=6` for SHIP_PARTS and
   SHIP_PLATING. The SpaceTraders API rejects (does not partially fill) any transaction exceeding
   this limit with an error containing `"trade volume"`.

2. **`executeSellAction` sold all cargo at once.** Line 706 was `const unitsToSell = cargoItem.units`
   — ships carrying 7, 8, or 15 units hit the limit every time.

3. **`shouldJettisonAfterSellError` matched "trade volume"**, routing to `handleUnsellableGood`.
   Rerouting is wrong here — the market does accept the good, just not all units in one call.

4. **`getBestNetSellMarketForCargo` always picked the current waypoint.** When the ship is
   already docked, `estimateFuelRequired` returns 0, making `netRevenue = grossRevenue` —
   the maximum possible score. So the reroute always pointed back to H57.

5. **The loop:** each iteration removed the SELL action from the current leg (leaving it empty)
   and spliced a new H57 leg. The ship advanced through the empty leg in one tick, arrived at
   H57 (already there), tried again, and repeated.

## Fix (2026-07-07)

### Primary fix — `executeSellAction` now mirrors `executeBuyAction`

Before attempting any sell, `executeSellAction` now:
1. Fetches live market data (`GET /market`) and saves the snapshot
2. If the good is not listed as IMPORT/EXCHANGE in live data → calls `handleUnsellableGood`
   (the legitimate reroute trigger)
3. Caps `unitsToSell = min(cargoItem.units, liveGood.tradeVolume)`, falling back to snapshot
   tradeVolume if the live fetch fails, then to uncapped if no data is available at all
4. After a successful sell, only removes the SELL action from the leg once
   `cargoItem.units - unitsToSell <= 0` — leaving it in place so subsequent ticks sell the
   remaining units in batches

### Safety nets — `handleUnsellableGood` hardened

- Passes `excludeWaypointSymbols: [ship.nav.waypointSymbol]` to `getBestNetSellMarketForCargo`
  so the current (failed) market can never be the reroute target
- Caps the new sell leg's units to the target market's snapshot tradeVolume

### `getBestNetSellMarketForCargo` (market-intelligence.ts)

- Added optional `excludeWaypointSymbols?: string[]` parameter; those waypoints are skipped
  before ranking

## Key insight

`tradeVolume` is not a daily cap or shared pool — it is the maximum units per API call.
Multiple ships can all transact at the same market independently. A single ship with 15 units
and `tradeVolume=6` simply needs three transactions (6 + 6 + 3) across three ticks.
This is confirmed by historical credit_events showing JBARHORST-1 selling 5 × 6 units of
SHIP_PARTS at H57 in a single visit.

## Files changed

| File | Change |
|---|---|
| `lib/automation/market-intelligence.ts` | Added `excludeWaypointSymbols` param to `getBestNetSellMarketForCargo` |
| `lib/automation/ship-state-machine/tasks/trade.ts` | `executeSellAction`: live market fetch, tradeVolume cap, conditional action removal; `handleUnsellableGood`: exclude current waypoint, cap rerouted leg units |

## Status: fixed ✓

---

# Bootstrap / Anti-Stuck Plan — Session Notes
_Last updated: 2026-07-05_

## Problem
When credits are low (e.g. 18,972 with 10,000 floor → only 8,972 spendable):
- Route assignment picks highest net-profit route regardless of current capital
- At buy time: can afford 5 units, profit = 4,185, CRUISE fuel = 5,400 → net loss
- Task "completes" with zero trade done, no backoff
- Same route re-assigned on next tick → tight infinite loop

## Solution: DRIFT-mode bootstrap + capital-aware assignment

### Settings
- `tradeCreditFloor`: keep at 10,000 (not changing)
- DRIFT profit threshold: any positive profit after DRIFT fuel cost
- Snapshot age: same 2-hour limit for DRIFT routes

### Piece 1: Store DRIFT fuel cost at planning time
**File:** `lib/automation/tasks/trade-route-policy.ts`
- In `rankTradeRoutes`, compute `driftFuelCostCredits` alongside existing `cruiseFuelCostCredits`
  - Uses `calcFuelCost(dist, "DRIFT")` = 1 unit/leg × fuelUnitPrice ≈ negligible
- Add `driftFuelCostCredits?: number` to `TradeRoute` return type (or inline on the ranked route object)

### Piece 2: Capital-aware assignment with DRIFT fallback
**File:** `lib/automation/fleet-orchestrator/trader-assignment.ts`
- After selecting top route, check affordability before creating the task:
  1. `partialProfit > cruiseFuelCost` at current capital → assign normally (CRUISE)
  2. No, but `partialProfit > driftFuelCost` → assign with `meta.flightMode = "DRIFT"` and `fuelCostCredits = driftFuelCostCredits`
  3. Neither → skip this route, try next-ranked
  4. No route viable → ship stays idle (no tight loop, no task assigned)
- Requires current agent credits at assignment time (available from `ctx` or a quick agent fetch)

### Piece 3: DRIFT recovery at buy time (safety net)
**File:** `lib/automation/ship-state-machine/tasks/trade.ts`, in `executeBuyOrder` (lines 406–431)
- After the existing CRUISE partial-buy check fails:
  - Re-check: `partialProfit > meta.driftFuelCostCredits?`
  - If yes: set `meta.flightMode = "DRIFT"`, update `meta.fuelCostCredits = driftFuelCostCredits`, persist meta, proceed with buy
  - Note: at buy-market, sunk cost is already paid; we only care about profit > remaining-legs DRIFT cost
  - Use `meta.driftFuelCostCredits` for this check (pre-computed at planning time)

### Piece 4: Respect flight mode during navigation
**File:** `lib/automation/ship-state-machine/tasks/trade.ts`, in `tickTrade` travel section (lines 169–178)
- Pass `meta.flightMode` (task-level override) to `executeTaskRouteStep` as `preferredFlightMode`

**File:** `lib/automation/ship-state-machine/shared/navigation.ts`, in `executeTaskRouteStep`
- Accept optional `preferredFlightMode?: ShipNavFlightMode`
- Pass to `planSameSystemRoute` instead of `ship.nav.flightMode`

### Type changes
**File:** `lib/automation/types.ts`, `TradeTaskMeta`:
```typescript
export interface TradeTaskMeta {
  legs: TradeLeg[];
  currentLegIndex: number;
  snapshotAgeMs: number;
  routeState?: TaskRouteState;
  fuelCostCredits?: number;
  driftFuelCostCredits?: number;  // ← NEW: for DRIFT-mode bootstrap check
  flightMode?: ShipNavFlightMode; // ← NEW: task-level flight mode override (DRIFT for bootstrap trades)
}
```

### Files touched summary
| File | Change |
|---|---|
| `lib/automation/types.ts` | Add `flightMode?`, `driftFuelCostCredits?` to `TradeTaskMeta` |
| `lib/automation/tasks/trade-route-policy.ts` | Compute DRIFT fuel cost; include in route ranking result |
| `lib/automation/fleet-orchestrator/trader-assignment.ts` | Capital check at assignment; DRIFT fallback mode |
| `lib/automation/ship-state-machine/tasks/trade.ts` | DRIFT recovery in `executeBuyOrder`; pass `flightMode` to nav |
| `lib/automation/ship-state-machine/shared/navigation.ts` | Accept `preferredFlightMode` param |

### Test coverage needed
- `trader-assignment`: ship with low credits gets DRIFT task assigned (not CRUISE)
- `trader-assignment`: ship with insufficient credits for even DRIFT stays idle (no task assigned)
- `executeBuyOrder`: partial buy that fails CRUISE check but passes DRIFT check → proceeds, task switches to DRIFT
- `tickTrade` navigation: `meta.flightMode = "DRIFT"` is passed through to `executeTaskRouteStep`

## Status: plan complete — implemented ✓

### Implementation summary
- `lib/automation/types.ts`: Added `driftFuelCostCredits?` and `flightMode?` to `TradeTaskMeta`
- `lib/automation/tasks/trade-route-policy.ts`: Added `roundTripDriftFuelCostCredits` to `TradeRoute` and computed it in `rankTradeRoutes`; extended `estimateFuelFromShip` with optional mode param
- `lib/automation/fleet-orchestrator/trader-assignment.ts`: Passes `driftFuelCostCredits` and logs both fuel estimates
- `lib/automation/ship-state-machine/tasks/trade.ts`: DRIFT recovery in `executeBuyOrder`; `enrichBuyLegForDriftMode` helper; passes `meta.flightMode` to navigation; imports `getLatestMarketSnapshot`
- `lib/automation/ship-state-machine/shared/navigation.ts`: `executeTaskRouteStep` accepts optional `preferredFlightMode`; passes it to `planSameSystemRoute`

### Validation
- `npx tsc --noEmit` ✅
- `npx vitest run` ✅ (198 tests pass)
