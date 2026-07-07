# Trader Cap, Idle Shuttle & Hauler Purchase Audit
_Created: 2026-07-07_

## Scope

Five-question deep-dive into the automation system:
1. How is `maxTraderShips` tracked and enforced?
2. How are COMMAND, SHUTTLE, and HAULER ships categorized for trading?
3. Why might shuttles be idle when they should be trading?
4. Why might no new haulers be purchased even when below cap?
5. How is "active trader count" calculated — idle ships or only active traders?

---

## 1. `maxTraderShips` — where it lives and how it flows

| Layer | File | Key lines |
|---|---|---|
| Default | `lib/settings/sections/trading.ts` | line 23: `maxTraderShips: number`; line 102: default `10` |
| Per-system override | `lib/settings/sections/system-override.ts` | line 39: `maxTraderShips: number \| null`; `getEffectiveSettings()` at line 105 merges per-system value |
| Purchase enforcement | `lib/automation/fleet-orchestrator/purchase.ts` | lines 350–376 |
| Trade assignment enforcement | `lib/automation/fleet-orchestrator/index.ts` | lines 415–426 |
| Settings object | `lib/settings/index.ts` | merged via `mergeWithDefaults` |

No single constant is named `MAX_TRADERS`. The value comes from `ctx.settings.trading.maxTraderShips`
(resolved via `getEffectiveSettings` for per-system overrides).

---

## 2. Ship categorization for trading

### `isTraderEligible()` — `lib/ship-capabilities.ts` lines 263–274
Gate used before any TRADE task assignment:
- **FAIL** if `MOUNT_MINING_LASER` present (unless `ignoreWeaponry = true`)
- **FAIL** if `MOUNT_GAS_SIPHON` present (unless `ignoreWeaponry = true`)
- **FAIL** if `cargo.capacity < 40`
- **FAIL** if `fuel.capacity > 0 && fuel.capacity < 120`

### `isDedicatedHaulerShip()` — `index.ts` lines 152–158
Used only in `assignIdleShips` to control escalation behavior:
- **FAIL** if has mining laser or gas siphon
- **PASS** if `cargo.capacity >= 40` (= `DEDICATED_HAULER_MIN_CARGO_CAPACITY`) AND `fuel.capacity >= 120` (= `DEDICATED_HAULER_MIN_FUEL_CAPACITY`)
- **KEY**: These same thresholds are satisfied by SHIP_LIGHT_SHUTTLE (40 cargo, ~300 fuel), meaning **shuttles are classified as dedicated haulers** in `assignIdleShips`.

### COMMAND ship treatment
- `purchase.ts` line 302: lowest-symbol automated ship is elected as `commandFrigate`
- `index.ts` line 435: `ignoreWeaponry: isCommandShipForTrading` — COMMAND bypasses weaponry check so early-game mining laser doesn't block trade assignment
- `purchase.ts` lines 350–356: COMMAND is **excluded** from the purchase-side trader count
- `index.ts` lines 415–422: COMMAND is **included** in the assignment-side active trader count (if it has a TRADE task)

### FRAME_PROBE / SHIP_PROBE treatment
- `index.ts` line 431: `if (isProbe(ship)) return false;` — probes are explicitly excluded from the idle trader pool in `assignTradeRoutes`
- Probes get ACQUIRE_PRICING_DATA sentinel loops instead

---

## 3. Why shuttles might be idle — the `HAULER_WAITING_PICKUP` path

### The flow in `assignIdleShips` (index.ts lines 572–606)
For a ship with no cargo and no current task:

```
if (isCommandShip) → handleIdleShip("NO_ASSIGNMENT"); continue
if (roleRow?.role === "SCOUT") → assignScoutFallbackTask; continue
if (ship.cargo.capacity <= 0) → handleIdleShip("NO_CARGO_CAPACITY"); continue

const isHaulerContext = this.isDedicatedHaulerShip(ship, roleRow?.role);
if (isHaulerContext) {
  await this.handleIdleShip(ship, prevIdleTicks, "HAULER_WAITING_PICKUP");
  continue;    // ← SHUTTLE hits here
}
// Only non-hauler non-scout ships reach this line:
const assigned = await this.assignScoutFallbackTask(ship, roleRow?.role);
```

Because `isDedicatedHaulerShip` returns `true` for 40-cargo/120+fuel ships, **every SHUTTLE
goes through the `HAULER_WAITING_PICKUP` branch** instead of getting a fallback task.

