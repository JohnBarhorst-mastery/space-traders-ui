# Improvement Plan — Fleet Automation v2

> Created: 2026-06-05  
> Status: Phase 4 in progress — Revenue tab complete

## Goal

Maximize credits over the course of a weekly reset cycle by automating a growing fleet of ships across multiple revenue streams. Key constraints: SpaceTraders API rate limit (2 req/sec), single-player token, server-side automation loop running inside Next.js process.

---

## Design Principles

- **Configurable over hardcoded** — all tunable thresholds live in `lib/automation/fleet-config.ts`
- **Flexible over rigid** — early game is uncertain (new reset, unknown shipyard, unknown contract); the system adapts to actual game state rather than assuming a fixed scenario
- **Extensible** — new task types, roles, and phases added without refactoring existing logic
- **Observable** — game phase and per-ship status visible in the dashboard

---

## Game Phase Model

The orchestrator derives the current phase each tick from live fleet state:

```ts
type GamePhase = "BOOTSTRAP" | "GROWTH" | "MATURE";

function detectPhase(ships): GamePhase {
  const dedicatedMiners = ships with role MINER (not command frigate);
  if (dedicatedMiners < FLEET_CONFIG.haulerTransitionAt) return "BOOTSTRAP";
  if (ships.length < FLEET_CONFIG.maturePhaseAt)         return "GROWTH";
  return "MATURE";
}
```

Phase is re-derived every tick — no stored state. Fleet changes take effect automatically.

---

## Configuration (`lib/automation/fleet-config.ts`)

Single source of truth for all automation parameters. Adjust between resets without touching orchestrator logic.

Key fields:
- `purchasePriority: ShipType[]` — ordered list of ships to buy (repeat entries = buy multiples)
- `haulerTransitionAt: number` — dedicated miners needed before command frigate becomes HAULER
- `maturePhaseAt: number` — ship count threshold for MATURE phase
- `fuelLowThreshold` / `conditionLowThreshold` — maintenance preempt thresholds
- `marketFreshnessMs` — SCAN_MARKET probe skips waypoints refreshed within this window
- `contractProfitMultiplier` — minimum payout multiplier over free-market value to accept
- `minerHandoffThreshold` — cargo fraction at which miner signals hauler for pickup

---

## Implementation Phases

### Phase 0 — Foundation (3 parallel agents, no blockers)

**0-A: Type additions + fleet-config** ✅ DONE
- Add `SIPHON | HAUL | SURVEY | SCAN_MARKET` to `FleetTaskType`
- Add `SIPHONER | SCOUT` to `ShipRole`
- Add metadata interfaces: `SiphonTaskMeta`, `SurveyTaskMeta`, `ScanMarketTaskMeta`, `HaulTaskMeta`
- Update `MineTaskMeta` with `haulerSymbol?` and `waitingForHauler?`
- Create `lib/automation/fleet-config.ts`
- Files: `lib/automation/types.ts` (new), `lib/automation/fleet-config.ts`

**0-B: Remove legacy browser automation** ✅ DONE
- Strip auto-extract `useEffect` loop and all related state from `NavControls.tsx`
- Keep: manual orbit/dock/navigate/extract/siphon/survey/sell/deliver controls
- Keep: `acceptedContracts` prop and `ContractDeliverSection` (manual delivery)
- Remove: `AutoExtractPanel`, `buildDropdownOptions`, `relativeMinutes`, all auto-extract useEffects, `runExtraction`, `handleStartJob`, `handleStopJob`, `activeJob`/`activeJobContract`/`surveys` props
- File: `components/ships/NavControls.tsx`, `components/ships/ShipDetail.tsx`

**0-C: Vitest test infrastructure** ✅ DONE
- Installed vitest + @vitest/coverage-v8
- `vitest.config.ts` with `@/*` alias, node env, server-only mock, .opencode excluded
- `__mocks__/server-only.ts` stub
- Tests: `__tests__/lib/nav-estimates.test.ts` (15 tests), `__tests__/lib/ship-capabilities.test.ts` (27 tests), `__tests__/lib/automation/trade-valuation.test.ts` (9 tests)
- All 51 tests passing; `npm test` script added

