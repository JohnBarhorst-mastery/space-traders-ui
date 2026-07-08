# Jump Gate Construction Plan

## Goal

When `expansion.enabled` is true and the home system's jump gate has
`isUnderConstruction === true`, the COMMAND ship takes ownership of supplying
construction materials until the gate is complete. Once complete, existing
expansion logic (`ESTABLISH_SYSTEM`) takes over automatically.

---

## New Setting

**Field:** `credits.jumpGateCreditFloor: number` (default: `1_000_000`)

Added to `CreditSettings` in `lib/settings/sections/credits.ts`. Exposed in
the **Credit Management** card in `SettingsForm`. This floor is only checked
when purchasing construction materials — fallback trade routes use the existing
`tradeCreditFloor`.

---

## New Task Type: `CONSTRUCT_JUMP_GATE`

Added to `FleetTaskType` in `lib/automation/types.ts`.

### Metadata shape

```ts
type ConstructJumpGateTaskMeta = {
  systemSymbol: string;
  gateWaypointSymbol: string;
  step: ConstructionStep;
  // populated during PLAN_PURCHASES step:
  purchasePlan?: PurchaseStop[];  // ordered list of market stops + what to buy at each
};

type PurchaseStop = {
  waypointSymbol: string;
  items: { tradeSymbol: string; units: number }[];
};
```

---

## State Machine Steps

File: `lib/automation/ship-state-machine/tasks/construct-jump-gate.ts`

```
CHECK_CONSTRUCTION
  → GET /systems/{system}/waypoints/{gate}/construction
  → if isComplete → task COMPLETE (expansion will take over next tick)
  → build list of unmet materials (required - fulfilled > 0)
  → if none → COMPLETE
  → advance to PLAN_PURCHASES

PLAN_PURCHASES
  → for each unmet material, find best purchase market from cached snapshots
      (look for EXPORT or EXCHANGE of the tradeSymbol; rank by purchasePrice asc)
  → using snapshot prices, compute affordability for each:
      maxByCompletion = material.required - material.fulfilled
      maxByCargo      = ship.cargo.capacity (total capacity)
      maxByCredits    = floor((credits - jumpGateCreditFloor) / snapshotPurchasePrice)
      unitsToBuy      = min(maxByCompletion, maxByCargo, maxByCredits)
  → if NO material has unitsToBuy > 0 (nothing affordable per snapshots) →
      task COMPLETE with reason "NEEDS_TRADE"
      (COMMAND becomes idle → trade fallback assigned by orchestrator)
  → group affordable materials by market; combine stops where possible
  → order stops by distance from current position (greedy nearest-first)
  → allocate cargo greedily across stops (highest-priority material first)
  → persist purchasePlan to task metadata
  → advance to NAVIGATE_TO_MARKET (first stop)

NAVIGATE_TO_MARKET
  → travel to current purchasePlan stop's waypointSymbol
  → on arrival → BUY_MATERIALS

BUY_MATERIALS
  → dock at market
  → fetch live market data, save snapshot
  → for each item in current stop:
      → re-compute unitsToBuy against live price + current credits
        (live price may differ from snapshot; adjust units accordingly)
      → if still > 0: POST /my/ships/{ship}/purchase { symbol, units }
      → record BUY credit event
  → if more stops remain → advance stop index → NAVIGATE_TO_MARKET
  → otherwise → NAVIGATE_TO_GATE

NAVIGATE_TO_GATE
  → travel to gateWaypointSymbol
  → on arrival → SUPPLY_MATERIALS

SUPPLY_MATERIALS
  → GET /systems/{system}/waypoints/{gate}/construction  (live re-check)
  → for each cargo item that is a construction material:
      → if material.fulfilled >= material.required → mark as "excess" (skip supply)
      → otherwise: POST /systems/{system}/waypoints/{gate}/construction/supply
          { shipSymbol, tradeSymbol, units: min(cargoUnits, remaining) }
  → if any excess cargo remains after supply loop → SELL_EXCESS
  → otherwise → CHECK_CONSTRUCTION  (loop back)

SELL_EXCESS
  → call getBestNetSellMarketForCargo() for excess items (fuel-adjusted best market)
  → navigate to that market, dock, sell all excess
  → → CHECK_CONSTRUCTION
```

---

## Trigger Logic (in `expansion-trigger.ts`)

Replace the existing "30-minute recheck window" behaviour for under-construction
gates with an active trigger:

```
tryLaunchConstruction(ctx, commandShip):
  1. expansion.enabled must be true
  2. Find the JUMP_GATE waypoint in the home system
  3. wp.isUnderConstruction must be true
  4. COMMAND must not already be on CONSTRUCT_JUMP_GATE
  5. COMMAND must be idle or on TRADE (preemptable)
  6. Using cached snapshot prices, check that at least one material is affordable
     while keeping jumpGateCreditFloor intact (same logic as PLAN_PURCHASES step)
  7. If conditions met:
     → if COMMAND has an active TRADE task, cancel/complete it
     → createFleetTask({ type: "CONSTRUCT_JUMP_GATE", priority: 10, metadata: {...} })
     → assignFleetTask to COMMAND
```

`tryLaunchExpansion()` is unchanged but only runs after the construction check
confirms `isUnderConstruction === false`.

In `fleet-orchestrator/index.ts` `growthTick()`, insertion order:

```
checkMaintenance()
tickShips()
tryPurchaseNextShip()
deployProbes()
assignIdleShips()
→ NEW: tryLaunchConstruction()   ← before trade assignment
assignTradeRoutes()              ← COMMAND falls through here only if NOT on construction
→ tryLaunchExpansion()           ← only fires when gate is usable
```

---

## Trade Fallback Flow

When `CHECK_CONSTRUCTION` determines no materials are affordable, the task
**completes** (returns "complete"). On the next orchestrator tick:

1. COMMAND is idle.
2. `tryLaunchConstruction()` runs — credits still too low → skips.
3. `assignTradeRoutes()` picks COMMAND up as an eligible idle trader.
4. COMMAND runs a normal TRADE task using `tradeCreditFloor` (not the 1M floor).
5. After TRADE completes, COMMAND is idle again.
6. Next tick: `tryLaunchConstruction()` re-evaluates — if now affordable, creates a
   new `CONSTRUCT_JUMP_GATE` task.

This avoids any nested-task complexity and reuses the existing trade assignment
pipeline untouched.

---

## New API Query

File: `lib/api/queries/construction.ts`

```ts
getConstructionSite(token, systemSymbol, waypointSymbol): Promise<Construction>
// GET /systems/{systemSymbol}/waypoints/{waypointSymbol}/construction
// Returns: { symbol, materials: [{tradeSymbol, required, fulfilled}], isComplete }
```

Types already exist in `lib/api/types.ts` (`Construction`, `ConstructionMaterial`).

---

## Settings UI Change

In `components/dashboard/SettingsForm.tsx`, **Credit Management** card:

Add a number input for `jumpGateCreditFloor` alongside the existing
`shipPurchaseCreditFloor` and `tradeCreditFloor` inputs. Label:
**"Jump Gate Construction Floor"**. Helper text: something like
"Minimum credits to keep while purchasing construction materials."

---

## Files to Create

| File | Purpose |
|---|---|
| `lib/api/queries/construction.ts` | `getConstructionSite()` API query |
| `lib/automation/ship-state-machine/tasks/construct-jump-gate.ts` | Full state machine |

## Files to Modify

| File | Change |
|---|---|
| `lib/settings/sections/credits.ts` | Add `jumpGateCreditFloor: number` (default 1_000_000) |
| `lib/automation/types.ts` | Add `CONSTRUCT_JUMP_GATE` to `FleetTaskType`; add `ConstructJumpGateTaskMeta` |
| `lib/automation/ship-state-machine/index.ts` | Route `CONSTRUCT_JUMP_GATE` to new handler |
| `lib/automation/fleet-orchestrator/expansion-trigger.ts` | Add `tryLaunchConstruction()`; remove 30-min waiting logic for under-construction gates |
| `lib/automation/fleet-orchestrator/index.ts` | Call `tryLaunchConstruction()` in `growthTick()` before `assignTradeRoutes()` |
| `components/dashboard/SettingsForm.tsx` | Add `jumpGateCreditFloor` input to Credit Management card |

---

## Edge Cases

| Scenario | Handling |
|---|---|
| Another player fully completes a material before COMMAND arrives to supply | `SUPPLY_MATERIALS` re-checks live construction status; excess cargo routed to best net sell market |
| Another player partially supplies a material | Live re-check in `SUPPLY_MATERIALS` supplies only the remaining deficit |
| Market no longer sells a needed material by the time COMMAND arrives | `BUY_MATERIALS` skips that item; COMMAND proceeds with whatever it bought elsewhere; next `CHECK_CONSTRUCTION` loop will re-plan |
| COMMAND cargo is full but more materials needed | `PLAN_PURCHASES` allocates cargo across materials; partial progress each trip is fine |
| Gate flips to complete while COMMAND is in transit to market | `SUPPLY_MATERIALS` sees `isComplete: true` on re-check → completes task |
| Construction finishes while COMMAND is in fallback TRADE | `tryLaunchConstruction()` detects `isUnderConstruction === false` on next tick → does not create construction task → `tryLaunchExpansion()` fires instead |

---

## Status: PLANNED
