# Market Comparisons Feature

**Status: COMPLETE**  
**Date: 2026-07-09**

## What was built

Added a second tab to the Markets page — "Comparisons" — that shows a
cross-market trade route table per system.

## Files changed

| File | Action |
|---|---|
| `lib/markets/comparisons.ts` | New — server-only data transformation |
| `components/markets/MarketsTabBar.tsx` | New — Overview / Comparisons tab bar |
| `components/markets/MarketComparisons.tsx` | New — async RSC table component |
| `components/shared/SystemTabBar.tsx` | Modified — `buildSystemHref()` helper so basePaths with existing query params work correctly |
| `app/markets/page.tsx` | Modified — reads `?tab=` param, renders tab bar + conditional content |

## URL routing

- `/markets` → Overview tab (default)
- `/markets?tab=comparisons` → Comparisons tab
- `?system=X1-AB12` is preserved on both tabs when switching

## Data model

`lib/markets/comparisons.ts` exports:

```ts
interface TradeRoute {
  tradeSymbol, buyWaypoint, buyType, buyPrice, buySupply,
  sellWaypoint, sellType, sellPrice, sellActivity,
  distance, fuelUnits, fuelPricePerMarketUnit,
  fuelCredits, grossProfit, netProfit
}

function buildTradeRoutesForSystem(systemSymbol, resetDate): TradeRoute[]
```

- Uses `getCachedWaypointsByTrait("MARKETPLACE")` + `getLatestMarketPricingSnapshotsForWaypoints` (bulk, no new DB helpers needed)
- Fuel price: best FUEL EXPORT/EXCHANGE price found in any system snapshot
- Fuel units: `calcFuelCost(distance, "CRUISE")` from `lib/nav-estimates`
- Sorted: net profit desc (gross profit when fuel unknown); negatives at bottom

## Decisions

- One row per buy→sell pair (not grouped by product)
- Per-system scope only (matching Overview filter)
- CRUISE mode fuel estimates, static best-known fuel price
- Priced routes only (requires docked snapshot at both ends)
- `netProfit = null` and shown as "—" when no fuel price is available in system
