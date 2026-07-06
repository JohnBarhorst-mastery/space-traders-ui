# Shipyard UI Exploration

Date: 2026-07-05
Purpose: Full map of all shipyard-related files for upcoming UI work.

## File Index

### App (Next.js routes)
- app/shipyards/page.tsx                          — Shipyard listing tab page
- app/shipyards/[waypointSymbol]/page.tsx         — Individual shipyard detail page
- app/shipyards/[waypointSymbol]/loading.tsx      — Streaming skeleton for detail page
- app/shipyards/[waypointSymbol]/error.tsx        — Error boundary for detail page

### Components — Shipyard-specific
- components/shipyards/ShipyardsOverview.tsx      — RSC: grid of all discovered shipyard cards
- components/shipyards/ShipyardView.tsx           — RSC: full detail view for a single shipyard
- components/shipyards/ShipyardViewSkeleton.tsx   — Pulse skeleton for ShipyardView
- components/shipyards/ShipPurchasePanel.tsx      — Client: Buy ship / sparse type list
- components/shipyards/ShipMaintenancePanel.tsx   — Client: Repair/scrap/mounts/modules UI

### Components — Shared (used by shipyard pages)
- components/shared/DiscoveredWaypointCard.tsx    — Card used on the overview listing
- components/shared/ShipRoutingSection.tsx        — RSC: computes routes and renders SendShipPanel
- components/shared/SendShipPanel.tsx             — Client: "Send a Ship Here" section + ShipRow
- components/systems/WaypointSendShip.tsx         — Client: accordion hook + toggle used by overview cards

### Data Layer
- lib/dal.ts                                      — React.cache wrappers: getShipyard, getAllMyShips, etc.
- lib/api/queries/shipyard.ts                     — getShipyard (cached, "use cache") + getLiveShipyard (automation)
- lib/actions/shipyard.ts                         — Server actions: purchaseShip, repairShip, scrapShip, install/removeMounts/Modules
- lib/db/shipyard.ts                              — SQLite: saveShipyardSnapshot, getLatestShipyardPricingSnapshot, etc.
- lib/db/schema.ts (lines 44-52)                  — shipyard_snapshots table definition
- lib/db/probe-assignments.ts                     — Probe assignment CRUD (linked to "Probe on station" badge)
- lib/probe-status.ts                             — getProbeStatusesForWaypoints, deriveProbeStatus

### Automation
- lib/automation/fleet-orchestrator/probe-deployment.ts — deployProbesWithWaypoints, assigns probes to shipyard-only waypoints
- lib/automation/fleet-orchestrator/purchase.ts         — resolvePurchaseTargetFromKnownShipyards, findShipyardStationedProbe
- lib/automation/ship-state-machine/tasks/acquire-pricing-data.ts — getLiveShipyard called when probe reaches a SHIPYARD waypoint

## Key Findings

### "Probe on station" badge
- Lives in DiscoveredWaypointCard.tsx as <ProbeStatusBadge> (line 221)
  - Cyan "Probe on station" when navStatus is DOCKED or IN_ORBIT
  - Amber "Probe in transit" when navStatus is IN_TRANSIT
- Also rendered inline in ShipyardView.tsx header (lines 244-255)
- Data sourced from lib/probe-status.ts → probe_assignments table + fleet cache

### "Known Prices" / ship type tags in overview cards
- ShipyardsOverview.tsx builds knownData (kind: "shipyard") with shipTypes[] and listings[]
- Passed into DiscoveredWaypointCard via knownData prop
- Rendered by ShipyardKnownDataPanel (lines 118-183 of DiscoveredWaypointCard.tsx)
  - Ship type tags: zinc badge per shipTypes[] entry (lines 144-155)
  - Prices table: type + purchasePrice (lines 162-181)
  - "▸ Known data" toggle button to expand/collapse this panel

### The dropdowns that need to be removed
- ShipMaintenancePanel.tsx has TWO <select> dropdowns:
  - Line 191-203: mount selection dropdown ("— select mount —")
  - Line 310-322: module selection dropdown ("— select module —")
  These are the install-from-cargo dropdowns inside the maintenance panel,
  NOT on the shipyard overview/purchase page.

### "Send a Ship" button
- In DiscoveredWaypointCard.tsx: <SendShipToggle> accordion toggle (line 308)
  - Uses useSendShip hook from WaypointSendShip.tsx
  - Calls getShipRoutingOptions server action on first expand
  - Renders SendShipExpandedPanel with ShipRow items
- In ShipyardView.tsx: "Send Ships Here" section (lines 313-325)
  - Uses ShipRoutingSection RSC (already streams in with Suspense)
  - Renders SendShipPanel component which has title "Send a Ship Here" and individual ship rows with Send buttons

### Constraint: ship must be present to see prices
- ShipPurchasePanel.tsx (line 232): `isRich = ships && ships.length > 0`
  - Rich path (ship present): shows full ShipCard with specs + Buy button + price
  - Sparse path (no ship): shows only type list + message "Send a ship to this waypoint to see prices and full specifications."
- ShipyardView.tsx (lines 182-187): 
  - Falls back to latestPricingSnapshot from SQLite DB when live ships[] is empty
  - hasLiveListings / hasKnownListings flags control which sections render
  - If no live listings but known listings exist, shows "Last Known Listing Prices" section (line 282)

### How probe data is stored/retrieved
1. Probe assigned to waypoint via assignProbeToWaypoint() → probe_assignments table
2. Automation: tickAcquirePricingData() calls getLiveShipyard() when at SHIPYARD waypoint
3. getLiveShipyard() calls saveShipyardSnapshot() → shipyard_snapshots table
4. UI reads: getLatestShipyardPricingSnapshot() / getLatestShipyardPricingSnapshotsForWaypoints()
5. Probe status badge: getProbeAssignmentForWaypoint() + deriveProbeStatus() → checks probe's nav.status

### Data flow for ShipyardView
1. ShipyardPage (RSC) resolves waypointSymbol from params
2. ShipyardView (RSC, "use cache") calls in parallel:
   - getShipyard(waypointSymbol) → cached API call → also calls saveShipyardSnapshot
   - getAllMyShips() → cached fleet list
   - getServerResetDate() → for snapshot filtering
3. getLatestShipyardPricingSnapshot() — SQLite read for fallback pricing
4. getProbeAssignmentForWaypoint() + deriveProbeStatus() — probe badge
5. dockedHere ships → getRepairCost + getScrapValue in parallel
6. remoteShips → ShipRoutingSection (Suspense boundary) → findRoute per ship

### Automation probe-to-shipyard flow
1. deployProbesWithWaypoints(): after all MARKETPLACE waypoints get probes,
   SHIPYARD-only waypoints (no MARKETPLACE trait) get remaining probes
2. Each assigned probe gets ACQUIRE_PRICING_DATA task with that waypoint in its route
3. tickAcquirePricingData(): when at SHIPYARD waypoint, calls getLiveShipyard → writes snapshot
4. findShipyardStationedProbe(): in purchase orchestrator, checks if a probe is already docked
   at target shipyard → can execute PURCHASE without COMMAND ship traveling
