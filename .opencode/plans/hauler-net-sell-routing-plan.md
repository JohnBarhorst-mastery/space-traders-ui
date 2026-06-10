# HAULER Net Sell Routing Plan

## Status

Implemented and validated with targeted tests.

## User Context

- New HAULER ship: `JBARHORST-8`.
- Goal: sell mined goods at the best in-system market while accounting for fuel spend.
- Constraint: keep contract deliveries prioritized when possible.
- Clarification: no refine changes needed now; mining drones cannot hold enough ore to refine.

## Changes Completed

1. Added net-revenue market scoring for mixed cargo in `lib/automation/market-intelligence.ts`.
   - New API: `getBestNetSellMarketForCargo(...)`.
   - Scores each candidate market by:
     - gross sale revenue for current cargo,
     - minus fuel spend estimate (outbound + optional return leg),
     - using best known in-system FUEL purchase price from market snapshots.
2. Updated HAUL task execution in `lib/automation/ship-state-machine/tasks/haul.ts`.
   - HAUL now chooses dynamic sell destination from net scorer per decision cycle.
   - Falls back to `meta.sellMarket` if no priced candidate exists.
   - Contract delivery precedence in HAUL flow remains unchanged.
3. Updated HAUL policy function signature in `lib/automation/tasks/haul-policy.ts`.
   - Decision now takes runtime `sellMarket` argument instead of always using static metadata.
4. Added/updated tests:
   - `__tests__/lib/automation/market-intelligence.test.ts`
   - `__tests__/lib/automation/haul-policy.test.ts`

## Validation

- `npx vitest run __tests__/lib/automation/haul-policy.test.ts __tests__/lib/automation/market-intelligence.test.ts` ✅
- `npx tsc --noEmit` ⚠️ fails in pre-existing `__tests__/lib/automation/phase.test.ts` (`symbol` on `never`), unrelated to this change set.
