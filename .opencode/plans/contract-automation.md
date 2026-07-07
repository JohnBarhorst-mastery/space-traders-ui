# Contract Automation Plan

_Created: 2026-07-07_
_Status: Phases 1–3 shipped_

## Motivation

Contracts are a significant, mostly-untapped revenue stream. The existing code:
- Auto-accepts profitable contracts (`evaluateContracts` every 20 ticks in growth phase)
- Auto-delivers cargo when a ship happens to have contract-matching goods
- **NEVER calls `POST /fulfill`** — `onFulfilled` credits leak
- **NEVER calls `POST /negotiate`** — pipeline stalls when contracts run out
- Ignores `onAccepted` in accept math
- Does not consider buy-to-fulfill (assumes cargo appears for free, e.g. mined)
- Never reads `terms.deadline`
- Does not persist any contract state

Additionally, the July 6 commit removed all mining/siphon logic. Every contract good must now be acquired via market purchase — the accept valuation must model this.

## Design principles (from user grill)

1. **We own the contract state.** API is consulted only on state transitions: accept, deliver, fulfill, negotiate, and (locally-detected) expire. No periodic polling.
2. **Never overstock.** Track units required / fulfilled / in-cargo / planned per term. Cap purchases at remaining need.
3. **Contract goods are protected from SELL** unless the ship cannot feasibly deliver them.
4. **Contract delivery = a trade route** injected into the existing trade route ranker (Option A). Reuses fuel-aware routing, DRIFT bootstrap, circuit mode, trade-volume batching.
5. **Any ship at a faction-present waypoint can negotiate** — probes preferred (always idle).
6. **Contracts just clear** (no rep/penalty) — `upfrontOnlyStrategy` is safe but max-1-concurrent still means we should be judicious about tying up the slot.

## Phased delivery

Each phase is independently shippable.

---

### Phase 1 — Auto-fulfill (bug fix, always on)

**Goal:** Claim `onFulfilled` credits immediately when delivery terms are met.

**Files:**
- `lib/automation/ship-state-machine/tasks/deliver-contract.ts`
- `lib/automation/fleet-orchestrator/contracts.ts` — new `sweepFulfillableContracts()`
- `lib/automation/fleet-orchestrator/index.ts` — call sweep on every tick that runs contract logic

**Behavior:**
1. In `deliver-contract.ts`, after a successful `POST /deliver` returns `isFulfilled === true`, `POST /my/contracts/{id}/fulfill`. On success, fire cache invalidation + log. On failure, log warn but still return `"complete"` (delivery succeeded, sweep will retry).
2. `sweepFulfillableContracts(ctx)`: from local contract snapshot, find contracts where `accepted && !fulfilled && terms.deliver?.every(d => d.unitsFulfilled >= d.unitsRequired)`. Fulfill each.
3. Sweep runs on every tick that reaches contract evaluation, **even when `settings.contracts.enabled === false`** — this is a bug fix, not new functionality.

**Risk:** Very low. Fulfill on an already-fulfilled contract returns a benign error.

**Definition of done:**
- `POST /fulfill` called on newly-complete deliveries and sweep-detected complete-but-unfulfilled contracts
- Cache tags `my-contracts` + `my-agent` invalidated on success
- Automation log entries with `contractId` + `onFulfilledCredits`
- Tests for both paths
- Type-check + all tests pass

---

### Phase 2 — Settings + durable state + local contract state manager

**Goal:** Establish the infrastructure for the smart contract loop. No behavior change yet.

**New settings section: `lib/settings/sections/contracts.ts`**

| Setting | Type | Default | Purpose |
|---|---|---|---|
| `enabled` | boolean | `false` | Master toggle for the whole loop (Phase 3+) |
| `autoAccept` | boolean | `true` | Automatic accept when profitable |
| `autoNegotiate` | boolean | `true` | Automatic negotiate when no contracts outstanding |
| `autoBuyToFulfill` | boolean | `true` | Inject synthetic trade routes for contract goods |
| `minMargin` | number | `0.15` | Net-profit / total-payment threshold to accept |
| `minHoursBeforeDeadline` | number | `12` | Reject contracts we can't feasibly finish in time |
| `includeFuelCostInMargin` | boolean | `true` | Subtract fuel cost from projected net profit |
| `upfrontOnlyStrategy` | boolean | `false` | Opt-in: accept contracts we won't fulfill, take `onAccepted` |
| `upfrontOnlyMinCredits` | number | `20000` | Only accept-and-walk if `onAccepted` >= this |
| `upfrontOnlyMaxDeadlineHours` | number | `24` | Only accept-and-walk when deadline is close, freeing the slot sooner |

