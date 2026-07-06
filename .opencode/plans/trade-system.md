# Trading System Plan

**Status**: COMPLETE — all implementation steps done as of 2026-07-03 exploration  
**Session started**: 2026-07-02  
**Last explored**: 2026-07-03

## Context

Mining is unprofitable. We're pivoting to a trade-first strategy. This plan covers the full
trade automation system including market sentinels (probes), route discovery, supplemental
cargo filling, and fleet integration.

---

## Implementation Status (as of 2026-07-03)

### Fully Implemented & Wired
- [x] Step 1: Data model (types.ts — ShipRole TRADER, FleetTaskType TRADE, TradeTaskMeta, etc.)
- [x] Step 2: Ship capabilities (isTraderEligible, isProbe in lib/ship-capabilities.ts)
- [x] Step 3: trade-route-policy.ts (rankTradeRoutes + enrichRouteWithSupplementals)
- [x] Step 4: market-intelligence.ts (getBestBuyMarketForGood, getBestNetSellMarketForCargo)
- [x] Step 5: TRADE task state machine (lib/automation/ship-state-machine/tasks/trade.ts)
- [x] Step 6: probe-deployment.ts (lib/automation/fleet-orchestrator/probe-deployment.ts)
- [x] Step 7: trader-assignment.ts (lib/automation/fleet-orchestrator/trader-assignment.ts)
- [x] Step 8: Orchestrator integration (index.ts + purchase.ts)
- [x] Step 9: Settings updates

### NOT YET Implemented (placeholder only)
- [ ] `fleet.maxTraderTeams` — defined in FleetSettings but never read by any automation code
- [ ] `trading.maxCapitalPerTrade` — defined in TradingSettings but never consumed anywhere
- [ ] UI description "These have no effect until trader tasks are implemented." — STALE; the trading system IS implemented

---

## Settings Toggle Analysis

### Gate 1 — `fleet.traderTeamsEnabled` (boolean, default: false)
Controls all trading entry points. When false:
- `deployProbes()` returns early (orchestrator/index.ts:863)
- `assignTradeRoutes()` returns early (orchestrator/index.ts:892)
- `buildTradeModePreferredShipTypes()` returns null (purchase.ts:646)
- `assignTradeRoutes()` returns early (trader-assignment.ts:104)

**THIS IS REAL** — the toggle is wired to actual behavior.

### Gate 2 — `trading.maxTraderShips` (number, default: 0)
Secondary guard. When <= 0:
- `assignTradeRoutes()` returns early (orchestrator/index.ts:893)
- `assignTradeRoutes()` returns early (trader-assignment.ts:105)

### Inactive placeholder settings
- `fleet.maxTraderTeams` — never referenced in automation; defined only in lib/settings/sections/fleet.ts
- `trading.maxCapitalPerTrade` — never referenced in automation; defined only in lib/settings/sections/trading.ts

### To activate trading:
```
fleet.traderTeamsEnabled = true
fleet.minerTeamsEnabled = false     (if pivoting away from mining)
fleet.siphonTeamsEnabled = false    (if pivoting away from siphoning)
trading.maxTraderShips = 3          (or however many ships you want trading)
trading.minProfitMarginPercent = 20
trading.supplementalCargoEnabled = true
trading.maxDetourRatio = 0.25
```

---

## Architecture

### New files added
| File | Purpose | Status |
|---|---|---|
| `lib/automation/tasks/trade-route-policy.ts` | `rankTradeRoutes()` + `enrichRouteWithSupplementals()` | DONE |
| `lib/automation/ship-state-machine/tasks/trade.ts` | Leg-iterator state machine handler | DONE |
| `lib/automation/fleet-orchestrator/probe-deployment.ts` | Assigns undeployed probes to uncovered markets | DONE |
| `lib/automation/fleet-orchestrator/trader-assignment.ts` | Assigns TRADE tasks to idle TRADER ships | DONE |
| `lib/db/probe-assignments.ts` | CRUD for probe sentinel assignments | DONE |

