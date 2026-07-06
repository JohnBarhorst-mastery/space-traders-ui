# Expansion System Improvements Plan

**Status:** Planning  
**Goal:** Improve the `ESTABLISH_SYSTEM` flow so that:
1. Traders are bought earlier (before waiting for coverage), not after
2. Ship type is chosen dynamically (HAULER if affordable, SHUTTLE as fallback)
3. Trader count targets `maxTraderShips` (global setting) instead of the hardcoded `tradeShipCount: 3`
4. COMMAND moves on after probe coverage is confirmed (not after buying traders)
5. COMPLETE does not lock `maxTraderShips` or `purchasePriority` in the system override

---

## Background / Architecture Notes

- `tryPurchaseNextShip` (purchase.ts) is entirely COMMAND-centric: runs once per tick, scoped to `commandFrigate.nav.systemSymbol`. It never runs for secondary systems.
- While COMMAND has an active `ESTABLISH_SYSTEM` task, all purchasing is blocked (not in `isPreemptableCommandTaskType`).
- After COMMAND leaves a secondary system, nobody will buy more traders there. This is accepted behavior — COMMAND fills the system to `maxTraderShips` during establishment.
- COMMAND is excluded from the trader count for purchase cap purposes (`s.symbol !== commandFrigate.symbol` in purchase.ts:508-513). So `maxTraderShips` only counts non-COMMAND traders.

---

## Current Flow

```
... → NAVIGATE_TO_SHIPYARD
    → BUY_PROBES
    → DEPLOY_PROBES               (sets coverageWaitStartMs, advances to WAIT_FOR_COVERAGE)
    → WAIT_FOR_COVERAGE           (advances to BUY_TRADERS when covered/timed out)
    → BUY_TRADERS                 (buys expansion.tradeShipCount of expansion.tradeShipType)
    → COMPLETE                    (writes system override, returns "complete")
```

---

## Desired Flow

```
... → NAVIGATE_TO_SHIPYARD
    → BUY_PROBES
    → DEPLOY_PROBES               (sets coverageWaitStartMs, advances to BUY_TRADERS)
    → BUY_TRADERS                 (buy up to maxTraderShips; HAULER if affordable, else SHUTTLE)
    → WAIT_FOR_COVERAGE           (advances to COMPLETE when covered/timed out)
    → COMPLETE                    (writes minimal system override, returns "complete")
```

Key insight: `coverageWaitStartMs` is set in `DEPLOY_PROBES`. Starting the clock there means the 20-minute timeout counts from probe deployment, not from when trader buying finishes — so COMMAND waits the minimum necessary time.

---

## Changes

### 1. `lib/automation/ship-state-machine/tasks/establish-system.ts`

#### 1a. `DEPLOY_PROBES` step — change advance target
**Current (line ~575):**
```typescript
return advance(task.id, meta, "WAIT_FOR_COVERAGE", {
  coverageWaitStartMs: Date.now(),
});
```
**Change to:**
```typescript
return advance(task.id, meta, "BUY_TRADERS", {
  coverageWaitStartMs: Date.now(),
});
```

#### 1b. `BUY_TRADERS` step — full rewrite

**Target count:** Use `ctx.settings.trading.maxTraderShips` instead of `ctx.settings.expansion.tradeShipCount`.