`credits.contractProfitMultiplier` keeps working when `contracts.enabled === false`. When enabled, the new valuation replaces it (deprecation note in comments).

**New DB tables** (`lib/db/schema.ts` + `lib/db/client.ts`):

```
contract_state
  contractId              TEXT PK
  factionSymbol           TEXT
  type                    TEXT              -- PROCUREMENT | TRANSPORT | SHUTTLE
  status                  TEXT              -- OFFERED | ACCEPTED | FULFILLED | EXPIRED | ABANDONED | REJECTED
  acceptedAt              INTEGER  nullable
  fulfilledAt             INTEGER  nullable
  expiresAt               INTEGER           -- from terms.deadline (unix ms)
  deadlineToAcceptAt      INTEGER  nullable
  onAcceptedCredits       INTEGER
  onFulfilledCredits      INTEGER
  strategy                TEXT              -- FULFILL | UPFRONT_ONLY | null
  projectedNetProfit      INTEGER  nullable
  projectedCost           INTEGER  nullable
  notes                   TEXT     nullable -- reject reason, etc.
  createdAt               INTEGER
  updatedAt               INTEGER

contract_term_state
  contractId              TEXT
  tradeSymbol             TEXT
  destinationSymbol       TEXT
  unitsRequired           INTEGER
  unitsFulfilled          INTEGER           -- last known from server
  lastSyncedAt            INTEGER
  PRIMARY KEY (contractId, tradeSymbol, destinationSymbol)
```

`unitsInCargo` and `unitsPlanned` are computed on the fly each tick from ships + open tasks — not persisted.

**New module: `lib/automation/contract-state/index.ts`**

Public API:
```ts
getContractState(contractId): ContractStateRow | null
listActiveContracts(): ContractStateRow[]                    // OFFERED | ACCEPTED
getOutstandingNeeds(): OutstandingNeed[]                     // for trade-route injection
recordAccept(contract): void                                 // OFFERED → ACCEPTED
recordDelivery(contractId, tradeSymbol, updatedContract): void
recordFulfill(contractId, updatedContract): void             // ACCEPTED → FULFILLED
recordNegotiation(contract): void                            // creates OFFERED
recordRejection(contractId, reason): void                    // creates REJECTED
recomputeInFlight(ships, openTasks): InFlightSummary         // per-tick derived state
markExpiredIfPastDeadline(now): number                       // returns count expired
canReserveUnits(contractId, tradeSymbol, requested): number  // never overstock
reconcileFromServer(contracts): void                         // startup + drift recovery
```

**Sync points:** startup reconcile, then only on accept/deliver/fulfill/negotiate responses and local deadline pass detection. No polling loop.

**No behavior change in Phase 2** — the module + tables exist and `evaluateContracts` starts writing to `contract_state`, but consumers (accept logic, trade-route injection, negotiation, SELL protection) are wired in Phase 3+.

---

### Phase 3 — Smart accept + upfront strategy ✅ shipped

**Gated behind `settings.contracts.enabled && settings.contracts.autoAccept`.**
When either toggle is off, the orchestrator does not auto-accept anything —
users can still accept manually via the UI. The legacy `shouldAcceptContract`
(which compared payment to mineable-good sell prices) was **deleted** in this
phase — mining was removed July 6, so it no longer models reality.

**Key decisions from grill (2026-07-07):**
1. **No legacy fallback.** `shouldAcceptContract` and `rankMinableGoods` are no
   longer called from `evaluateContracts`. Users who don't opt into
   `contracts.enabled` simply get zero auto-accepts (safer default given the
   legacy heuristic was known-broken).
2. **REJECTED contracts stick** until the server withdraws the offer.
   `reconcileFromServer`'s orphan prune already handles cleanup. No market-refresh
   re-eval triggers this phase — punted to future work if needed.
3. **`credit_events.ship_symbol` uses the `"CONTRACT"` sentinel** for accept
   events (no ship is attributable to a contract accept, and the column is
   NOT NULL).
4. **UPFRONT_ONLY projections:** `projectedNetProfit = onAccepted, projectedCost = 0`.

**New modules:**
- `lib/automation/contracts/acquisition.ts` — `findCheapestAcquisitionInReach(
  tradeSymbol, destinationSymbol, systemSymbol, resetDate)` iterates in-system
  marketplaces, filters to `EXPORT`/`EXCHANGE` snapshots for the good, checks
  reachability to the contract destination via `planSameSystemRoute` with a
  hypothetical fuel-full hauler (capacity 1200, CRUISE), and returns the plan
  with the lowest `unitPurchasePrice` (ties by lower fuel cost, then lex
  waypoint symbol). Returns `null` if no viable path exists.