### What `handleIdleShip` does for `isHaulerContext = true` (index.ts lines 609–655)

```
const isSpecialized = reason === "HAULER_WAITING_PICKUP" || ...  // true
const threshold = IDLE_ESCALATE_TICKS_SPECIALIZED;               // 12 ticks
const isHaulerContext = isDedicatedHaulerShip(...);               // true

// First if-block is SKIPPED because !isHaulerContext === false
if (!isHaulerContext && ...) { ... }

// Hauler escalation fires after 50 ticks (IDLE_ESCALATE_TICKS_HAULER_STUCK)
if (isHaulerContext && reason === "HAULER_WAITING_PICKUP" && nextIdleTicks >= 50) {
  assignScoutFallbackTask(...)
}

// Otherwise: just set role=IDLE and bump idle tracking
upsertShipRole(ship.symbol, { role: "IDLE" });
bumpShipIdleTracking(ship.symbol, reason);
```

`currentTaskId` remains `null` after `handleIdleShip` (upsertShipRole with no `currentTaskId` field
does not touch the column on UPDATE — see `fleet.ts` lines 218–238).

### Why this doesn't fully block trade assignment
`assignTradeRoutes` runs **after** `assignIdleShips` in every tick (both `bootstrapTick` and
`growthTick`). It picks up any ship with `currentTaskId == null`. So even though `assignIdleShips`
skips assigning the shuttle a fallback task, `assignTradeRoutes` can still give it a TRADE task
the same tick.

### The real reason shuttles stay idle: `rankTradeRoutes` finds no viable routes
In `trader-assignment.ts` lines 140–175, if `rankTradeRoutes` returns empty, the ship is logged
and `continue`d — no task is assigned. There is a margin-fallback retry (lines 156–167) that
retries with `minProfitMarginPercent = 0`, but if that also returns empty, the ship stays idle.

`rankTradeRoutes` filters out routes with:
- No market snapshot at buy or sell waypoint (`noSnapshotAtBuy`, `noSnapshotAtSell`)
- Stale snapshot (> 2 hours: `staleSnapshotAtBuy`, `staleSnapshotAtSell`)
- No importer for the good (`noImporter`)
- Sell price ≤ buy price (`negativeProfitability`)
- Ship's current fuel insufficient for the round trip (`fuelInsufficient`)
- Route already claimed by another ship (`alreadyActive`)

When this happens: the shuttle stays idle with reason `HAULER_WAITING_PICKUP` and waits **50 ticks**
before `handleIdleShip` forces a repositioning task. A non-hauler idle ship would get a fallback
after only 3–12 ticks.

---

## 4. Why no new haulers might be purchased

### The purchase cap check — `purchase.ts` lines 334–376

```typescript
const tradersInSystem = ships.filter(
  (s) =>
    automatedSymbols.has(s.symbol) &&
    s.nav.systemSymbol === systemSymbol &&
    s.symbol !== commandFrigate.symbol &&   // COMMAND excluded
    isTraderEligible(s)                     // ALL eligible ships, active or idle
).length;

if (tradersInSystem >= traderCap) {
  // strip trader types, keep only SHIP_PROBE
}
```

This counts **total owned trader-eligible ships** (idle or active), not just currently-trading ones.

### The hauler purchase priority — `purchase.ts` lines 597–643 (`buildTradeModePreferredShipTypes`)

```typescript
const shuttleCount = automatedShips.filter(
  (s) => s.registration.role !== "COMMAND" && s.frame.symbol === "FRAME_SHUTTLE"
).length;  // counts by frame type, not by role — includes idle shuttles

if (shuttleCount < ctx.settings.purchase.haulerTransitionAt) {
  return [SHUTTLE, HAULER, fallback];  // still buying shuttles
}
return [HAULER, fallback];  // ready for haulers
```

### Root cause: `maxTraderShips ≤ haulerTransitionAt` → haulers can never be purchased

If `maxTraderShips = haulerTransitionAt` (e.g., both = 3, or maxTraderShips = 3, haulerTransitionAt = 3):

1. 3 shuttles are purchased → `tradersInSystem = 3`, `traderCap = 3`
2. Cap check fires: `3 >= 3` → restrict to probes only
3. `shuttleCount = 3 >= haulerTransitionAt = 3` → preferred type would be HAULER
4. But step 2 already removed HAULER from the list → only SHIP_PROBE remains
5. **Haulers are never purchased**

