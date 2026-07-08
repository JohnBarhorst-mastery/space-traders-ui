# Unified Route Planner
_Last updated: 2026-07-08_

## Vision

One canonical `RoutePlanner` service, backed by Dijkstra over a
`(waypoint, fuelLevel)` state space. Used by trade rank/exec, circuit
planning, refueling, mid-transit reroutes, and UI. DRIFT becomes an edge
with a heavy time penalty — never an explicit fallback branch. Fuel sources
carry a certainty tier so partial data doesn't cripple planning.

Scope for this rework: **same-system routing only.** Cross-system (jump +
warp) reuses `lib/routing.ts` as-is for UI; a follow-up plan will absorb it
into the unified planner.

## Motivation

Recurring DRIFT problem: TRADE ships end up in DRIFT even with full tanks
and millions of credits. Investigation exposed **five parallel systems**
that reason about routing/fuel independently, each with a slightly different
mental model of "reachable" and "fuel source":

- `lib/routing.ts` — Dijkstra, used only by UI actions
- `lib/automation/navigation/route-planner.ts` — greedy tier-1/2/3/3b/4
- `lib/automation/navigation/route-policy.ts` — per-tick state machine
- `lib/automation/tasks/refuel-policy.ts` — "DRIFT if fuel < CRUISE-to-target"
- `lib/automation/tasks/trade-route-policy.ts` — `canShipCompleteRoundTrip`
- `lib/automation/tasks/circuit-planner.ts` — inline fuel-budget bookkeeping
- Reachability shortcuts in `market-intelligence.ts`

Root problems traced:
1. `getFuelSourcesInSystem` requires a post-reset FUEL EXPORT/EXCHANGE
   snapshot — sparse fuel-source list forces tier-4 DRIFT even at full tank.
2. `rankTradeRoutes` / `planTradingCircuit` compute fuel with
   `ship.nav.flightMode`. A ship stuck in DRIFT gets 1-unit-per-leg
   estimates, routes get accepted based on unreality, execution DRIFTs.
3. `canShipCompleteRoundTrip` doesn't consult the multi-hop planner.
4. REFUEL task bypasses the planner entirely and DRIFTs.
5. Mid-transit sell reroute has no fuel-reachability gate.

## Core design decisions (from grill)

- **One planner, tiered fuel-source trust.** `CONFIRMED` (FUEL_STATION or
  fresh FUEL EXPORT/EXCHANGE snapshot), `PLAUSIBLE` (MARKETPLACE trait, no
  fresh snapshot), `UNKNOWN` (untraited/unprobed).
- **DRIFT gated by cost penalty.** DRIFT edge time gets a large additive
  penalty (starting proposal: +3600s). Dijkstra naturally prefers CRUISE/BURN
  via any refuel chain. Setting: `routing.driftPenaltySeconds`.
- **Roll out planner first, migrate callers incrementally.** Feature-flag
  the planner; migrate one system at a time; delete replaced code as each
  migration lands.
- **Raw fuel units in state, memoized.** Cache keys:
  `(originSymbol, destSymbol, systemGraphHash, capacity, currentFuel, modeMask, driftPenaltyBucket)`.
- **Same-system only for now.** Cross-system stays in `lib/routing.ts`
  behind the current UI paths.

## Public API

```
lib/automation/routing/
  index.ts                 ← barrel: planRoute, evaluateRoundTrip, refuelPlan
  types.ts                 ← SystemGraph, ShipRoutingProfile, RouteRequest, Route, RouteLeg
  system-graph.ts          ← buildSystemGraph(systemSymbol, resetDate) → SystemGraph
  fuel-sources.ts          ← classifyFuelSources(waypoints, resetDate) → Map<Symbol, Tier>
  dijkstra.ts              ← core solver (state: (wp, fuel))
  edges.ts                 ← generateEdges(from, to, capacity, modeMask) → Edge[]
  cost-model.ts            ← time = travelSeconds + driftPenalty + plausiblePenalty
  cache.ts                 ← LRU memoization
  planner.ts               ← planRoute(request): Route | Blocked
  round-trip.ts            ← evaluateRoundTrip(request): RoundTripAssessment
  refuel.ts                ← refuelPlan(ship, systemGraph): Route (thin wrapper)
```

