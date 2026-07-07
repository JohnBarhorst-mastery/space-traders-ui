# Credit Crunch Prevention Plan

**Status:** Planning  
**Created:** 2026-07-07  
**Problem:** Hauler ships on TRADE duty enter DRIFT mode during credit crunches caused by
synchronized BUY operations across the fleet, leaving ships stuck for ~1 hour.

---

## Root Cause Analysis

The credit reads at BUY time are **not stale** — each ship calls `GET /my/agent` live
immediately before each buy (`trade.ts:503`). The real issue is sequential execution:

1. All ships that sold goods in the same tick get re-assigned new TRADE routes in the same
   `assignTradeRoutes` call
2. All those ships arrive at their buy destinations around the same time
3. They execute BUYs sequentially within a tick — the first ship depletes credits, each
   successive ship sees a lower balance
4. When a ship sees low enough credits that `partialProfit ≤ fuelCostCredits`, it activates
   **DRIFT bootstrap mode** (`trade.ts:550-582`)
5. DRIFT mode persists for the whole route → ship stuck for ~1 hour

The `purchaseCompletedThisTick` guard in `fleet-orchestrator/index.ts:234` already implements
this pattern for ship purchases — the same concept needs to apply to trading.

---

## Two-Fix Solution

### Fix 1: Credit-Budgeted Route Assignment (Prevention)

`assignTradeRoutes` currently has zero credit awareness. Add a `GET /my/agent` call once per
tick (same pattern as `tryPurchaseNextShip`) and track a running `budgetRemaining` variable.
Before assigning each ship a route, estimate its purchase cost from the planned route's BUY
actions and skip assignment if budget is exhausted.

**Effect:** Prevents over-scheduling simultaneous BUYs beyond available capital.

#### Files to change

**`lib/automation/fleet-orchestrator/index.ts:382`**  
- Make `assignTradeRoutes` method `async`
- Call `client.GET("/my/agent")` once before the per-system loop
- Compute `budgetRemaining = credits - settings.credits.tradeCreditFloor`
- Thread `budgetRemaining` through as a mutable reference passed to the helper

**`lib/automation/fleet-orchestrator/trader-assignment.ts:93`**  
- Accept `budgetRemaining` (passed by reference via an object wrapper, e.g. `{ value: number }`)
  and `creditFloor` parameters
- After computing `enriched` (the planned route), calculate:
  ```
  estimatedCost = sum of (action.units × action.expectedPrice)
                 for all BUY actions in enriched.legs
  ```
- Skip assignment if `estimatedCost > budgetRemaining.value`
- After assigning: `budgetRemaining.value -= estimatedCost`

**Note on the budget ref pattern:** The per-system loop in `index.ts` calls
`assignTradeRoutes` for each system. The same `budgetRemaining` object must be shared across
all system calls so home system and secondary system assignments don't double-spend.

---

### Fix 2: Yield-Retry Instead of DRIFT (Recovery)

Replace the DRIFT bootstrap mechanism at `trade.ts:550-582` with a configurable yield-retry.
When a ship can't afford a primary BUY at CRUISE profitability:

1. Increment `meta.lowCreditRetries` (new field in `TradeTaskMeta`)
2. Persist meta (BUY action is NOT removed from the leg — it stays for retry)
3. Call `updateNextTickAt(shipSymbol, Date.now() + retryTicks × 5000)` to pause the ship
4. Return `"continue"` (task stays IN_PROGRESS; ship is skipped until `nextTickAt` passes)
5. On the next eligible tick, the same BUY action is retried with a fresh `/my/agent` call
6. After `maxRetries` consecutive low-credit retries: return `"complete"` (graceful abort)

**Effect:** Converts a ~1-hour DRIFT stuck state into a 15-60 second pause.

The `maxAffordableUnits <= 0` case (currently returns `"complete"` at `trade.ts:520`) should
also use yield-retry for primary actions, giving a chance for credits to recover.

#### State machine compatibility

`updateNextTickAt` exists at `lib/db/fleet.ts:319`.  
The `nextTickAt > Date.now()` guard in `tick-ships.ts:40` means the ship is simply skipped
by the orchestrator until the wait expires — no other state changes needed.