**Ship type selection (per tick):**
1. Get cached shipyard pricing for `meta.shipyardWaypoint`
2. Fetch current agent credits
3. If shipyard offers `SHIP_LIGHT_HAULER` AND `canAffordShipPurchase({ credits, haulerPrice, floor })` → buy HAULER
4. Else if shipyard offers `SHIP_LIGHT_SHUTTLE` AND affordable → buy SHUTTLE
5. Else (can't afford anything) → advance to `WAIT_FOR_COVERAGE` (no more buying)

**On purchase success:** same as current — `enableAutomation`, `upsertShipRole(symbol, { role: "TRADER" })`

**On purchase failure (API error):** same as current — advance to `WAIT_FOR_COVERAGE` with what was bought

**When target reached:** advance to `WAIT_FOR_COVERAGE` (not `COMPLETE`)

Advance calls change:
- `advance(task.id, meta, "COMPLETE", ...)` → `advance(task.id, meta, "WAIT_FOR_COVERAGE", ...)`

#### 1c. `WAIT_FOR_COVERAGE` step — change advance target
**Current (line ~610):**
```typescript
return advance(task.id, meta, "BUY_TRADERS");
```
**Change to:**
```typescript
return advance(task.id, meta, "COMPLETE");
```

#### 1d. `COMPLETE` step — trim the system override

**Remove** these fields from the override written to settings:
- `maxTraderShips: traderCount` → **remove** (let it be `null`/inherit global setting)
- `purchasePriority: [...]` → **remove** (let it be `null`/inherit global)

**Keep:**
- `fleetCap: purchasedTraders.length + purchasedProbes.length + 2`
- `traderTeamsEnabled: true`
- `minerTeamsEnabled: false`
- `probeCount: probeCount` (keeps probe target for this system)

Rationale: `maxTraderShips` is now the global setting's responsibility. Locking it to "how many we happened to buy" was incorrect behavior.

---

### 2. `lib/settings/sections/expansion.ts`

**Remove fields:**
- `tradeShipCount: number` (default `3`)
- `tradeShipType: string` (default `"SHIP_LIGHT_SHUTTLE"`)

These are replaced by:
- `maxTraderShips` from `lib/settings/sections/trading.ts` (already exists, global)
- Dynamic selection logic in `BUY_TRADERS`

If backward-compatibility with saved settings is a concern, mark them optional (`tradeShipCount?: number`) and ignore them in BUY_TRADERS.

---

### 3. `components/dashboard/SettingsForm.tsx`

**Remove from the Expansion section (lines 879–921):**
- "Traders per New System" `NumberInput`
- "Trader Ship Type" `<select>`

These settings no longer drive behavior.

---

### 4. `.opencode/plans/expansion-system-improvements.md` (this file)

Mark as complete when implementation is done.

---

## Implementation Notes

### Affordability check in BUY_TRADERS

Use the same pattern as `purchase.ts`:
```typescript
// Fetch live credits
const { data: agentData } = await client.GET("/my/agent");
const credits = agentData.data.credits;
const floor = ctx.settings.credits.shipPurchaseCreditFloor ?? 100_000;

// Get cached shipyard pricing
const snapshots = getLatestShipyardPricingSnapshotsForWaypoints([meta.shipyardWaypoint]);
const snap = snapshots[0];

const haulerPrice = snap?.shipTypes.find(s => s.type === "SHIP_LIGHT_HAULER")?.purchasePrice;
const shuttlePrice = snap?.shipTypes.find(s => s.type === "SHIP_LIGHT_SHUTTLE")?.purchasePrice;

let chosenType: string | null = null;
if (haulerPrice != null && credits - haulerPrice >= floor) {
  chosenType = "SHIP_LIGHT_HAULER";
} else if (shuttlePrice != null && credits - shuttlePrice >= floor) {
  chosenType = "SHIP_LIGHT_SHUTTLE";
}

if (chosenType == null) {
  // Can't afford anything — move on
  return advance(task.id, meta, "WAIT_FOR_COVERAGE");
}
```

### Target count

```typescript
const targetTraderCount = ctx.settings.trading.maxTraderShips;
const purchasedTraders = meta.purchasedTraders ?? [];

if (purchasedTraders.length >= targetTraderCount) {
  return advance(task.id, meta, "WAIT_FOR_COVERAGE");
}
```

---

## Files to Change

| File | Change |
|---|---|
| `lib/automation/ship-state-machine/tasks/establish-system.ts` | Reorder steps; rewrite BUY_TRADERS; fix advance targets; trim COMPLETE override |
| `lib/settings/sections/expansion.ts` | Remove `tradeShipCount` and `tradeShipType` fields |
| `components/dashboard/SettingsForm.tsx` | Remove "Traders per New System" and "Trader Ship Type" UI controls |

---

## Out of Scope (Future Work)

- Multi-system purchasing: enabling `tryPurchaseNextShip` to run for secondary systems when COMMAND is elsewhere
- Allowing expansion systems to grow beyond the initially-bought trader count
- Removing the `shuttleThreshold` check from `isExpansionReady` (this still gates the FIRST expansion departure correctly — 3 SHUTTLEs on TRADE in home system)