### Types

```ts
type FuelSourceTier = "CONFIRMED" | "PLAUSIBLE" | "UNKNOWN";

interface SystemGraph {
  systemSymbol: string;
  resetDate: Date;
  waypoints: ReadonlyMap<string, Waypoint>;
  fuelSources: ReadonlyMap<string, FuelSourceTier>;
  hash: string;
}

interface ShipRoutingProfile {
  originSymbol: string;
  fuelCurrent: number;
  fuelCapacity: number;
  engineSpeed: number;
  allowedModes: readonly FlightMode[];
}

interface RouteRequest {
  ship: ShipRoutingProfile;
  destinationSymbol: string;
  graph: SystemGraph;
  driftPenaltySeconds?: number;
  plausibleFuelCostMultiplier?: number;
  allowStranded?: boolean;
}

type Route =
  | { kind: "ROUTE"; legs: RouteLeg[]; totalSeconds: number; totalFuel: number;
      dominantMode: FlightMode; usedDriftLegs: number; }
  | { kind: "BLOCKED"; reason: string };

interface RouteLeg {
  fromSymbol: string;
  toSymbol: string;
  legType: "NAVIGATE" | "REFUEL_STOP";
  flightMode: FlightMode;
  fuelCost: number;
  travelSeconds: number;
  fuelSourceTier?: FuelSourceTier;
}

interface RoundTripAssessment {
  outbound: Route;
  ret: Route;
  totalSeconds: number;
  totalFuelCredits: number;
  viable: boolean;
  usedDriftLegs: number;
}
```

### Cost model

For each edge `(from, to, mode)`:

```
travelSeconds    = calcTravelTime(distance, mode, engineSpeed)
driftPenalty     = mode === "DRIFT" ? request.driftPenaltySeconds : 0
plausiblePenalty = fuelSourceAt(to) === "PLAUSIBLE"
  ? travelSeconds × (plausibleFuelCostMultiplier - 1)
  : 0
edgeCost = travelSeconds + driftPenalty + plausiblePenalty
```

Fuel level after edge: `fuel - fuelCost`, reset to `capacity` if `to` is
in `fuelSources` (any tier).

State expansion: only push successor state if
`(fuel - fuelCost) >= 0` OR `mode === "DRIFT"` and fuel ≥ 1.

## Phases

### Phase 0 — Diagnostics (ship immediately)
- `logger.warn("route-planner tier-4 DRIFT fallback", { … })` in
  `route-planner.ts` tier 4.
- On-demand `logger.info("system fuel-source inventory", { … })` per system.
- Baseline metric: % of TRADE task legs using DRIFT per orchestrator tick.

### Phase 1 — Build the unified planner (feature-flagged)
- `lib/automation/routing/` with the file layout above.
- Port `dijkstraInSystem` from `lib/routing.ts`, refactored to new types.
- Three-tier fuel-source classifier.
- Per-mode edges; cost model with DRIFT penalty + PLAUSIBLE multiplier.
- Cache keyed by graph hash + request shape.
- `planRoute`, `evaluateRoundTrip`, `refuelPlan`.
- Unit tests: single-hop, N-hop refuel chain, unreachable, DRIFT-only,
  PLAUSIBLE-only, CONFIRMED-only, cache hits.
- Settings: `routing.driftPenaltySeconds` (3600),
  `routing.plausibleFuelCostMultiplier` (1.1),
  `routing.enableUnifiedPlanner` (false initially).
- **No behavior change yet.**

### Phase 2 — Migrate REFUEL task
- Replace `decideRefuelStep` DRIFT branch with `refuelPlan`.
- REFUEL task follows a planner `Route` (may include multi-hop stops).
- Behind `routing.enableUnifiedPlanner`. Compare Phase 0 metric before/after.

### Phase 3 — Migrate trade route acceptance
- Replace `canShipCompleteRoundTrip` with `evaluateRoundTrip`.
- `rankTradeRoutes` uses assessment's `totalFuelCredits` / `totalSeconds`.
- Stored route's `flightMode` becomes assessment's `dominantMode`.
- Circuit planner switches to per-hop `planRoute` calls.