### Key modified files
| File | Change |
|---|---|
| `lib/automation/types.ts` | Added TRADER role, TRADE task type, TradeTaskMeta, TradeLeg, TradeGoodAction |
| `lib/automation/fleet-orchestrator/index.ts` | Added deployProbes + assignTradeRoutes to both bootstrapTick and growthTick |
| `lib/automation/fleet-orchestrator/purchase.ts` | Added SHIP_PROBE + LIGHT_HAULER purchase priority in trade mode |
| `lib/ship-capabilities.ts` | Added isTraderEligible() and isProbe() |
| `lib/settings/sections/trading.ts` | Added supplementalCargoEnabled, maxDetourRatio |

---

## COMMAND Ship Role in Trading

The COMMAND ship interacts with the trade system as follows:

1. Elected via `electCommandShip()` — first automated ship alphabetically, or existing COMMAND
2. In `assignIdleShips()` — the COMMAND ship is explicitly NOT assigned MINE, SIPHON, or generic
   fallback tasks (returns `NO_ASSIGNMENT` idle for those paths at lines 1125, 1195, 1219)
3. In `assignTradeRoutes()` — the COMMAND ship IS included in the idle-trader-eligible check
   (no special exclusion). `isTraderEligible()` is applied to all automated ships without
   filtering out COMMAND. If COMMAND passes the eligibility test (no mining laser, no gas siphon,
   cargo ≥ 40, fuel capacity ≥ 120 or = 0), it can be assigned a TRADE task.
4. When the COMMAND ship is assigned a HAUL task (as hauler fallback for miners), it gets
   `singleRun: true` so it does one cycle then becomes idle and can be re-evaluated for TRADE.
5. The COMMAND ship cannot receive MINE or SIPHON assignments even when idle.

---

## Known Issues / Stale UI Comments

1. **SettingsForm.tsx line 445**: Label says `"Enable Trader Teams (future)"` — the label is misleading
   because the toggle controls real behavior (probe deployment, trade assignment). Should be renamed.
2. **SettingsForm.tsx line 733**: Section description says "These have no effect until trader tasks
   are implemented." — THIS IS WRONG/STALE. The trading system IS implemented. Most fields in the
   Trading section have real effect. Only `maxCapitalPerTrade` is unimplemented.
3. **SettingsForm.tsx line 504-505**: "Max Trader Teams (future)" + hint "Placeholder — has no
   effect until trading is implemented." — Correctly labeled as placeholder. This is the
   `fleet.maxTraderTeams` field which is indeed unused.

---

## Decisions

| Decision | Choice |
|---|---|
| Mining/siphoning | Disabled now (`minerTeamsEnabled: false`, `siphonTeamsEnabled: false`), re-enable later |
| COMMAND early priority | Probes first → trade runs after market coverage is established |
| Loss tolerance | Sell if net revenue > fuel cost to reach sell market; jettison if net negative |
| Probe navigation | Solar-powered, probes can navigate to assigned markets despite 0 fuel capacity |
| Route fuel gating | Full round-trip must be reachable from current fuel level |
| Units per run | `min(tradeVolume, available cargo capacity)` |
| Route exclusivity | 1 active TRADE task per unique `(buyWaypoint, sellWaypoint, tradeSymbol)` triplet |
| Snapshot confidence | Fades linearly: full confidence at 0, zero at 30 min; routes with age > 2 hr excluded |
| Supplemental purchase | At primary buy market AND at any market along the existing route |
| Supplemental sell | At primary destination OR one on-path intermediate stop |
| Cargo fill | Primary first (up to tradeVolume), then fill remaining by profit-per-unit |
| Detour direction | On-path only: `dist(buy→detour) + dist(detour→sell) ≤ dist(buy→sell) × (1 + maxDetourRatio)` |