---

### Phase 1 — Core improvements ✅ COMPLETE

**1-A** ✅ `nextTickAt INTEGER` in `ship_roles` + orchestrator skip logic (schema.ts, fleet.ts, fleet-orchestrator.ts)
**1-B** ✅ Fleet pagination — loop pages until `allShips.length >= meta.total` (automation-loop.ts)
**1-C** ✅ Passive market refresh after sell + `recordCreditEvent` in tickSell (ship-state-machine.ts)
**1-D** ✅ `tickSiphon()` + `hasGasSiphon/hasGasProcessor/hasSurveyor` predicates (ship-state-machine.ts, ship-capabilities.ts)
**1-E** ✅ `tickSurvey()` + orchestrator SURVEY assignment for ships with surveyor mount (ship-state-machine.ts, fleet-orchestrator.ts)
**1-F** ✅ `credit_events` table + `recordCreditEvent/getCreditHistory` (schema.ts, fleet.ts)

---

### Phase 2 — Bootstrap phase ✅ COMPLETE

The orchestrator's main entry point (`tick()`) detects game phase and dispatches to:
- `bootstrapTick()` in BOOTSTRAP phase
- `growthTick()` in GROWTH phase (existing logic, enhanced)
- `matureTick()` in MATURE phase (future)

**Bootstrap tick sequence:**
1. Contract check — fetch and accept best offered contract immediately (not every 20 ticks). Only accept if `canMineContractGoods()` AND `shouldAcceptContract()`.
2. Probe assignment — find probe ship with no task → assign SCAN_MARKET task (all marketplaces in starting system, loop)
3. Maintenance check — same as normal (fuel/condition preempt)
4. Tick all ships with active tasks
5. Command frigate assignment — `decideBootstrapFrigateRole()` returns one of: `DELIVER | SELL | PURCHASE | MINE_CONTRACT | MINE_FREE`
6. Assign MINE to newly purchased miners with no task
7. Phase transition — if `dedicatedMiners >= FLEET_CONFIG.haulerTransitionAt`, transition frigate to HAULER and next tick runs `growthTick()`

**SCAN_MARKET task (tickScanMarket):**
- Find next stale market in rotation (stale = `Date.now() - lastSnapshot.savedAt > marketFreshnessMs`)
- If all markets fresh: set `nextTickAt` to earliest refresh time, return "continue" (probe idles efficiently)
- Navigate → dock → GET /market (save snapshot) → orbit → advance rotation index → "continue"

**PURCHASE task:**
- New task type, priority 8 (between REPAIR=5 and REFUEL=10)
- Metadata: `{ targetShipyard, shipType }`
- Navigate to shipyard → dock → POST /my/ships → "complete"
- On complete: orchestrator creates next purchase task if fleet still below target, or resumes prior role

Completed implementation:
- ✅ Added `SCAN_MARKET` and `PURCHASE` task types in `types.ts`
- ✅ Added `SCOUT` role and dashboard role styling in `FleetAutomationPanel.tsx`
- ✅ Added `ScanMarketTaskMeta` and `PurchaseTaskMeta` metadata interfaces
- ✅ Added `tickScanMarket()` state-machine handler with market freshness scheduling via `nextTickAt`
- ✅ Added `tickPurchase()` state-machine handler with shipyard navigation + purchase flow
- ✅ Added `updateFleetTaskMetadata()` in `fleet.ts` for rotating SCAN_MARKET task state
- ✅ Added `getMarketSnapshotAge()` in `market.ts` to drive freshness decisions
- ✅ Added phase detection (`BOOTSTRAP`/`GROWTH`/`MATURE`) and `bootstrapTick()` / `growthTick()` dispatch in orchestrator
- ✅ Added bootstrap scout assignment (`assignScanMarketToScouts`) and purchase trigger (`tryPurchaseNextShip`)