- `lib/automation/contracts/valuation.ts` — `evaluateContract(contract, ctx,
  systemSymbol): AcceptDecision`. Pure function. Implements the decision tree
  below.

**Decision tree:**
```
if !deliverTerms: REJECT
for each term:
  plan = findCheapestAcquisitionInReach(...)
  if !plan: acquisitionFailure = true; break

if acquisitionFailure:
  if upfrontOnlyStrategy && onAccepted >= upfrontOnlyMinCredits
     && hoursRemaining <= upfrontOnlyMaxDeadlineHours:
    return ACCEPT_UPFRONT_ONLY
  return REJECT("no known acquisition path for <good>")

if hoursRemaining < minHoursBeforeDeadline: REJECT("insufficient time to fulfill")

totalCost = Σ unitsRequired × unitPurchasePrice
          + (includeFuelCostInMargin ? Σ fuelCost : 0)
netProfit = (onAccepted + onFulfilled) − totalCost
margin    = netProfit / totalPayment

if netProfit < 0: REJECT("negative net profit")
if margin < minMargin: REJECT("margin below threshold")

return ACCEPT_FOR_FULFILL { projectedNetProfit, projectedCost, acquisitionPlans }
```

**Wire-up in `evaluateContracts`:**
- Gate: `if (!shouldRunAutoAccept(ctx)) return;` (checks `enabled && autoAccept`)
- Fetch `listContractsByStatus(["REJECTED"])` → skip those ids via
  `filterEvaluableOffered`
- Call `evaluateContract` per offer
- `REJECT` → `recordRejection({ contract, reason })`
- `ACCEPT_FOR_FULFILL` → POST accept, then `recordAccept({ strategy: "FULFILL",
  projectedNetProfit, projectedCost })`
- `ACCEPT_UPFRONT_ONLY` → POST accept, then `recordAccept({ strategy:
  "UPFRONT_ONLY", projectedNetProfit: onAccepted, projectedCost: 0 })`
- On successful accept: `recordCreditEvent({ eventType: "CONTRACT",
  shipSymbol: "CONTRACT", creditDelta: onAccepted, creditsAfter:
  acceptData.data.agent.credits })`

**Cross-system acquisition** deferred (see plan doc §Open follow-ups).

---

### Phase 4 — Contract-aware trade routes + SELL protection

**Gated behind `settings.contracts.enabled && settings.contracts.autoBuyToFulfill`.**

#### Synthetic contract routes in `trade-route-policy.ts`

For each `OutstandingNeed` from `contractState.getOutstandingNeeds()` (skipped for UPFRONT_ONLY strategy contracts):
- Treat `destinationSymbol` as a marketplace whose SELL price for `tradeSymbol` is `contract.terms.payment.onFulfilled / totalUnitsRequired`
- Cap sellable quantity at `contractState.canReserveUnits(contractId, tradeSymbol, cargoCapacity)`
- Score against normal buy sources at other markets, same net-profit math as any other route

**Cargo reservation:** When a trader is assigned a contract-fulfilling route, `unitsPlanned` for that term is incremented for the ship's cargo commitment. On task completion/failure, decrement. Prevents overlapping ships planning to buy the same units.

**Feasibility check:** Existing `route-planner.ts` fuel check applies. If a ship can't reach `destinationSymbol` at max fuel + refuel stops, that route isn't offered to it.

#### SELL protection in `sell-policy.ts`

Existing decision: `decideSellStep` filters cargo by `tradeSymbols` (already a subset).

**New pre-filter:** `filterContractProtectedSymbols(ship, tradeSymbols, contractState)`:
```
for each candidate symbol s in tradeSymbols:
  needs = contractState.getOutstandingNeeds().filter(n => n.tradeSymbol === s)
  for each need:
    if isReachableForShip(ship, need.destinationSymbol) with current fuel + 1 refuel:
      protect s (remove from tradeSymbols)
      break
```

- Unreachable-for-this-ship goods aren't protected — sell them (better than holding forever)
- Reachable-and-needed goods stay in cargo, get picked up by DELIVER_CONTRACT next tick via `assignIdleShips:500-517`
- Compatible with the new trade-volume batching (SELL just sees a smaller candidate set)

**Existing DELIVER_CONTRACT path (already implemented, gets Phase 1 fulfill call):** No further changes needed.

---

### Phase 5 — Auto-negotiate

**Gated behind `settings.contracts.enabled && settings.contracts.autoNegotiate`.**

**Trigger (all must hold):**
1. Zero rows in `contract_state` with `status IN ('OFFERED', 'ACCEPTED')`
2. No pending negotiate backoff for any faction
3. At least one automated ship is at a waypoint with `waypoint.faction != null`

