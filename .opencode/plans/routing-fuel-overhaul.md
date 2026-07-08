# Routing & Fuel Overhaul Plan
_Last updated: 2026-07-08_

## Goal

Eliminate unnecessary DRIFT travel, maximize credits-per-hour, improve route selection quality,
clean up accumulated dead code and duplicate helpers, and update documentation to reflect the
current architecture.

## Root Causes of Drift (Investigation Summary)

### 1. Proactive refuel threshold is absolute, not relative (main culprit)
`proactiveRefuelMinDeficit = 100` fuel units. For small-capacity ships (100–200 capacity):
- Ship with capacity 100, arrives at sell market with 20 fuel. Deficit = 80 < 100 → no proactive refuel.
- Task completes. Ship is idle at a non-fuel waypoint with 20 fuel = 20% capacity.
- Maintenance fires (20% threshold) → creates REFUEL task → ship DRIFTs to the nearest fuel source.
Fix: make threshold percentage-based (e.g. 25% of capacity).

### 2. Route scoring ignores travel time
`score = netProfit × confidence` — no time component.
A route earning 1,000 credits in 5 minutes scores identically to one earning 1,000 credits in
30 minutes. Ships take long routes as often as short ones, staying in transit longer, burning
more fuel, and drifting more when they run low far from home.
Fix: `score = (netProfit / estimatedRoundTripSeconds) × confidence`.

### 3. Snapshot confidence zeroes out at 30 minutes, max age is 2 hours
`CONFIDENCE_FADE_MS = 30 min` reaches 0 at 30 minutes.
`MAX_SNAPSHOT_AGE_MS = 2 hours` is the hard exclusion gate.
The `zeroConfidence` filter catches all data older than 30 minutes BEFORE the 2-hour gate,
making the 2-hour constant effectively dead code. Data aged 31–120 minutes is silently excluded.
Ships with no routes from fresh data go idle when usable older data was available.
Fix: extend CONFIDENCE_FADE_MS to 2 hours.

### 4. `canShipCompleteRoundTrip` misses sell-market refuel scenario
The fuel gate for route assignment only considers refueling at the buy market. Routes where
the sell market also sells fuel are unnecessarily filtered out, shrinking the viable route pool.
Fix: add scenario 3 (sell market sells fuel).

### 5. Single-hop refuel limitation
`planSameSystemRoute` tries at most ONE intermediate fuel stop. If no single stop bridges
`ship → fuelStop → destination`, the planner falls directly to DRIFT. Two sequential stops
would allow CRUISE on these long legs.
Fix: add tier 3b — try pairs of fuel stops.

## Other Issues (Code Quality)

### Dead code: `enrichBuyLegForDriftMode`
Lines 1000–1100 in `lib/automation/ship-state-machine/tasks/trade.ts`. Defined, never called.
Part of the DRIFT bootstrap plan that was noted as "implemented" but the call site was never
wired up. 100 lines of misleading dead code.

### Duplicate helpers (3 copies each)
- `getBestFuelPrice` in: `trade-route-policy.ts`, `circuit-planner.ts`, `market-intelligence.ts`
- `estimateFuelBetween` / `calcFuelBetween` / `estimateFuelBetweenWaypoints` in same three files

### BURN mode never used
`calcFuelCost("BURN")` and `calcTravelTime("BURN")` are correctly implemented. No automation
code ever selects BURN. For routes where fuel cost is small relative to profit margin, BURN
doubles trips-per-hour at 2× fuel cost.

---

## Implementation Plan

### Fix 1 — Score routes by credits/hour (travel time normalization)

**File:** `lib/automation/tasks/trade-route-policy.ts`

Add `estimatedRoundTripSeconds` to `TradeRoute`:
- Outbound: `calcTravelTime(dist(ship → buy), CRUISE, ship.engine.speed)` +
            `calcTravelTime(dist(buy → sell), CRUISE, ship.engine.speed)`