### Phase 4 — Migrate trade per-leg travel
- `executeTaskRouteStep` calls `planRoute` instead of `planSameSystemRoute`.
- `route-policy.ts` state machine stays — just consumes new `Route` output.

### Phase 5 — Migrate remaining callers
- `getBestNetSellMarketForCargo` — planner-gated + planner fuel cost.
- Mid-transit sell reroute in `trade.ts` — same gate.
- `lib/automation/contracts/acquisition.ts` — `evaluateRoundTrip`.
- `lib/actions/routing.ts` — unified planner for same-system paths.

### Phase 6 — Delete dead code
- `lib/automation/navigation/route-planner.ts` (tiered logic).
- `decideRefuelStep` DRIFT branch (function may keep other decisions).
- `canShipCompleteRoundTrip`.
- `getFuelSourcesInSystem` in `market-intelligence.ts` (superseded).
- Any lingering duplicate `estimateFuelBetween` / `getBestFuelPrice`.

### Phase 7 — Data-availability feedback loop
- When a system has many `PLAUSIBLE` fuel sources, auto-schedule scouting.
- Log high-value intel gap when `PLAUSIBLE` beats `CONFIRMED-only` by >X%.
- Optionally bias probe/COMMAND scanning priority.

### Phase 8 — Observability & tuning
- DRIFT-leg-percentage per hour metric.
- Planner cache hit ratio.
- Mean planned seconds vs actual arrival time.
- Tune `driftPenaltySeconds` and `plausibleFuelCostMultiplier`.

## Test strategy

- Unit tests for `dijkstra.ts`: single-hop, N-hop refuel chains, mixed-mode,
  PLAUSIBLE preference, DRIFT-only when isolated, cache invalidation.
- Golden-file comparison: new planner output vs current greedy planner on
  known scenarios (must be equivalent or strictly better).
- Integration tests for `evaluateRoundTrip` covering the three current
  `canShipCompleteRoundTrip` scenarios plus refuel-en-route.
- End-to-end sim: `runFleetOrchestratorTick` fixture with mixed fuel/pos
  states — assert zero DRIFT when CONFIRMED sources make the route feasible.

## Rollback

Each migration lands behind `routing.enableUnifiedPlanner` (Phases 2–5).
Regressions flip the flag off; old and new coexist per-phase.

## Open items for later

- Cross-system planner unification (jump-gate + warp edges).
- Multi-destination search for circuit planning.
- Per-leg BURN mode (planner-native rather than whole-route substitute).
- Fuel-bucket compression if perf becomes an issue.

## Status

- [x] Phase 0: Diagnostics
- [x] Phase 1: Build unified planner (behind `routing.enableUnifiedPlanner`, default off; 24 new tests, all pass; 239/239 total)
- [x] Phase 2: Migrate REFUEL task (per-call `useUnifiedPlanner` opt-in on `executeTaskRouteStep`; adapter translates unified `Route` → `TaskRouteState`; 243/243 tests)
- [x] Phase 3: Migrate trade route acceptance (rankTradeRoutes gated on `routingSettings.enableUnifiedPlanner`; `evaluateRoundTrip` replaces `canShipCompleteRoundTrip`; routes that would DRIFT at execution are rejected at rank time; 248/248 tests)
- [x] Phase 4: Migrate trade per-leg travel (tickTrade passes `useUnifiedPlanner: ctx.settings.routing.enableUnifiedPlanner` to executeTaskRouteStep; 248/248 tests)
- [x] Phase 5: Migrate remaining callers (REPAIR, SCRAP, PURCHASE, SELL, DELIVER_CONTRACT, ACQUIRE_PRICING_DATA, ESTABLISH_SYSTEM, CONSTRUCT_JUMP_GATE → `useUnifiedPlanner` opt-in; `getBestNetSellMarketForCargo` + `findCheapestAcquisitionInReach` accept `routingSettings?`; 250/250 tests)
- [x] Phase 6: Delete dead code + close plan-vs-execute seam (2026-07-08). See coda below.
- [ ] Phase 7: Data-availability feedback loop
- [ ] Phase 8: Observability & tuning

