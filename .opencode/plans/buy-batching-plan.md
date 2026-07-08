# Buy Batching Plan

## Problem

Two separate paths fail when a market's `tradeVolume` limit is smaller than the
desired purchase quantity:

1. **CONSTRUCT_JUMP_GATE** — tries to buy all planned units in a single
   `POST /purchase` call. When FAB_MATS (or any construction material) has
   `tradeVolume = 20` and the plan calls for 40+ units, the API returns error
   4604 and the whole task calls `failedTick`.

2. **TRADE execution** — `executeBuyOrder` sends all planned units in one call.
   Planning caps primary units to `tradeVolume` at route-creation time, so this
   rarely fires in practice, but if `tradeVolume` drops since planning the same
   4604 error would fail the task.

Additionally, TRADE planning currently caps the primary good to one batch
(`min(tradeVolume, capacity)`) and excludes the primary good from supplemental
candidate consideration. This leaves cargo unfilled when no supplemental is
available, and prevents a high-margin primary from filling remaining space that
a weaker supplemental would otherwise take.

## Price Impact Model

Empirically derived from SQLite `credit_events` + `market_snapshots` (295+
data points, full-tradeVolume purchases within a 2-minute snapshot window):

| Supply Level | Avg % price increase per full tradeVolume purchase |
|---|---|
| ABUNDANT | ~3% |
| HIGH     | ~5% |
| MODERATE | ~8% |
| LIMITED  | ~11% |
| SCARCE   | ~13% |

Impact also scales roughly linearly with fraction of tradeVolume purchased.

Formula for Nth additional batch (0-indexed):
```
estimatedPrice = basePrice * (1 + supplyFactor) ^ batchesCompleted
```

Where `batchesCompleted = 0` returns the original price.

## Changes

### 1. New utility: `estimatePostBatchPurchasePrice`
**File:** `lib/automation/tasks/trade-route-policy.ts`

```ts
const SUPPLY_PRICE_IMPACT: Record<SupplyLevel, number> = {
  ABUNDANT: 0.03,
  HIGH:     0.05,
  MODERATE: 0.08,
  LIMITED:  0.11,
  SCARCE:   0.13,
};

function estimatePostBatchPurchasePrice(
  basePrice: number,
  supply: SupplyLevel,
  batchesCompleted: number   // 0 = original, 1 = after one full batch, etc.
): number {
  const factor = SUPPLY_PRICE_IMPACT[supply] ?? SUPPLY_PRICE_IMPACT.MODERATE;
  return Math.round(basePrice * (1 + factor) ** batchesCompleted);
}
```

### 2. JUMP GATE batch buying
**File:** `lib/automation/ship-state-machine/tasks/construct-jump-gate.ts`
**Case:** `BUY_MATERIALS`

Replace single `POST /purchase` with inner while-loop:
- Cap each batch to `min(remaining, tradeVolume, maxByBudget, cargoFree)`
- Estimate price with `estimatePostBatchPurchasePrice(livePrice, supply, batchIndex)`
  for budget pre-checks
- Track `remainingBudget` using actual `transaction.totalPrice` from each response
- If `batchSize == 0`: log and break (credit floor) — graceful stop, no failure
- If API error: `failedTick` as before

### 3. TRADE execution multi-batch
**File:** `lib/automation/ship-state-machine/tasks/trade.ts`
**Function:** `executeBuyOrder`

1. Look up `tradeVolume` from `liveMarketGoods`
2. Cap: `unitsToBuy = Math.min(action.units, availableCargo, tradeVolume ?? action.units)`
3. After success: if `unitsBought < action.units` → update `action.units -= unitsBought`
   in the leg (mutate + persist meta), do NOT remove the action. If fully bought →
   remove as before.
4. `nextPendingBuyAction` (line 54) already returns the action on next tick when
   `inCargo.units < action.units` — no other tick-loop changes needed.

### 4. TRADE planning: multi-batch primary
**File:** `lib/automation/tasks/trade-route-policy.ts`
**Function:** `enrichRouteWithSupplementals`

- Add `isAdditionalPrimary?: boolean` to `SupplementalCandidate` type.
- After phase-3 (detour selection) and before phase-4 sort, inject additional
  primary batch candidates into `eligible`:
  - Look up primary good's `supply` from `sourceSnap.tradeGoods`
  - For each potential additional batch (1..floor(remainingCargo/tradeVolume)):
    - `adjustedPrice = estimatePostBatchPurchasePrice(primaryRoute.purchasePrice, supply, i)`
    - If `primaryRoute.sellPrice - adjustedPrice <= 0`: break
    - Push candidate with `isAdditionalPrimary: true`
- These candidates compete in the greedy fill alongside supplementals.
- In `buildEnrichedLegs`: sum all `isAdditionalPrimary` allocations into
  `primaryUnits`; filter them out of `supplementals` so they don't generate
  duplicate SELL actions.

## Status

- [ ] estimatePostBatchPurchasePrice utility added
- [ ] SupplementalCandidate type updated
- [ ] enrichRouteWithSupplementals: additional primary batches
- [ ] buildEnrichedLegs: merge isAdditionalPrimary into primaryUnits
- [ ] executeBuyOrder: tradeVolume cap + partial-completion path
- [ ] BUY_MATERIALS: batch loop
- [ ] TypeScript build clean