- Return: `calcTravelTime(dist(sell → buy), CRUISE, ship.engine.speed)`
- Store `estimatedRoundTripSeconds` on the route object

Change scoring:
```ts
// Before:
score: netProfit * confidence

// After:
score: (netProfit / estimatedRoundTripSeconds) * confidence
```

The `TradeRoute` type gains:
```ts
estimatedRoundTripSeconds: number;
/** Credits per second (used for scoring). */
creditsPerSecond: number;
```

**Note:** The ship's current position is used for the outbound leg (same approach as
`fuelToReachBuy`). `ship.engine.speed` is already available in `rankTradeRoutes` params.

---

### Fix 2 — Percentage-based proactive refuel threshold

**File:** `lib/settings/sections/maintenance.ts`

Change setting from absolute units to percentage:
```ts
// Before:
proactiveRefuelMinDeficit: 100,  // ship fuel units

// After:
proactiveRefuelMinFuelPercent: 0.25,  // fraction (0-1); refuel if below 25% capacity
```

**File:** `lib/automation/ship-state-machine/tasks/trade.ts` (proactive refuel check)

Change the condition:
```ts
// Before:
const deficit = ship.fuel.capacity - ship.fuel.current;
if (deficit >= settings.maintenance.proactiveRefuelMinDeficit && marketSellsFuel) { ... }

// After:
const fuelPercent = ship.fuel.capacity > 0 ? ship.fuel.current / ship.fuel.capacity : 1;
if (fuelPercent < settings.maintenance.proactiveRefuelMinFuelPercent && marketSellsFuel) { ... }
```

Keep the old `proactiveRefuelMinDeficit` field but mark it deprecated (or remove if no other
callers exist). Add migration note in ARCHITECTURE.md.

---

### Fix 3 — Extend confidence fade window to match max snapshot age

**File:** `lib/automation/tasks/trade-route-policy.ts`

```ts
// Before:
const CONFIDENCE_FADE_MS = 30 * 60 * 1000;  // 30 minutes

// After:
const CONFIDENCE_FADE_MS = 2 * 60 * 60 * 1000;  // 2 hours (matches MAX_SNAPSHOT_AGE_MS)
```

The `MAX_SNAPSHOT_AGE_MS` guard at lines 252 and 282 now becomes the meaningful exclusion
gate. Confidence fades linearly from 1.0 (fresh) to 0.0 (2 hours old). Usable older data
participates in route ranking at reduced weight rather than being silently excluded.

Also update `circuit-planner.ts` which has its own copy of the same constant.

---

### Fix 4 — Sell-market refuel scenario in `canShipCompleteRoundTrip`

**File:** `lib/automation/tasks/trade-route-policy.ts`

Add parameter `sellWpSellsFuel` and a third scenario:
```ts
// Scenario 3: sell market sells fuel — ship refuels there before the return leg.
// Need: current fuel to reach buy, capacity for buy→sell, capacity for sell→buy
if (sellWpSellsFuel) {
  return (
    ship.fuel.current >= fuelToReachBuy + fuelBuyToSell &&
    ship.fuel.capacity >= returnFuelUnits
  );
}
```

Update callers in `rankTradeRoutes` to pass `sellWpSellsFuel` from `waypointSellsFuel(sellWp)`.

---

### Fix 5 — Multi-hop route planner (tier 3b)

**File:** `lib/automation/navigation/route-planner.ts`

After the existing tier 3 (single fuel stop) scan finds nothing viable, add tier 3b:

```
For each pair (stopA, stopB) of unique fuel sources:
  - Can ship reach stopA in preferred mode or DRIFT?
  - From stopA (full tank), can it reach stopB in preferred mode?
  - From stopB (full tank), can it reach destination in preferred mode or DRIFT?
  - If yes: plan NAVIGATE → REFUEL@stopA → NAVIGATE → REFUEL@stopB → NAVIGATE
  - Pick the pair with minimum total fuel cost (approach + hop + onward)
```