Default settings (maxTraderShips=10, haulerTransitionAt=3) avoid this. But if a user sets
`maxTraderShips = 3`, they hit this trap.

### Other reasons no haulers are purchased

| Reason | Code location |
|---|---|
| No shipyard pricing data for HAULER type | `resolvePurchaseTargetFromKnownShipyards` returns null → COMMAND gets intel task instead |
| Insufficient credits | `canAffordShipPurchase` check at `purchase.ts` lines 275–286 |
| Purchase backoff (failed prior attempt) | `isShipTaskInBackoff(commandFrigate.symbol, purchaseFailureKey)` at line 501 |
| Current task is non-preemptable | `currentTask && !isPreemptableCommandTaskType(currentTask.type)` at line 310 (PURCHASE, REPAIR, ESTABLISH_SYSTEM etc.) |

---

## 5. "Active trader count" — two different calculations

| Context | File & lines | What it counts | Includes COMMAND? |
|---|---|---|---|
| **Purchase cap** | `purchase.ts` lines 350–356 | ALL `isTraderEligible` ships (idle or trading) | NO (explicitly excluded) |
| **Trade assignment cap** | `index.ts` lines 415–422 | Only ships with `task.type === "TRADE"` currently active | YES (if COMMAND has TRADE task) |

These intentionally measure different things:
- Purchase cap = "how many trader ships have been bought" (fleet SIZE limit)
- Assignment cap = "how many ships are concurrently on TRADE tasks" (concurrency limit)

### Consequence of the asymmetry
If COMMAND is actively trading (TRADE task), it consumes one slot of the assignment cap but
ZERO of the purchase cap. So with `maxTraderShips = 5`:
- Purchase allows up to 5 non-COMMAND trader ships
- With COMMAND also trading: 6 ships can be running TRADE tasks simultaneously
- On the purchase side: 5 non-COMMAND ships → still at cap → no more purchases

This appears intentional (COMMAND is the free starting ship; the cap governs purchased ships).

---

## Bugs and gaps found

### Bug 1: SHUTTLE ships classified as "dedicated haulers" (`isDedicatedHaulerShip` thresholds too low)

**File:** `lib/automation/fleet-orchestrator/index.ts` lines 152–158  
**Config:** `lib/automation/fleet-config.ts` lines 142–148

`DEDICATED_HAULER_MIN_CARGO_CAPACITY = 40` and `DEDICATED_HAULER_MIN_FUEL_CAPACITY = 120` are
exactly the same thresholds as `isTraderEligible`. SHIP_LIGHT_SHUTTLE (40 cargo, ~300 fuel)
satisfies both → classified as a dedicated hauler in `assignIdleShips`.

**Effect:** Idle shuttles get `HAULER_WAITING_PICKUP` reason and wait 50 ticks before escalation,
not 12 ticks. Logging says they're "waiting for hauler pickup" when they're actually waiting for
trade routes — misleading for debugging.

**Not blocking**, because `assignTradeRoutes` runs after `assignIdleShips` and will assign a trade
route if one exists. But if no routes are available, shuttles wait 50 ticks before repositioning
(vs. 3–12 ticks for other ship types).

**Fix:** Raise thresholds in fleet-config.ts:
```typescript
export const DEDICATED_HAULER_MIN_CARGO_CAPACITY = 60;  // was 40
export const DEDICATED_HAULER_MIN_FUEL_CAPACITY = 400;  // was 120
```
This excludes shuttles from the "dedicated hauler" classification, giving them 12-tick escalation
and the correct idle reason.

---

### Bug 2: `WAITING_FOR_TRADE_ROUTES` idle reason is defined but never emitted

**File:** `lib/automation/fleet-orchestrator/types.ts` line 21

The `IdleReasonCode` type includes `"WAITING_FOR_TRADE_ROUTES"` but `handleIdleShip` is never
called with this value. Ships waiting for trade routes always get `"HAULER_WAITING_PICKUP"`.

**Fix:** Change `assignIdleShips` line 595 to pass `"WAITING_FOR_TRADE_ROUTES"` for shuttles/haulers
waiting for routes (after fixing Bug 1 by raising the hauler thresholds, traders would fall through
to the scout fallback path instead; or explicitly pass `"WAITING_FOR_TRADE_ROUTES"` in `handleIdleShip`
when `isHaulerContext && reason === "HAULER_WAITING_PICKUP"` and no fallback fires).