**Ship priority (any qualifying ship):**
1. A stationed probe at a faction-present waypoint (probes are always idle — preferred)
2. Any idle non-probe ship at a faction-present waypoint
3. If nothing qualifies: skip tick, retry next cycle. Do NOT dispatch a ship just to negotiate.

**Faction preference:** If multiple qualifying ships at different factions, prefer `agent.startingFaction`. Otherwise take the first qualifying ship.

**Implementation:**
- New `lib/automation/contracts/negotiate.ts` with `tryNegotiateContract(ctx, ships)`
- Helper `getShipsAtFactionWaypoints(ships, waypointCache): Ship[]`
- On success: `contractState.recordNegotiation(contract)` → OFFERED, immediate `evaluateContracts` re-run
- On failure: in-memory `Map<factionSymbol, retryAfterTs>` with 60s backoff
- Wired into `evaluateContracts` AFTER accept sweep, only when local state has 0 active contracts

---

### Phase 6 — Observability (rolled in alongside Phase 2+)

- Wire `credit_events` writes for `CONTRACT_ACCEPTED`, `CONTRACT_DELIVERED`, `CONTRACT_FULFILLED`, `CONTRACT_EXPIRED` (`credit_events.eventType` already lists `CONTRACT` in docstring — currently never written)
- Structured automation logger entries at accept/deliver/fulfill/negotiate with `contractId` + credit amounts
- Dashboard widget: defer until Phase 5 ships

---

## Rollout sequencing

| Order | Phase | Depends on | Rollout |
|---|---|---|---|
| 1 | Auto-fulfill + sweep | — | ✅ Shipped (always-on bug fix) |
| 2 | Settings + DB + state manager scaffolding | 1 | ✅ Shipped (`enabled: false` default) |
| 3 | Smart accept & valuation | 2 | ✅ Shipped (opt-in via `enabled` toggle) |
| 4 | Contract-aware routes + SELL protection | 3 | Standalone PR |
| 5 | Auto-negotiate | 2 (can ship before 3-4) | Standalone PR |
| 6 | Observability | 2 | Bundled per phase (CONTRACT accept event shipped with Phase 3) |

---

## Testing strategy per phase

- Unit tests for pure valuation logic (mock market snapshots + contracts)
- Unit tests for state manager transitions (accept → deliver → fulfill → recompute)
- Integration tests for deliver-then-fulfill flow with mocked API responses
- Full `yarn test` suite green before each PR merges

---

## Key files touched (planning summary)

**New:**
- `.opencode/plans/contract-automation.md` (this doc)
- `lib/settings/sections/contracts.ts`
- `lib/db/contracts.ts` (+ schema entries in `lib/db/schema.ts`, `lib/db/client.ts`)
- `lib/automation/contract-state/index.ts`
- `lib/automation/contracts/valuation.ts`
- `lib/automation/contracts/acquisition.ts`
- `lib/automation/contracts/negotiate.ts`
- Test files mirroring the above

**Modified:**
- `lib/automation/ship-state-machine/tasks/deliver-contract.ts` (Phase 1)
- `lib/automation/fleet-orchestrator/contracts.ts` (all phases)
- `lib/automation/fleet-orchestrator/index.ts` (evaluateContracts scheduling)
- `lib/automation/tasks/trade-route-policy.ts` (Phase 4)
- `lib/automation/tasks/sell-policy.ts` (Phase 4 SELL protection)
- `lib/automation/trade-valuation.ts` (Phase 3 — retain until superseded)
- `lib/settings/index.ts` + settings UI (Phase 2)

---

## Open follow-ups (not blocking Phase 1)

- **Fulfill destination = faction waypoint?** User asserted "only faction areas can accept contract goods." Verify empirically during Phase 4 implementation before hard-coding that constraint into feasibility checks.
- **Cross-system acquisition** via jump gate deferred until Phase 3 lands and we have data on how often single-system fails.
- **Contract analytics dashboard** deferred to post-Phase 5.

## Compatibility notes

- July 6 commit removed all mining. `MINEABLE_GOODS` and `rankMinableGoods` in
  `lib/automation/trade-valuation.ts` are now effectively obsolete for contract acceptance,
  since every good must be market-purchased. Phase 3's new valuation replaces this path.
- Trade-volume batching in SELL (2026-07-07 fix) is compatible with SELL protection —
  protection filters upstream in the policy layer.
- The `getOutstandingContractDemandByDestinationWaypoint` helper in
  `lib/automation/ship-state-machine/shared/contracts.ts` became dead code after the mining
  removal. Keep for reference; Phase 4 route injection will use the state manager instead.