Complexity: O(F²) where F = number of known fuel sources (typically 3–8 per system). Safe.

The `PlanSameSystemRouteResult` type and `TaskRouteLeg` already support multiple legs, so this
requires only additions to `planSameSystemRoute` logic, no type changes.

---

### Fix 6 — BURN mode support (settings-gated)

**File:** `lib/settings/sections/trading.ts`

Add setting:
```ts
burnModeEnabled: false,  // When true, use BURN flight mode for short high-profit routes
burnModeMaxFuelCostFraction: 0.15,  // Only use BURN when fuel cost < 15% of gross profit
```

**File:** `lib/automation/tasks/trade-route-policy.ts`

In `rankTradeRoutes`, when `settings.burnModeEnabled` is true, compute BURN fuel cost and
round-trip time. Emit a second route entry for the same pair using BURN mode if:
- `roundTripBurnFuelCostCredits / grossProfit < settings.burnModeMaxFuelCostFraction`
- `canShipCompleteRoundTrip` passes for BURN fuel amounts
Score the BURN version by its own `netProfit / burnRoundTripSeconds`. If it scores higher,
it wins the ranking.

**File:** `lib/automation/ship-state-machine/tasks/trade.ts`

Propagate `flightMode: "BURN"` from route metadata into `executeTaskRouteStep`, same as
the existing `meta.flightMode` passthrough.

**File:** `lib/automation/navigation/route-planner.ts`

The `pickReachableMode` function currently only falls back from preferred→DRIFT. Extend it
to handle BURN as a preferred mode (it already handles arbitrary FlightMode in theory, but
BURN is never passed in). No structural change needed — just ensure BURN is passed through
from task metadata.

---

### Fix 7 — Dead code removal

**File:** `lib/automation/ship-state-machine/tasks/trade.ts`

Delete `enrichBuyLegForDriftMode` function (lines ~1000–1100). This is the only occurrence
(`grep -rn "enrichBuyLegForDriftMode"` shows only one definition, zero call sites).

---

### Fix 8 — Consolidate duplicate fuel helpers

**Files touched:**
- `lib/automation/market-intelligence.ts` — canonical home for `getBestFuelPrice` and `estimateFuelBetween`
- `lib/automation/tasks/trade-route-policy.ts` — remove local copies, import from market-intelligence
- `lib/automation/tasks/circuit-planner.ts` — same

`getBestFuelPrice` → already exists in market-intelligence as `getBestFuelUnitPurchasePrice`.
Rename to `getBestFuelPrice` (simpler) and re-export. OR keep the existing name and update
the two callers to use it.

`estimateFuelBetween` → already exists as `estimateFuelBetweenWaypoints` in market-intelligence.
Standardize on one name and remove duplicates.

---

### Fix 9 — Documentation update

**File:** `.opencode/ARCHITECTURE.md`

Add a new "Automation System" section covering:
- Fleet orchestrator loop (5s tick → maintenance → tickShips → assignIdle → assignTradeRoutes)
- Ship role model and task lifecycle (PENDING → IN_PROGRESS → COMPLETE/FAILED)
- Trade assignment pipeline (rankTradeRoutes → enrichWithSupplementals → circuitPlanner → task creation)
- Route planner tiers (1 direct, 2 already at fuel, 3 single stop, 3b two stops, 4 DRIFT fallback)
- Fuel management: proactive (at trade stops, percentage threshold), maintenance (preemption at 20%)
- Flight mode ladder (BURN > CRUISE > DRIFT — costs, speeds, when each is selected)
- Settings reference table (trading, maintenance, credits sections)
- Key gotchas for the automation layer (DRIFT re-plan on fuel improvement, bootstrap DRIFT recovery)

Update the project structure map (the ASCII tree at lines 36–103) to include the automation
directory tree and key files.

---

## Files Affected