Validation:
- ✅ `npx tsc --noEmit` passes
- ✅ `npm test` passes (59 tests)

Files: `lib/automation/types.ts`, `lib/automation/fleet-orchestrator.ts`, `lib/automation/ship-state-machine.ts`, `lib/db/fleet.ts`, `lib/db/market.ts`, `components/dashboard/FleetAutomationPanel.tsx`

---

### Phase 3 — Hauler-miner pipeline ✅ COMPLETE

Activates when GROWTH phase detected and command frigate transitions to HAULER.

**MINE task changes:**
- When `meta.haulerSymbol` set and cargo >= `minerHandoffThreshold`: set `meta.waitingForHauler = true`, return "continue"
- Miner stays orbiting at asteroid, does NOT navigate to sell

**HAUL task (tickHaul):**
- Navigate to `miningWaypoint` → orbit
- Each tick: find assigned miners at same waypoint where `meta.waitingForHauler == true`
- Transfer their cargo via POST /transfer
- Clear miner's `waitingForHauler` flag after transfer
- When hauler cargo >= 80% OR no full miners: navigate to `sellMarket` → dock → sell → return to `miningWaypoint`

**Fleet coordination:**
- `getMinersAtWaypoint(waypointSymbol)` — returns ship_roles rows for miners at given waypoint
- Orchestrator groups miners by waypoint, assigns one hauler per group

Files: `lib/automation/types.ts`, `lib/automation/ship-state-machine.ts`, `lib/automation/fleet-orchestrator.ts`, `lib/db/fleet.ts`

Completed implementation:
- ✅ Added `HAUL` task type and `HaulTaskMeta` to `types.ts`
- ✅ Extended `MineTaskMeta` with `haulerSymbol` and `waitingForHauler`
- ✅ Miner handoff mode in `tickMine()`
  - If miner is assigned a hauler and cargo crosses `MINER_HANDOFF_THRESHOLD`, task metadata sets `waitingForHauler=true`
  - Miner stays orbiting and no longer transitions to SELL while waiting
- ✅ Added `tickHaul()` state-machine handler
  - Navigates between `miningWaypoint` and `sellMarket`
  - Pulls cargo from waiting miners via `/my/ships/{shipSymbol}/transfer`
  - Clears miner `waitingForHauler` flag after transfer
  - Sells hauled cargo at market and records credit events
- ✅ Added orchestrator coordination pass `coordinateHaulers()` in growth phase
  - Groups active miners by mining waypoint
  - Assigns idle HAULER ships one HAUL task per group
  - Links miners to assigned hauler by updating MINE metadata
- ✅ Added DB helper `getMinersAtWaypoint()` in `fleet.ts` for hauler lookup
- ✅ Dashboard task description support for HAUL tasks

Validation:
- ✅ `npx tsc --noEmit` passes
- ✅ `npm test` passes (59 tests)

---

### Phase 4 — Advanced (post-GROWTH, after fleet established)

- **On-ship refining** — detect `MODULE_ORE_REFINERY_I`, add REFINE step before SELL (100 raw → 10 processed)
- **Profit tracking dashboard** — Revenue tab: credits/hour per ship, total earned, chart
- **Construction site supply** — SUPPLY_CONSTRUCTION task type, `evaluateConstruction()` orchestrator phase
- **Cross-system operations** — warp/jump-aware routing in automation (currently same-system only)

Progress:
- ✅ Fleet UI moved to a unified live feed (`/api/fleet/live`)
  - Single payload now includes both live ship nav state and automation state
  - Removed split-brain display between automation polling and static ship cards
  - Fleet tab now renders a `FleetLivePanel` sourced from the same live poll stream