## Phase 6 coda — delete dead code + close plan-vs-execute seam

Landed 2026-07-08 in response to a `CONSTRUCT_JUMP_GATE:NAVIGATE_TO_MARKET` bug where a ship (`JBARHORST-1`) kept firing `/navigate` calls the game server rejected as 4203 (insufficient fuel) — the planner had produced a route the ship could no longer afford at execution time.

### What Phase 6 deleted

- `lib/automation/navigation/route-planner.ts` — the legacy tiered `planSameSystemRoute` planner. Unified `planRoute` is now the only same-system planner.
- `advanceTravelToWaypoint` in `shared/navigation.ts` — dead code, no callers.
- `getFuelSourcesInSystem` in `market-intelligence.ts` — its two internal callers (`getNearestFuelSource`, `getNearestReachableFuelSource`) now thin-wrap `classifyFuelSources` and filter for CONFIRMED tier.
- `canShipCompleteRoundTrip` in `trade-route-policy.ts` — replaced by `evaluateRoundTrip` for both CRUISE and BURN feasibility gates.
- `decideRefuelStep` + `refuel-policy.ts` — the legacy REFUEL state machine. REFUEL task now goes through `executeTaskRouteStep` unconditionally.
- `estimateFuelToWaypoint` in `shared/waypoints.ts` — orphaned after the REFUEL rewrite.
- `useUnifiedPlanner` parameter on `executeTaskRouteStep` and every task that opted in. Every caller now uses the unified planner.
- `routing.enableUnifiedPlanner` setting (kill-switch flag) — removed from settings, API status endpoint, and UI. The Route Planner Settings card no longer has a master toggle.
- `TASK_MIGRATION_STATUS` in `routing/migration-status.ts` — every task type is now migrated, so the table is obsolete. Removed from the API status endpoint and the Settings UI.

### What Phase 6 added (the actual 4203 fix)

Even with unified planning everywhere, plans can go stale between PLAN_ROUTE and NAVIGATE ticks — partial refuel at an intermediate stop, snapshot lag, etc. Three reconciliation guards were added to `decideRouteStep`:

1. **Preflight affordability guard.** `TaskRouteLeg` now carries `fuelCost?: number`, propagated through the `unifiedRouteToTaskRouteState` adapter from the unified planner's per-leg `RouteLeg.fuelCost`. When `decideRouteStep` sees the current leg has `fuelCost > shipFuelCurrent`, it emits `PLAN_ROUTE` instead of `NAVIGATE`, forcing a fresh plan.
2. **Truly-stuck guard.** When `shipFuelCurrent < 1 && shipFuelCapacity > 0` at a non-target waypoint (i.e. the ship can't even DRIFT away), `decideRouteStep` emits `FAIL_BLOCKED` so the orchestrator surfaces the stuck state instead of looping on guaranteed 4203s. Solar-powered probes (`shipFuelCapacity === 0`) are exempt.
3. **Post-refuel replan.** After a REFUEL_STOP leg completes, `decideRouteStep` emits `PLAN_ROUTE` (rather than advancing to the pre-computed next leg). Cheap Dijkstra call that defends against partial-refuel scenarios where the pre-computed downstream legs assume a full tank we didn't get, and against graph updates since the original plan.

Belt-and-suspenders: `executeTaskRouteStep`'s `NAVIGATE` case logs `"navigate 4203 escaped preflight"` with structured context whenever a 4203 response makes it past the preflight guard. After Phase 6 this log line should be exceedingly rare — every occurrence signals a real gap.

### Test surface after Phase 6

248 tests pass. Legacy-planner and legacy-refuel tests deleted. New `route-policy` cases:
- Preflight fuel guard: leg unaffordable → `PLAN_ROUTE`.
- Preflight fuel guard: leg still affordable → `NAVIGATE`.
- Legacy route state (no `fuelCost`) → falls through to previous behavior.
- Zero-fuel at non-destination → `FAIL_BLOCKED`.
- Zero-capacity probe → not `FAIL_BLOCKED` (proceeds normally).
- Post-refuel behavior: full tank at REFUEL_STOP → `PLAN_ROUTE` (rather than the old `ARRIVED` advance).