---

### Bug 3: Cap trap — `maxTraderShips ≤ haulerTransitionAt` permanently blocks hauler purchases

**File:** `lib/automation/fleet-orchestrator/purchase.ts` lines 344–376

If the user configures `maxTraderShips ≤ haulerTransitionAt` (e.g., both at 3), the system buys 3
shuttles, hits the purchase cap, and can never buy a HAULER even though `buildTradeModePreferredShipTypes`
correctly identifies HAULER as the next desired purchase.

Default settings avoid this (`maxTraderShips=10 >> haulerTransitionAt=3`), but it's an undocumented
footgun for anyone tuning settings.

**Fix / mitigation:** Add a comment or validation that `maxTraderShips > haulerTransitionAt` is
required if haulers are desired. Alternatively, the cap check could be applied after filtering
trader types (so haulers are selected before checking if the cap is hit with shuttles alone).

---

### Gap 4: Phase transition depends on role=TRADER, which lags behind frame-type shuttle count

**File:** `lib/automation/fleet-orchestrator/phase.ts` lines 38–43  
**Conflict with:** `lib/automation/fleet-orchestrator/purchase.ts` line 633

`detectPhase` counts FRAME_SHUTTLE ships with `role === "TRADER"`. Role is set to TRADER only
when a TRADE task is assigned (trader-assignment.ts line 220). If shuttles can't get trade routes
(no market data), their role stays IDLE, and the phase stays BOOTSTRAP.

Meanwhile, `buildTradeModePreferredShipTypes` counts by frame type (`frame.symbol === "FRAME_SHUTTLE"`)
and doesn't care about role. So the purchase logic thinks it's ready for haulers, but the phase
detection doesn't graduate to GROWTH, meaning `isExpansionReady` never fires.

`isExpansionReady` (expansion-trigger.ts lines 82–89) has the strictest check: FRAME_SHUTTLE +
role=TRADER + active TRADE task. This is the right gate for expansion, but means expansion is
blocked until shuttles are actually actively trading — not just purchased.

**Not a bug** per se (expansion shouldn't fire if traders aren't actually trading), but worth
knowing as a diagnostic: if shuttles can't find routes → phase stuck in BOOTSTRAP → no expansion.

---

## Quick reference: key file locations

| Topic | File | Lines |
|---|---|---|
| `maxTraderShips` default | `lib/settings/sections/trading.ts` | 23, 102 |
| Per-system override | `lib/settings/sections/system-override.ts` | 39, 105–136 |
| `haulerTransitionAt` default | `lib/settings/sections/purchase.ts` | 41, 54 |
| `isTraderEligible` | `lib/ship-capabilities.ts` | 263–274 |
| `isProbe` | `lib/ship-capabilities.ts` | 282–284 |
| `isDedicatedHaulerShip` | `lib/automation/fleet-orchestrator/index.ts` | 152–158 |
| `DEDICATED_HAULER_MIN_*` thresholds | `lib/automation/fleet-config.ts` | 142–148 |
| `assignIdleShips` hauler branch | `lib/automation/fleet-orchestrator/index.ts` | 593–596 |
| `handleIdleShip` escalation logic | `lib/automation/fleet-orchestrator/index.ts` | 609–655 |
| `IDLE_ESCALATE_TICKS_HAULER_STUCK` | `lib/automation/fleet-config.ts` | 106 (value: 50) |
| `IDLE_ESCALATE_TICKS_SPECIALIZED` | `lib/automation/fleet-config.ts` | 96 (value: 12) |
| Purchase cap check | `lib/automation/fleet-orchestrator/purchase.ts` | 344–376 |
| `buildTradeModePreferredShipTypes` | `lib/automation/fleet-orchestrator/purchase.ts` | 597–643 |
| Assignment cap check | `lib/automation/fleet-orchestrator/index.ts` | 411–426 |
| `assignTradeRoutes` (inner loop) | `lib/automation/fleet-orchestrator/trader-assignment.ts` | 114–253 |
| `rankTradeRoutes` | `lib/automation/tasks/trade-route-policy.ts` | 210–385 |
| `detectPhase` | `lib/automation/fleet-orchestrator/phase.ts` | 20–47 |
| `isExpansionReady` | `lib/automation/fleet-orchestrator/expansion-trigger.ts` | 68–93 |
| `IdleReasonCode` type | `lib/automation/fleet-orchestrator/types.ts` | 14–22 |