Returning `"continue"` without removing the action leaves it at the head of
`currentLeg.actions` for the next execution. The state machine naturally retries it.

#### Files to change

**`lib/settings/sections/credits.ts`**  
Add to `CreditSettings` interface and `CREDIT_DEFAULTS`:
```ts
/** Ticks to wait before retrying a BUY that failed due to low credits. Default: 3 (~15s). */
lowCreditRetryTicks: number;   // default: 3

/** Max consecutive low-credit retries before completing the task gracefully. Default: 5. */
lowCreditMaxRetries: number;   // default: 5
```

**`lib/automation/types.ts`**  
Add to `TradeTaskMeta`:
```ts
/**
 * Number of consecutive ticks this task has been paused due to insufficient credits.
 * Resets to 0 on a successful BUY. If it exceeds settings.credits.lowCreditMaxRetries,
 * the task completes gracefully.
 */
lowCreditRetries?: number;
```

**`lib/automation/ship-state-machine/tasks/trade.ts`**  
Replace the DRIFT bootstrap block (`trade.ts:544-605`) with yield-retry logic:

```
if (partialProfit <= fuelCostCredits) {
  const retries = (meta.lowCreditRetries ?? 0) + 1;
  if (retries <= ctx.settings.credits.lowCreditMaxRetries) {
    meta.lowCreditRetries = retries;
    persistTradeTaskMeta(task.id, meta);
    updateNextTickAt(shipSymbol, Date.now() + ctx.settings.credits.lowCreditRetryTicks * TICK_INTERVAL_MS);
    logger.info("Insufficient credits for primary BUY — yielding for retry", { shipSymbol, taskId, retries, ... });
    return "continue";
  } else {
    meta.lowCreditRetries = 0;
    persistTradeTaskMeta(task.id, meta);
    logger.info("Max low-credit retries reached — completing task gracefully", { ... });
    return "complete";
  }
}
```

Also apply yield-retry to the `maxAffordableUnits <= 0` primary case (line 520) with the
same retry/complete logic.

Add import of `updateNextTickAt` from `lib/db/fleet.ts`.  
Add import/reference to `TICK_INTERVAL_MS` from `lib/automation/automation-loop.ts` (or
re-export it to a shared `fleet-config.ts` constant to avoid circular deps).

---

## Settings Summary

| Setting | Location | Default | Purpose |
|---|---|---|---|
| `credits.lowCreditRetryTicks` | `credits.ts` | `3` | Ticks to wait between low-credit BUY retries |
| `credits.lowCreditMaxRetries` | `credits.ts` | `5` | Max retries before graceful task complete |

---

## What We're Removing

The DRIFT bootstrap mechanism at `trade.ts:550-582` (`driftFuelCostCredits` check, setting
`meta.flightMode = "DRIFT"`, calling `enrichBuyLegForDriftMode`) is **removed** for the
capital-constrained primary BUY case. Navigation-level DRIFT (in the route planner for
reachability) is unaffected.

The `driftFuelCostCredits` field in `TradeTaskMeta` and the `fuelCostCredits` in route
ranking output can be preserved (they're still used by the navigation DRIFT path and for
telemetry) but `meta.flightMode = "DRIFT"` will no longer be set from `executeBuyOrder`.

---

## Implementation Order

1. Fix 2 (yield-retry) — highest impact, breaks the stuck-ship pattern
   - Settings fields
   - `TradeTaskMeta` field
   - `executeBuyOrder` logic change
2. Fix 1 (credit budgeting) — prevents future crunch events
   - `trader-assignment.ts` budget parameter
   - `index.ts` async + agent fetch + budget threading

---

## Open Questions

- Should `lowCreditRetryTicks` be in `credits` settings or `trading` settings? Currently
  planned for `credits` since it's about the credit floor behaviour.
- Should we reset `meta.lowCreditRetries` to 0 after a successful BUY? Yes — the counter
  represents *consecutive* low-credit failures, not lifetime.
