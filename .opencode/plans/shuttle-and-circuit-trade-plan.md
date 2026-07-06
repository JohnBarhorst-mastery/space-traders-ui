# Plan: SHUTTLE Early Purchase + Circuit Trade Mode

**Created:** 2026-07-05  
**Status:** Implemented — TypeScript clean, ready to test

---

## Part 1 — SHUTTLE Early Purchase (Small, Do First)

### Motivation

`SHIP_LIGHT_SHUTTLE` costs ~72,425 cr vs `SHIP_LIGHT_HAULER` at ~243,720 cr (3.36:1 ratio).
The SHUTTLE already passes `isTraderEligible` (lib/ship-capabilities.ts:263):
- cargo: 40 ≥ 40 ✓
- fuel: 300 ≥ 120 ✓
- No mining laser, no gas siphon (has `MOUNT_TURRET_I`) ✓

It is simply absent from the purchase queue. No eligibility changes needed.

**Trade-offs:**
- Cargo: 40 (half of LIGHT_HAULER's 80)
- Speed: Impulse Drive I (speed: 3) vs Ion Drive I (speed: 10) — ~3.3x slower
- Revenue per unit time per ship: ~1/6 of a LIGHT_HAULER
- But 3 SHUTTLEs for the price of 1 HAULER = ~45% equivalent — plus earlier income compounds

**Decision:** Buy 2 SHUTTLEs before the first LIGHT_HAULER to get traders on the field during BOOTSTRAP.

### Files to Change

#### 1. `lib/automation/fleet-config.ts` — PURCHASE_PRIORITY (line 22)
```ts
export const PURCHASE_PRIORITY: string[] = [
  "SHIP_MINING_DRONE",
  "SHIP_MINING_DRONE",
  "SHIP_MINING_DRONE",
  "SHIP_LIGHT_SHUTTLE",   // NEW — cheap early trader #1 (~72k)
  "SHIP_LIGHT_SHUTTLE",   // NEW — cheap early trader #2 (~72k)
  "SHIP_LIGHT_HAULER",
  "SHIP_MINING_DRONE",
  "SHIP_SURVEYOR",
  "SHIP_SIPHON_DRONE",
];
```

#### 2. `lib/settings/sections/purchase.ts` — PURCHASE_DEFAULTS (line 42)
Mirror the same change to `priority`:
```ts
{ shipType: "SHIP_LIGHT_SHUTTLE", count: 2 },  // NEW
```
Inserted after the 3 mining drones, before the LIGHT_HAULER.

#### 3. `lib/automation/fleet-orchestrator/purchase.ts` — trade-mode priority (line 711)
When trade mode is active (`traderTeamsEnabled && !minerTeamsEnabled`), update
`buildTradeModePreferredShipTypes` to prefer SHUTTLE before HAULER:
```ts
const TRADE_SHUTTLE_SHIP_TYPE = "SHIP_LIGHT_SHUTTLE";

// Priority: probe → shuttle × N → hauler
if (!probesSaturated) {
  return [TRADE_PROBE_SHIP_TYPE, TRADE_SHUTTLE_SHIP_TYPE, TRADE_HAULER_SHIP_TYPE, fallbackShipType];
}
return [TRADE_SHUTTLE_SHIP_TYPE, TRADE_HAULER_SHIP_TYPE, fallbackShipType];
```
(Only applies when `traderTeamsEnabled && !minerTeamsEnabled`.)

---

## Part 2 — Circuit Trade Mode (Significant Feature)

### Motivation

Current trade system:
- One buy market → one sell market (with optional single detour)
- Supplementals only from the primary buy market
- Ship returns empty after selling
- Works fine for small ships; wastes capacity on large ones

Target: ships (especially LIGHT_HAULER and eventual HEAVY_FREIGHTER) run **multi-stop circuits**
where they buy and sell across several markets without returning empty.

### Architecture Overview

The existing `TradeLeg[]` structure already supports arbitrary multi-stop routes:
```
Leg 0 @ Market A: BUY [iron, electronics]
Leg 1 @ Market B: SELL [iron], BUY [plastics]
Leg 2 @ Market C: SELL [electronics, plastics]
```
The `tickTrade` state machine processes legs in order and handles this correctly today.
**The only gap is planning** — nothing builds routes like this yet.

The implementation adds:
1. A new `planTradingCircuit` function that builds multi-stop `TradeLeg[]`
2. Settings to enable/configure circuit mode
3. A dispatch point in `trader-assignment.ts` to call circuit planning for eligible ships

### New File: `lib/automation/tasks/circuit-planner.ts`

Exports `planTradingCircuit(params)` → `EnrichedTradeRoute | null`.

#### Algorithm (Greedy Multi-Stop)

```
Input: ship, waypoints, snapshots, settings
Output: TradeLeg[] or null (if no viable circuit found)

1. SEED: rank all simple routes (reuse rankTradeRoutes). Take the best as the anchor.
   - This gives us: buy market A, sell market B, primary good G1

2. BUY LEG (at A):
   - primaryUnits = min(tradeVolume[G1], capacity)
   - scanForSupplementals at A → fill remaining cargo with highest-margin goods
   - Cargo state: carry(G1=N, Gx=M, ...)
   - Snapshot each good's planned sell market

3. FIRST SELL LEG (at B):
   - Sell all goods destined for B (primary + supplementals)
   - Cargo state: now partially empty
   - IF remainingCargo > threshold AND B has buy opportunities:
     → "Rebuy scan": scan B for goods that can be sold at downstream markets
     → Allocate rebuy cargo to highest-margin goods
     → This adds more sell destinations to the circuit

4. EXTEND: repeat "sell at market X, rebuy at X if profitable" for each sell stop
   - Continue as long as: (a) remaining cargo can be filled, (b) fuel budget allows,
     (c) circuit stops < maxCircuitStops
   - Track cargo state and cumulative fuel cost at every step

5. ORDER the stops: minimize total travel distance while respecting buy-before-sell
   dependencies (simple constraint: you can't sell what you haven't bought yet).
   - For small N (≤ maxCircuitStops ≈ 4-6), use nearest-neighbor with dependency check.

6. BUILD TradeLeg[] from the ordered stop sequence
   - Each stop: list all BUY and SELL actions for that waypoint

7. VALIDATE: check that total circuit profit > round-trip fuel cost with a margin buffer
   - If not profitable enough, fall back to simple route (existing system)
```

#### Cargo State Tracking

The planner simulates cargo at each point in the circuit:
```ts
type CargoState = Map<string, number>; // tradeSymbol → units held

// After buying at a stop:
state.set(symbol, (state.get(symbol) ?? 0) + units);
// After selling at a stop:
state.set(symbol, (state.get(symbol) ?? 0) - units);
// Invariant: sum of all values <= ship.cargo.capacity at all times
```

#### Buy-Before-Sell Dependency

Each good has a single "buy stop" and one or more "sell stops" in the circuit.
The leg ordering must guarantee the buy stop comes before all sell stops for that good.
For small circuits (≤ 6 stops), enumerate valid orderings subject to this constraint.

### New Settings: `lib/settings/sections/trading.ts`

```ts
interface TradingSettings {
  // ... existing fields ...

  /**
   * Enable circuit trading mode for large ships.
   * When true, ships with cargo >= circuitModeCargoThreshold will receive
   * multi-stop circuit routes instead of simple buy-sell routes.
   */
  circuitModeEnabled: boolean;

  /**
   * Minimum cargo capacity to use circuit mode.
   * Ships below this threshold use the existing simple route planning.
   * Default: 60 (covers LIGHT_HAULER at 80, but not SHUTTLE at 40).
   */
  circuitModeCargoThreshold: number;

  /**
   * Maximum number of waypoint stops in a single circuit.
   * Higher = potentially better cargo utilization but more computation.
   * Default: 4. Recommended max: 6.
   */
  maxCircuitStops: number;

  /**
   * Minimum net profit required across the full circuit (in credits) before
   * circuit mode is used. Falls back to simple routing if not met.
   * Default: 5000.
   */
  minCircuitNetProfit: number;
}

// Defaults to add:
circuitModeEnabled: false,          // opt-in
circuitModeCargoThreshold: 60,
maxCircuitStops: 4,
minCircuitNetProfit: 5_000,
```

### Modified: `lib/automation/fleet-orchestrator/trader-assignment.ts`

In `assignTradeRoutes` (line 88), dispatch to circuit planning for eligible ships:

```ts
// After resolving idleTraderShips, for each ship:
const useCircuit =
  ctx.settings.trading.circuitModeEnabled &&
  ship.cargo.capacity >= ctx.settings.trading.circuitModeCargoThreshold;

let enrichedRoute: EnrichedTradeRoute | null = null;

if (useCircuit) {
  enrichedRoute = planTradingCircuit({ ship, waypoints, resetDate, settings });
}

if (!enrichedRoute) {
  // Fall back to existing simple route
  const ranked = rankTradeRoutes({ ship, waypoints, resetDate, settings });
  if (ranked.length > 0) {
    enrichedRoute = enrichRouteWithSupplementals({ primaryRoute: ranked[0], ... });
  }
}

if (enrichedRoute) {
  // assign TRADE task as before
}
```

### Types: `lib/automation/types.ts`

**No structural changes required** — `TradeLeg[]` already supports circuits.

Optional telemetry addition to `TradeTaskMeta`:
```ts
/**
 * True when this task was planned as a multi-stop circuit.
 * Used for telemetry and debugging — does not affect execution.
 */
circuitMode?: boolean;
```

### HEAVY_FREIGHTER Compatibility

The circuit planner is capacity-agnostic. A `SHIP_HEAVY_FREIGHTER` with ~240 cargo would
naturally build longer circuits with more buy stops. The `maxCircuitStops` setting bounds
computation complexity. Consider bumping the default to 5-6 once large ships are in the fleet.

### The "Ship Never Returns Empty" Pattern

The key pattern that makes circuits organic:
```
A(buy G1, G2) → B(sell G1, buy G3) → C(sell G2, buy G4) → D(sell G3, G4) → back to A?
```
When the circuit ends, the ship goes IDLE → orchestrator immediately assigns a new circuit.
The idle gap is one tick (~5 seconds) — negligible. True "never idle" can be added later
as an enhancement by having the planner run at the end of the last leg.

---

## Implementation Order

1. **Part 1 (SHUTTLE)** — 3 file changes, can be done immediately
2. **Part 2 — Settings** — add new fields to `TradingSettings` + `TRADING_DEFAULTS`
3. **Part 2 — Core planner** — `lib/automation/tasks/circuit-planner.ts`
4. **Part 2 — Dispatch** — modify `trader-assignment.ts` to call circuit planner
5. **Part 2 — Telemetry** — optional `circuitMode` flag in types
6. **Testing** — run with `circuitModeEnabled: false` to verify no regression, then enable

---

## Open Questions / Follow-up

- What's the practical `maxCircuitStops` sweet spot? Start at 4, tune based on performance.
- Should refuel stops be incorporated into circuit planning? (Currently refuel is a preemptive task.)
- Should the circuit planner account for probe scan freshness differently (circuits may run longer, staling data mid-circuit)?
- For HEAVY_FREIGHTER: is it worth a dedicated "freighter circuit" variant with longer planning horizon?
