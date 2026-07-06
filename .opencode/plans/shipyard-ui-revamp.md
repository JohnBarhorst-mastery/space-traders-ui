# Shipyard UI Revamp Plan

**Status: Complete**
**Date: 2026-07-05**

## Goals

1. Overview page: remove "Known data" dropdown; show prices inline on cards
2. Overview page: remove "Send a Ship" button from cards (probes handle this)
3. Overview page: remove "Ship types" and "Known prices" stat pills; keep "Mod fee"
4. Overview page: probe badge shows probe ship symbol beneath "Probe on station" text
5. Detail page: fix probe-on-station but data not showing (root cause below)
6. Detail page: remove "Send Ships Here" section
7. Detail page: probe badge shows probe ship symbol

---

## Root Cause: Probe Present But Data Not Showing

### Diagnosis

`getShipyard()` in `lib/api/queries/shipyard.ts` uses `"use cache"` with
`cacheLife("minutes")`. If the cache was last populated before the probe arrived
(sparse API response — no `ships[]`), it serves that stale result for minutes.

Meanwhile, the probe automation loop calls `getLiveShipyard()` (bypasses cache),
gets rich data (probe is physically at the waypoint), saves to `shipyard_snapshots`
in SQLite. But it does NOT invalidate the Next.js "use cache" tag.

`ShipyardView.tsx` already computes:
```ts
const fallbackPricingShipyard =
  (shipyard.ships?.length ?? 0) > 0
    ? shipyard
    : latestPricingSnapshot?.shipyard ?? null;
```

But `ShipPurchasePanel` receives `ships={shipyard.ships}` (the stale cached live
result), NOT `fallbackPricingShipyard?.ships`. So rich mounts/modules/prices sit
in the DB but never reach the panel — the sparse "send a ship" message shows instead.

### Fix

Pass `fallbackPricingShipyard?.ships` to `ShipPurchasePanel`. This gives the panel
the best available data: live if fresh, DB snapshot if live cache is stale.

---

## Planned Changes

### Detail page — `components/shipyards/ShipyardView.tsx`

1. Change `<ShipPurchasePanel ships={shipyard.ships}` → `ships={fallbackPricingShipyard?.ships}`
2. Remove `remoteShips` filter + "Send Ships Here" section (lines 196–198, 313–325)
3. Remove `RoutingSkeleton` component and `ShipRoutingSection` import
4. Remove "Last Known Listing Prices" section (lines 280–286) — now redundant
5. Probe badge (lines 244–255): add probe symbol on second line
6. `modificationsFee` display: show when ANY data exists (live OR fallback), not just when `isRich`

### Detail page — `components/shipyards/ShipPurchasePanel.tsx`

1. Sparse-path message: change "Send a ship to this waypoint..." → "No pricing data captured yet."
   (The probe handles pricing; this message should no longer suggest sending a ship)

### Overview page — new `components/shipyards/ShipyardOverviewCard.tsx`

New component (replaces `DiscoveredWaypointCard` for shipyard cards) that:
- Shows prices inline — no "Known data" toggle
- Shows probe symbol beneath "Probe on station" text
- Omits the "Send a ship" toggle entirely
- Accepts full `ShipyardShip[]` from `ShipyardSnapshotRow` for richer display

`DiscoveredWaypointCard` is left unchanged (still used for Market cards which keep the toggle).

### Overview page — `components/shipyards/ShipyardsOverview.tsx`

1. Remove "Ship types" and "Known prices" from `stats` array
2. Keep "Mod fee" in `stats` (or pass it to new card directly)
3. Switch from `DiscoveredWaypointCard` to new `ShipyardOverviewCard`
4. Pass full `shipyard.ships` (ShipyardShip[]) to the new card for inline display

---

## Open Questions (pending user input)

1. Inline ship detail level on overview cards: Type + Price table only, or also
   include supply/activity columns? (current toggle shows Type/Price only)
2. Sparse-path copy: "No pricing data captured yet." OK, or prefer different wording?

---

## Files Affected

| File | Change |
|---|---|
| `components/shipyards/ShipyardView.tsx` | Fallback fix, remove Send Ships Here, remove Last Known Listings, probe symbol |
| `components/shipyards/ShipPurchasePanel.tsx` | Update sparse message |
| `components/shipyards/ShipyardsOverview.tsx` | Remove pills, use new card component |
| `components/shipyards/ShipyardOverviewCard.tsx` | NEW — inline prices, probe symbol, no send-ship |
| `components/shared/DiscoveredWaypointCard.tsx` | No changes — Market cards unaffected |