- ✅ Idle-ship remediation pass (assignment + diagnostics)
  - Added orchestrator waypoint-cache prewarm per automated system at tick start
  - Expanded HAUL candidate selection to include idle automated ships with no mining laser and cargo capacity
  - Added `automationIdleReason` in `/api/fleet/live` for actionable idle states (sleeping, cache wait, no sell market, no cargo capacity, waiting miners)
  - Rendered idle reason in `FleetLivePanel` when no task is assigned
 - ✅ Unsellable cargo fallback with contract-safe guard
   - Added `JETTISON` task type + metadata and state-machine handler
   - Orchestrator now assigns `DELIVER_CONTRACT` first for held goods with outstanding accepted contract terms
   - If no known sell market exists, orchestrator assigns `JETTISON` for non-contract, non-fuel goods
   - Contract goods are explicitly protected from jettison and routed to delivery tasks
   - Added edge-case fallback: when contract cargo has no deliverable destination in the ship's current system, assign `JETTISON` instead of leaving ship idle
 - ✅ Idle minimization + telemetry
   - Added persistent idle tracking fields on `ship_roles`: `idle_ticks`, `idle_reason`, `idle_since`
   - Added DB helpers to bump/clear idle streak state per ship
   - Orchestrator now tracks idle reason codes and increments idle ticks when no task can be assigned
   - Added idle escalation thresholds in config (`IDLE_ESCALATE_TICKS`, `IDLE_ESCALATE_TICKS_SPECIALIZED`)
   - On idle escalation, ships are force-assigned fallback `SCAN_MARKET` work when possible
   - Exposed idle telemetry via `/api/fleet/live` and rendered idle tick count in `FleetLivePanel`
 - ✅ Reliability hardening + stuck sell mitigation
   - Added idempotent loop guard (`ensureAutomationLoopRunning`) and loop-running state in `automation-loop.ts`
   - Instrumentation now starts loop only when env is valid (`AUTOMATION_ENABLED=true` + token)
   - `/api/automation/status` and `/api/fleet/live` now self-heal by auto-starting the loop when eligible and not running
    - SELL handling now treats transient rate limits as retry (`continue`) instead of task failure
    - SELL handling now jettisons item as fallback on non-sellable market errors to avoid endless fail/reassign loops
 - ✅ Reachability-aware selling + bounded failure telemetry
   - SELL assignment now prefers reachable sell markets (fuel-aware) instead of price-only targets
   - When known sell markets are currently unreachable, orchestrator assigns REFUEL recovery when possible
   - Added per-ship task failure telemetry (`last_failure_*`, `failure_count`, `failure_backoff_until`) with exponential backoff
   - Added retention TTL (`TASK_FAILURE_TTL_MS`) so failure metadata self-cleans and does not grow indefinitely in local/Docker runs
   - Fleet live/status APIs now expose failure/backoff details for UI diagnosis
   - SELL/REFUEL state-machine failures now return structured reasons for better orchestrator logging and UI visibility
 - ✅ Runtime-safe cache invalidation for automation contexts
   - Added `safeRevalidateTag()` wrapper to avoid daemon crashes when Next static generation store is unavailable
   - Replaced direct `revalidateTag()` usage in automation/actions paths that can execute outside request/cache contexts
   - Behavior is now best-effort: cache tags update when available, otherwise we skip with a one-time warning
 - ✅ Miner/hauler low-fuel behavior refinement
   - Added dedicated-hauler classification that includes explicit HAULER role or threshold-based non-miner ships
   - Full miners now classify cargo by self-sell / hauler-keep / jettison:
     - Known but unreachable-by-miner goods are treated as unsellable unless a dedicated hauler path exists
     - If no miner/hauler sell path exists, miner jettisons those goods before leaving post
   - Added miner hold task for hauler pickup (`MINE` with `waitingForHauler=true`) so miners can stay on station
   - MINE assignment now filters unreachable targets by max-fuel feasibility and refuels before mining when target is feasible only after refuel
   - `tickMine()` now returns structured navigate failure reasons for better failure/backoff diagnostics
 - ✅ Refuel-loop stopgap for permanently unreachable sell markets
   - SELL assignment now distinguishes between:
     - known market reachable after refuel (keeps REFUEL recovery), and
     - known market unreachable even at max fuel capacity (forces JETTISON instead of refuel loop)
 - ✅ Event-driven contract snapshot refresh (reduced per-tick fetches)
   - Added orchestrator in-memory contract snapshot cache with 30-minute TTL safety backstop
   - Contract reads now use cached snapshot (`getContractsSnapshot`) instead of GET /my/contracts on each assignment pass
   - Cache is marked dirty on successful contract-affecting automation events (accept, deliver)
   - Startup/first use still fetches contracts once, then reuses snapshot until events or TTL
 - ✅ Fuel-starved travel mode strategy + maintenance loop hardening
    - REFUEL task now attempts DRIFT mode when current flight mode fuel cost cannot reach target waypoint
    - REFUEL task restores CRUISE mode after successful refuel
    - REFUEL orbit/navigate/dock failures now return structured reasons for better streak aggregation
    - Maintenance refuel assignment now prefers reachable fuel sources (or local cargo-fuel refuel fallback)
    - Removed premature failure-streak clearing on maintenance task assignment so repeated failures accumulate correctly
 - ✅ Reachability intelligence tests added
   - Added `__tests__/lib/automation/market-intelligence.test.ts`
   - Covers best reachable sell market ranking, known-market fuel requirements, and reachable fuel-source selection
   - Validation: `npx tsc --noEmit` and `npm test` both passing (65 tests)
