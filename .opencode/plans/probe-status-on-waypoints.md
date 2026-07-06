# Probe Status on Market / Shipyard Cards

## Status: COMPLETE

## What was built

Probe status badges (cyan "Probe on station" / amber "Probe in transit") now
appear on:
- Every card in the Markets overview (`/markets`)
- Every card in the Shipyards overview (`/shipyards`)
- The header of each Market detail page (`/markets/[waypointSymbol]`)
- The header of each Shipyard detail page (`/shipyards/[waypointSymbol]`)

A probe badge only renders when there is a `probe_assignments` row for the
waypoint AND the assigned probe appears in the fleet. No badge = no probe
assigned or probe not in current fleet page.

## Files changed

| File | Change |
|---|---|
| `lib/db/probe-assignments.ts` | Added `getProbeAssignmentForWaypoint` (single) and `getProbeAssignmentsForWaypoints` (bulk Map) |
| `lib/probe-status.ts` | **New module** — `ProbeStatus` type, `getProbeStatusesForWaypoints` (batch, async), `deriveProbeStatus` (single, sync) |
| `components/shared/DiscoveredWaypointCard.tsx` | Added `probeStatus?: ProbeStatus \| null` prop + `ProbeStatusBadge` component |
| `components/markets/MarketsOverview.tsx` | Calls `getProbeStatusesForWaypoints`, passes status to each card |
| `components/shipyards/ShipyardsOverview.tsx` | Same as above |
| `components/markets/MarketView.tsx` | Calls `getProbeAssignmentForWaypoint` + `deriveProbeStatus`, renders badge in header |
| `components/shipyards/ShipyardView.tsx` | Same as above |

## Design decisions

- `IN_ORBIT` and `DOCKED` are both treated as "on station" (cyan badge)
- `IN_TRANSIT` shows amber "Probe in transit" (no ETA — keep it minimal)
- Absence of probe = no badge rendered at all
- `getProbeStatusesForWaypoints` skips the fleet fetch entirely when there are
  no assignments, keeping the fast-path zero-cost for unassigned waypoints
- Fleet fetch goes through `getMyShips()` which is `React.cache` + Next.js
  `"use cache"` — concurrent callers within a render share one API call

## Known limitation

`getMyShips()` only fetches page 1 (limit 20). If the fleet grows beyond 20
ships, probes on later pages won't show status. Pagination can be added to
`lib/probe-status.ts` independently when needed.