| File | Changes |
|------|---------|
| `lib/automation/tasks/trade-route-policy.ts` | Fix 1 (time scoring), Fix 3 (confidence window), Fix 4 (sell refuel scenario), Fix 6 (BURN scoring), Fix 8 (remove duplicate helpers) |
| `lib/automation/tasks/circuit-planner.ts` | Fix 3 (confidence window), Fix 8 (remove duplicate helpers) |
| `lib/automation/navigation/route-planner.ts` | Fix 5 (multi-hop tier 3b), Fix 6 (BURN passthrough) |
| `lib/automation/ship-state-machine/tasks/trade.ts` | Fix 2 (proactive refuel %), Fix 6 (BURN flight mode passthrough), Fix 7 (delete dead code) |
| `lib/automation/market-intelligence.ts` | Fix 8 (canonical fuel helpers) |
| `lib/settings/sections/maintenance.ts` | Fix 2 (add proactiveRefuelMinFuelPercent) |
| `lib/settings/sections/trading.ts` | Fix 6 (burnModeEnabled, burnModeMaxFuelCostFraction) |
| `.opencode/ARCHITECTURE.md` | Fix 9 (automation docs) |

## Implementation Order

1. Fix 8 (consolidate helpers) — no behavior change, reduces merge complexity for later fixes
2. Fix 7 (remove dead code) — no behavior change
3. Fix 3 (confidence window) — constants-only, low risk
4. Fix 2 (proactive refuel %) — most direct DRIFT fix, independent of others
5. Fix 4 (sell-market refuel in feasibility check) — route pool expansion
6. Fix 1 (time-based scoring) — route ranking rewrite
7. Fix 5 (multi-hop planner) — route planner addition
8. Fix 6 (BURN mode) — new feature behind setting
9. Fix 9 (documentation) — always last

## Testing Checkpoints

After each group:
- `npx tsc --noEmit` — catch type errors
- `npx vitest run` — existing 198 tests must still pass
- New unit tests required for Fix 1 (scoring), Fix 4 (canShipCompleteRoundTrip), Fix 5 (multi-hop)

## Status

- [x] Fix 8: Consolidate helpers
- [x] Fix 7: Remove dead code
- [x] Fix 3: Confidence window
- [x] Fix 2: Proactive refuel threshold
- [x] Fix 4: Sell-market refuel scenario
- [x] Fix 1: Time-based scoring
- [x] Fix 5: Multi-hop route planner
- [x] Fix 6: BURN mode (settings-gated)
- [x] Fix 9: Documentation update

**Completed 2026-07-08. All 9 fixes shipped. 215/215 tests passing.**

## Coda — plan-vs-execute reconciliation (2026-07-08)

After all nine fixes above landed, a `CONSTRUCT_JUMP_GATE:NAVIGATE_TO_MARKET` failure surfaced in production (`JBARHORST-1`, failureStreak=65) with `code=4203` (insufficient fuel). Root cause was a plan-vs-execute gap that none of Fixes 1–9 addressed: the planner correctly picks a mode, but between PLAN_ROUTE and NAVIGATE ticks the ship's fuel can drop below the leg's cost (partial refuel at a prior stop, snapshot lag) and we fired `/navigate` anyway.

Fix landed as `unified-route-planner.md` Phase 6 (delete legacy + close the seam). Highlights:

- `TaskRouteLeg` now carries `fuelCost`; propagated by the unified→task-state adapter.
- `decideRouteStep` gained three reconciliation guards: preflight fuel affordability, truly-stuck (0-fuel) `FAIL_BLOCKED`, and post-refuel replan.
- Legacy `planSameSystemRoute`, `canShipCompleteRoundTrip`, `getFuelSourcesInSystem`, `decideRefuelStep`, and the `routing.enableUnifiedPlanner` kill-switch are deleted — unified planner is the only path.
- 4203 diagnostic log added to `executeTaskRouteStep`'s NAVIGATE case for the belt-and-suspenders case.

See `.opencode/plans/unified-route-planner.md#phase-6-coda--delete-dead-code--close-plan-vs-execute-seam` for full details.