- ✅ On-ship refining pass implemented
  - Added `hasOreRefinery()` capability predicate
  - Added refine-before-sell behavior in `tickSell()`
  - Added refine-before-sell behavior in `tickHaul()`
  - Added ore->refined recipe mapping for refinery-capable ships
- ✅ Refinery capability tests added (`ship-capabilities.test.ts`)
- ✅ Profit tracking dashboard (Revenue tab) implemented
  - Added `Revenue` dashboard tab and panel wiring
  - Added `RevenueData` server component using `credit_events` ledger
  - Added aggregate stats (net credits, credits/hour, income, expenses)
  - Added per-ship credits/hour ranking
  - Added recent credit event table
  - Added `getAllCreditEvents(resetDate)` helper in `lib/db/fleet.ts`

---

## Parallel Agent Map

```
Phase 0 (no blockers):
  [0-A types + fleet-config] [0-B remove browser loop] [0-C vitest]
           │
Phase 1 (unblocked after 0-A):
  [1-A cooldown] [1-B pagination] [1-C market refresh]
  [1-D siphon]   [1-E survey]    [1-F profit DB schema]
           │
Phase 2 (unblocked after 0+1):
  [2-A bootstrap + scan_market + purchase task]
           │
Phase 3 (unblocked after 2):
  [3-A haul task + tickHaul] [3-B mine hauler-mode]
           │
Phase 4:
  [on-ship refining] [profit dashboard] [construction] [cross-system]
```

---

## Key Files Reference

| File | Purpose |
|---|---|
| `lib/automation/fleet-config.ts` | All tunable parameters — edit between resets |
| `lib/automation/types.ts` | Task types, roles, metadata interfaces |
| `lib/automation/fleet-orchestrator.ts` | Phase dispatch, assignment logic |
| `lib/automation/ship-state-machine.ts` | Per-ship tick handlers (one per task type) |
| `lib/automation/market-intelligence.ts` | Market queries for decision-making |
| `lib/automation/trade-valuation.ts` | Goods ranking, contract profit check |
| `lib/automation/daemon-state.ts` | Loop status (active/paused/error) |
| `lib/automation/automation-loop.ts` | Main while-loop, ship fetch, orchestrator dispatch |
| `lib/db/fleet.ts` | SQLite CRUD for fleet_tasks + ship_roles |
| `lib/db/schema.ts` | Drizzle table definitions |

---

## Session Progress

- [x] Comprehensive gap analysis completed
- [x] Plan documented
- [ ] Phase 0-A: types + fleet-config
- [ ] Phase 0-B: remove browser loop
- [ ] Phase 0-C: vitest setup
- [ ] Phase 1 (6 workstreams)
- [ ] Phase 2: bootstrap
- [ ] Phase 3: hauler-miner pipeline
- [ ] Phase 4: advanced features
