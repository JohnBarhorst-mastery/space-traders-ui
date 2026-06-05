# Space Traders UI — Progress Notes

## Project

Next.js 16.2.7 app for playing space-traders.io. Fresh install with TypeScript, Tailwind v4, Geist fonts.

OAS spec at project root: `space-traders-oas.json` (OpenAPI 3.0.1, 78 schemas, 60 paths, SpaceTraders v2.3.0).

## Completed

### 1. Type generation
- Installed `openapi-typescript` as devDependency
- Added `"codegen": "openapi-typescript space-traders-oas.json -o lib/api/types.ts"` script
- Generated `lib/api/types.ts` (4263 lines) — exports `paths`, `components`, `operations`
- Regenerate anytime with `npm run codegen`

### 2. Dashboard scaffold
- Dark sci-fi theme (zinc-950 bg, green-400 accents, Geist Mono labels)
- Tab navigation via URL search params (`/?tab=agent`, `/?tab=contracts`, `/?tab=fleet`)
- Three tabs with skeleton placeholder panels: Agent, Contracts, Fleet

### 3. Agent tab — full API layer
- `lib/api/queries/agent.ts` — `getMyAgent`, `getMyAgentEvents`, `getMyAccount` with `'use cache'`
- `lib/dal.ts` — server-only React.cache wrappers; reads `SPACETRADERS_TOKEN`
- `components/dashboard/AgentData.tsx` — async Server Component; parallel fetch agent + account
- Real stat cards: callsign, credits, HQ, ships, faction badge, account details
- `components/dashboard/AgentPanelSkeleton.tsx` — skeleton fallback

### 4. Contracts tab — full implementation
- `lib/api/queries/contracts.ts` — `getMyContracts` with `'use cache'`, `cacheTag('my-contracts')`
- `lib/actions/contracts.ts` — `acceptContract`, `fulfillContract`, `loadMoreContracts`, `negotiateContract`
- `components/dashboard/ContractsData.tsx` — async Server Component; parallel fetch contracts + ships
- `components/dashboard/ContractsList.tsx` — `'use client'`:
  - Two sections: Available / Accepted
  - Delivery progress bars per contract term
  - Accept / Fulfill Server Actions with per-contract pending + error state
  - Load-more pagination via `useTransition` + data-returning Server Action
  - `router.refresh()` + `useEffect` sync on mutation success
  - **Negotiate Contract section** — shown when no offered AND no active+unfulfilled contracts; dropdown of eligible ships (excludes IN_TRANSIT); calls `negotiateContract(shipSymbol)` Server Action; error display
- Fixed `Content-Type: application/json` global header bug — openapi-fetch sets it per-request only when a body is present

### 5. Fleet tab — full API layer
- `lib/api/queries/fleet.ts` — `getMyShips` with `'use cache'`, `cacheTag('my-ships')`, `cacheLife('minutes')`
- `lib/dal.ts` — added `getMyShips` DAL wrapper
- `components/dashboard/FleetData.tsx` — async Server Component; ship cards now link to `/ships/[symbol]`
- Per-ship cards: callsign, role badge, nav status badge, waypoint, fuel bar, cargo bar

### 6. Ship detail page + navigation controls
- `app/layout.tsx` — extracted header (Space Traders title + back-link to `/`) from `page.tsx`; shared across all routes
- `lib/api/queries/ships.ts` — `getMyShip` (cached, `my-ships` tag), `getShipCooldown` (uncached)
- `lib/dal.ts` — added `getMyShip`, `getSystemWaypoints` wrappers
- `lib/actions/ships.ts` — `orbitShip`, `dockShip`, `navigateShip`, `patchShipNav`, `refuelShip`
  - All return `{ error?: string }` and call `updateTag('my-ships')`; refuel also busts `my-agent`
- `components/ships/ShipDetail.tsx` — async Server Component; fetches ship then system waypoints (conditionally); renders:
  - Ship header: name, role badge, nav status badge, system/waypoint/frame/flight-mode detail rows
  - `ETABanner` (when IN_TRANSIT)
  - `NavControls`
  - Resources panel (fuel bar)
  - Condition panel (frame/reactor/engine condition + integrity bars)
  - Cargo manifest (inventory table)
  - Mounts + Modules panels (side by side)
- `components/ships/NavControls.tsx` — `'use client'`; context-sensitive per `nav.status`:
  - DOCKED → Orbit + Refuel buttons + flight mode selector
  - IN_ORBIT → Dock button + Navigate-to `<select>` + flight mode selector
  - IN_TRANSIT → locked message
  - `useEffect([ship])` syncs fresh data after `router.refresh()`; per-action pending state
- `components/ships/ETABanner.tsx` — `'use client'`; live countdown to `nav.route.arrival`; calls `router.refresh()` 500ms after arrival
- `components/ships/ShipDetailSkeleton.tsx` — pulse skeleton matching detail layout sections
- `app/ships/[shipSymbol]/page.tsx` — `◐` Partial Prerender; static back-nav shell; `ShipDetailContent` async Server Component inside `<Suspense>` awaits `params`
- `app/ships/[shipSymbol]/loading.tsx` — Next.js file convention skeleton (initial page navigation)

### 7. SQLite waypoint cache (persistent DB)
- Deployed target: VPS/Docker with persistent volume mount for `/data/`
- Installed: `better-sqlite3`, `drizzle-orm` (prod), `@types/better-sqlite3`, `drizzle-kit` (dev)
- `lib/db/schema.ts` — Drizzle table definitions:
  - `waypoints` — symbol (PK), system_symbol (indexed), type (indexed), x, y, data (full JSON blob), cached_at (unix ms)
  - `market_snapshots` — id (autoincrement PK), waypoint_symbol (indexed), snapshot_at, data (full JSON blob) — stubbed for P2
  - `app_meta` — key/value pairs for e.g. server reset tracking
- `lib/db/client.ts` — singleton `BetterSQLite3Database`; file path from `SQLITE_DB_PATH` env var (default `./data/cache.db`); WAL mode; creates tables + indexes via raw SQL on startup (no `drizzle-kit push` needed in container); `globalThis` singleton pattern to survive HMR restarts
- `lib/db/waypoints.ts` — `getCachedSystemWaypoints(systemSymbol, ttlMs?)` + `setCachedSystemWaypoints(waypoints[])` helpers; TTL default 7 days
- `lib/api/queries/systems.ts` — rewritten DB-backed; removed `'use cache'`; fetches ALL pages (loop until `meta.total` satisfied, max 20/page); stores full system in SQLite on cache miss; in-memory filter for `type`/`traits` opts; pagination applied in-memory
- `components/ships/ShipDetail.tsx` — conditional waypoints fetch: only calls `getSystemWaypoints` when `ship.nav.status === 'IN_ORBIT'`; DOCKED and IN_TRANSIT get empty `[]`
- `/data/` added to `.gitignore`

## Architecture decisions

**Next.js 16 cacheComponents pattern:**
With `cacheComponents: true`, `await searchParams` / `await params` are dynamic accesses that MUST live inside a local `<Suspense>`. Both `page.tsx` and `app/ships/[shipSymbol]/page.tsx` follow this pattern.

**Shared layout:**
`app/layout.tsx` now holds the `<header>` (title + v2.3.0 badge; title is a home Link). All routes inherit it. The `min-h-screen bg-zinc-950 flex flex-col` wrapper also lives in layout.

**Cache strategy:**
| Query | Strategy | Notes |
|---|---|---|
| getMyAgent | `'use cache'` minutes / `my-agent` tag | bust after trades |
| getMyAgentEvents | `'use cache'` seconds | near real-time |
| getMyAccount | `'use cache'` hours / `my-account` tag | email/ID rarely change |
| getMyContracts | `'use cache'` minutes / `my-contracts` tag | bust on accept/fulfill/negotiate |
| getMyShips | `'use cache'` minutes / `my-ships` tag | bust after all fleet mutations |
| getMyShip | `'use cache'` minutes / `my-ships` tag | same tag; single ship fetch |
| getSystemWaypoints | **SQLite** 7-day TTL | persistent across restarts; full system cached |
| getShipCooldown | uncached | real-time |

**Key patterns:**
- `router.refresh()` is required after `updateTag` — cache bust alone doesn't push to client
- `useEffect([ship])` in NavControls syncs fresh server data and resets pending state
- Server Components cannot be rendered inside Client Components — panels rendered server-side and passed as `children`
- `Content-Type` must NOT be set globally — empty-body POSTs cause API error 3001
- `useTransition` + data-returning Server Action for "load more" (appends to client state)
- `params` in dynamic routes is a `Promise<{...}>` — must be awaited inside `<Suspense>`
- `PageProps<'/ships/[shipSymbol]'>` helper provides strong typed params
- SQLite `globalThis` singleton survives Next.js HMR cycles without opening duplicate connections

**Cooldown 204 type cast:**
openapi-fetch unions 200 + 204 response bodies into `{}`. After the `response.status === 204` guard, cast with `data as { data: Cooldown } | undefined`.

**File structure:**
```
lib/
  api/
    types.ts                ← generated (npm run codegen)
    client.ts               ← createApiClient(token?)
    queries/
      agent.ts              ← getMyAgent, getMyAgentEvents, getMyAccount
      contracts.ts          ← getMyContracts
      fleet.ts              ← getMyShips
      ships.ts              ← getMyShip, getShipCooldown
      systems.ts            ← getSystemWaypoints (DB-backed, all pages)
  dal.ts                    ← server-only React.cache wrappers
  actions/
    contracts.ts            ← acceptContract, fulfillContract, loadMoreContracts, negotiateContract
    ships.ts                ← orbitShip, dockShip, navigateShip, patchShipNav, refuelShip
  db/
    schema.ts               ← Drizzle table definitions (waypoints, market_snapshots, app_meta)
    client.ts               ← singleton BetterSQLite3Database; auto-creates tables on startup
    waypoints.ts            ← getCachedSystemWaypoints, setCachedSystemWaypoints

components/dashboard/
  Dashboard.tsx             ← 'use client'; TabBar + children
  TabBar.tsx                ← Link-based tab nav
  AgentPanel.tsx            ← Suspense wrapper
  AgentData.tsx             ← async Server Component
  AgentPanelSkeleton.tsx
  ContractsPanel.tsx        ← Suspense wrapper
  ContractsData.tsx         ← async Server Component; fetches contracts + ships in parallel
  ContractsList.tsx         ← 'use client'; full contracts UI + negotiate
  ContractsPanelSkeleton.tsx
  FleetPanel.tsx            ← Suspense wrapper
  FleetData.tsx             ← async Server Component; ship cards link to /ships/[symbol]
  FleetPanelSkeleton.tsx

components/ships/
  ShipDetail.tsx            ← async Server Component; full ship detail layout; conditional waypoints fetch
  NavControls.tsx           ← 'use client'; orbit/dock/navigate/flight-mode/refuel
  ETABanner.tsx             ← 'use client'; live countdown + router.refresh on arrival
  ShipDetailSkeleton.tsx    ← pulse skeleton

app/
  layout.tsx                ← Geist fonts, metadata, shared header
  page.tsx                  ← ◐ PPR; DashboardContent inside <Suspense>
  globals.css               ← Tailwind v4
  ships/[shipSymbol]/
    page.tsx                ← ◐ PPR; static back-nav; ShipDetailContent in <Suspense>
    loading.tsx             ← Next.js loading convention; skeleton
```

**Build output:**
```
◐ /                         Partial Prerender
◐ /ships/[shipSymbol]       Partial Prerender
```

### 8. Rate limit retry + error boundaries

**Rate limit retry + proactive throttle (`lib/api/rate-limit.ts`):**
- `retryingFetch(input: Request): Promise<Response>` — custom fetch passed to `createClient`
- **Proactive queue**: global promise-chain (`globalThis._apiRequestChain`) serializes all outgoing API calls at ≤1.5 req/sec (667ms between dispatches). Configurable via `SPACETRADERS_RATE_LIMIT_RPS` env var. Persists on `globalThis` to survive HMR cycles.
- **Reactive retry**: if a 429 slips through despite the queue, retries up to 3 times inline (holds the queue slot, waits `retryAfter` seconds from the 429 body, min 100ms + 50ms buffer). After 3 failures returns the final 429 response for the caller to surface as an error.
- **Dev logging**: `console.info` on each dispatch (`[rate-limit] dispatching METHOD /path`), `console.warn` on each 429 retry, `console.info` on retry recovery — all gated on `NODE_ENV === 'development'`
- Clones the `Request` before each attempt to preserve the body stream for replay
- Wired into `lib/api/client.ts` via `fetch: retryingFetch` on `createClient` — covers all queries and server actions automatically
- **Why both**: queue prevents thundering-herd on cold cache (multiple concurrent requests racing); retry handles edge cases (another process sharing the IP, burst spike)
- **DB caching note**: `getSystemWaypoints` uses SQLite (7-day TTL) and bypasses the queue entirely on cache hits. `getMyShips`/`getMyAgent`/etc. use `'use cache'` (in-memory); the queue only fires when that cache is cold (after dev restart)

**Human-readable error messages (`lib/api/error.ts`):**
- `formatApiError(error: unknown): string` — extracts `error.error.message` from the SpaceTraders error shape
- Code 429 overridden to `"Rate limit reached — please try again."` (raw message mentions IP/burst details)
- Falls back to `"Something went wrong. Please try again."` for unrecognized shapes
- Replaces all `JSON.stringify(error)` calls in `lib/actions/ships.ts` and `lib/actions/contracts.ts`

**`PanelErrorBoundary` (`components/ui/PanelErrorBoundary.tsx`):**
- `'use client'` React class component (class required for error boundaries without a library)
- Catches render errors from child async Server Components inside `<Suspense>`
- Shows inline error card: `label — Error` heading + error message + "Try Again" button
- "Try Again" calls `setState({ hasError: false })` — remounts child tree for immediate retry
- Added to: `AgentPanel`, `ContractsPanel`, `FleetPanel` (wraps each `<Suspense>`)
- Added to: `app/ships/[shipSymbol]/page.tsx` (wraps `<Suspense>` only; `← Fleet` back-nav is above it and unaffected)

**Route-level fallback boundaries:**
- `app/error.tsx` — last-resort for dashboard route; calls `router.refresh()` + `reset()` on retry
- `app/ships/[shipSymbol]/error.tsx` — last-resort for ship route; includes `← Fleet` link since back-nav isn't in static shell at this level

**Boundary hierarchy:**
```
app/error.tsx                          ← last resort: full page
  └─ PanelErrorBoundary               ← inline: panel replaced, tab bar intact
       └─ <Suspense> → AgentData | ContractsData | FleetData

app/ships/[shipSymbol]/error.tsx       ← last resort: full page
  └─ ← Fleet (static — outside all boundaries)
  └─ PanelErrorBoundary               ← inline: back-nav preserved
       └─ <Suspense> → ShipDetailContent
```

### 9. System/waypoint browser (`/systems/[systemSymbol]`)

- `app/systems/[systemSymbol]/page.tsx` — `◐` PPR; static `← Fleet` back-nav; `SystemContent` async Server Component inside `<Suspense>` + `PanelErrorBoundary`; `toUpperCase()` normalises the symbol
- `app/systems/[systemSymbol]/loading.tsx` — pulse skeleton: map placeholder + list rows
- `app/systems/[systemSymbol]/error.tsx` — route-level error boundary; "Try Again" + `← Fleet` link
- `components/systems/SystemView.tsx` — async Server Component; calls `getSystemWaypoints(systemSymbol)` from DAL (no filter, all waypoints); renders header, `<SystemMapClient>`, and waypoint list
  - `WaypointRow` — symbol + type label, (x, y) coords, up to 4 trait badges, overflow count, "Under Construction" badge
- `components/systems/SystemMap.tsx` — `'use client'`; SVG 600×600 coordinate normalisation (x/y → padding-inset canvas); star at (0,0); color-coded dots per type; hover tooltip (symbol, type, coords, traits); glow ring on highlight; dot radius varies by type importance; legend bar
- `components/systems/SystemMapClient.tsx` — thin `'use client'` wrapper managing `highlighted` state; on hover scrolls matching `#wp-{symbol}` row into view via `document.getElementById`
- `components/ships/ShipDetail.tsx` — "System" detail row now renders as a `<Link href="/systems/{systemSymbol}">` (green underlined text)

**Build output after this step:**
```
◐ /                          Partial Prerender
◐ /ships/[shipSymbol]        Partial Prerender
◐ /systems/[systemSymbol]    Partial Prerender   ← new
```

**WaypointType colour mapping:**
| Type | Colour |
|---|---|
| PLANET | green-400 |
| GAS_GIANT | orange-400 |
| MOON | slate-400 |
| ORBITAL_STATION | sky-400 |
| JUMP_GATE | violet-400 |
| ASTEROID / ASTEROID_FIELD | stone |
| ENGINEERED_ASTEROID | yellow-400 |
| ASTEROID_BASE | orange-500 |
| NEBULA | indigo-400 |
| DEBRIS_FIELD | gray-500 |
| GRAVITY_WELL / ARTIFICIAL_GRAVITY_WELL | pink / rose |
| FUEL_STATION | teal-400 |

### 10. Travel time + fuel estimates in NavControls destination picker

- `lib/nav-estimates.ts` (new) — pure client-safe utility:
  - `calcDistance(x1, y1, x2, y2)` — Euclidean distance
  - `calcFuelCost(dist, mode)` — DRIFT=1, BURN=max(2,2×d), CRUISE/STEALTH=max(1,d)
  - `calcTravelTime(dist, mode, engineSpeed)` — `round(round(max(1,d))*(multiplier/speed)+15)` seconds
    - Multipliers: CRUISE=25, DRIFT=250, BURN=12.5, STEALTH=30
  - `formatDuration(secs)` — `"45s"` / `"1m 23s"` / `"2m"`
  - Source: https://github.com/SpaceTradersAPI/api-docs/wiki/Travel-Fuel-and-Time
- `components/ships/NavControls.tsx` changes:
  - Added `selectedFlightMode` state (init from `ship.nav.flightMode`; reset in `useEffect([ship])`)
  - `FlightModeSelector` now controlled via `selectedFlightMode` so estimate labels update immediately on dropdown change before API call resolves
  - `handleFlightModeChange` sets local state first, then fires API
  - `NavigatePicker` receives `currentX/Y` (from `waypoints.find(w => w.symbol === ship.nav.waypointSymbol)`), `engineSpeed` (`ship.engine.speed`), `flightMode` (`selectedFlightMode`)
  - Each `<option>` label: `SYMBOL — TYPE | ~1m 15s | ~234 fuel`

## Next steps (prioritized)

- [x] P2 — Market view + buy/sell cargo ✓
- [ ] P3 — Contract delivery action (ship docked at destination with goods)
- [ ] P4 — Mining / resource extraction (extract, survey, siphon)
- [ ] P5 — Shipyard + ship purchase
- [ ] P6 — Ship outfitting (install/remove mounts & modules)
- [ ] Agent events display in Agent tab

### 11. Market view + buy/sell cargo (`/markets/[waypointSymbol]`)

**New files:**
- `lib/db/market.ts` — `saveMarketSnapshot(market)` (append-only INSERT), `getLatestMarketSnapshot(waypointSymbol)` (SELECT latest row); follows same `server-only` + Drizzle pattern as `lib/db/waypoints.ts`
- `lib/api/queries/market.ts` — `getMarket(token, systemSymbol, waypointSymbol)`: `'use cache'`, `cacheTag('market-{symbol}')`, `cacheLife('minutes')`; calls `saveMarketSnapshot` after each live fetch
- `lib/actions/market.ts` — `purchaseCargo(shipSymbol, tradeSymbol, units)` + `sellCargo(...)`: bust `my-ships`, `my-agent`, `market-{waypointSymbol}` tags; `waypointSymbol` comes from `transaction.waypointSymbol` in the response
- `app/markets/[waypointSymbol]/page.tsx` — PPR; `<Suspense>` + `PanelErrorBoundary` wrapping `<MarketView>`
- `app/markets/[waypointSymbol]/loading.tsx` — pulse skeleton
- `app/markets/[waypointSymbol]/error.tsx` — `useTransition` retry + `← Home` link
- `components/markets/MarketViewSkeleton.tsx` — exported skeleton (also used by loading.tsx)
- `components/markets/MarketView.tsx` — async Server Component:
  - Parallel: `getMarket(waypointSymbol)` + `getMyShips()` (to find DOCKED ships at this waypoint)
  - Header: waypoint symbol + `← SYSTEM` link; "N ships docked" badge; "Dock a ship to see live prices" when no tradeGoods
  - **Rich mode** (`tradeGoods` present — ship here): price table with columns: Good | Type | Supply | Activity | Buy | Sell | Vol; supply color-coded (SCARCE=red, LIMITED=yellow, MODERATE=zinc, HIGH/ABUNDANT=green); inline `<TradePanel>` per row
  - **Sparse mode** (no ship): Exports / Imports / Exchange goods lists (symbol pills with description tooltip)
  - Recent transactions table (last 20; PURCHASE=red debit, SELL=green credit)
- `components/markets/TradePanel.tsx` — `'use client'`:
  - Per-row buy/sell with `<input type="number">` (min=1, max=tradeVolume or cargo limit)
  - Buy cap: `min(tradeVolume, freeCargoSlots)`; sell cap: `min(tradeVolume, unitsInHold)`
  - Credit cost preview: `=1,234cr` beside input
  - "hold full" / "none in hold" hints when action is disabled
  - Multi-ship selector (dropdown) when >1 ship docked — hidden when only 1
  - `useTransition` + `router.refresh()` on success; per-row error display

**Modified files:**
- `lib/dal.ts` — added `getMarket(waypointSymbol)` cache wrapper; derives `systemSymbol` from first two dash-parts
- `components/systems/SystemView.tsx` — `WaypointRow` now renders a `<Link href="/markets/{symbol}">Market →</Link>` button for waypoints with the `MARKETPLACE` trait

**Build output after this step:**
```
◐ /markets/[waypointSymbol]    Partial Prerender   ← new
```

### 12. Dynamic ship controls — extract / siphon / survey

**New files:**
- `lib/ship-capabilities.ts` — pure functions deriving capability booleans from `Ship` + `Waypoint`:
  - `canOrbit`, `canDock`, `canNavigate`, `canChangeFlightMode`
  - `canExtract(ship, wp)` — IN_ORBIT + extractable type + MOUNT_MINING_LASER_*
  - `canSiphon(ship, wp)` — IN_ORBIT + GAS_GIANT + MOUNT_GAS_SIPHON_* + MODULE_GAS_PROCESSOR_I
  - `canSurvey(ship, wp)` — IN_ORBIT + extractable type + MOUNT_SURVEYOR_*
  - `canJump(ship, wp)` — IN_ORBIT + JUMP_GATE type
  - `canWarp(ship)` — IN_ORBIT + MODULE_WARP_DRIVE_*
  - `canScan(ship)` — IN_ORBIT + MOUNT_SENSOR_ARRAY_*
  - `canRefuel(ship, wp)` — DOCKED + MARKETPLACE trait + fuel not full
  - `canRepair`, `canUseShipyard`, `canBuyOrSell`
  - `getCooldownRemaining(ship)` — returns `ship.cooldown.remainingSeconds ?? 0`
- `.opencode/plans/ship-actions.md` — permanent reference: all action conditions, waypoint types, hardware requirements, response shapes

**Modified files:**
- `lib/actions/ships.ts`:
  - Added `ActionResult` discriminated union + `ExtractActionResult | SiphonActionResult | SurveyActionResult` types
  - Added `extractResources(shipSymbol)` → `POST /my/ships/{s}/extract` → returns `{ result, cooldown }`
  - Added `siphonResources(shipSymbol)` → `POST /my/ships/{s}/siphon` → returns `{ result, cooldown }`
  - Added `createSurvey(shipSymbol)` → `POST /my/ships/{s}/survey` → returns `{ result, cooldown }`
- `components/ships/ShipDetail.tsx`:
  - Waypoints now fetched when `status !== "IN_TRANSIT"` (was `=== "IN_ORBIT"`), so DOCKED ships also get waypoint data for trait checks
  - Computes `currentWaypoint` (the specific waypoint object for the ship's location) and passes it to `NavControls`
- `components/ships/NavControls.tsx` — full rewrite:
  - Imports capability functions from `lib/ship-capabilities`
  - New state: `lastResult: ActionResult | null` (toast), `cooldownExpiry: number | null` (ms timestamp), `cooldownRemaining: number` (seconds)
  - Countdown `useEffect([cooldownExpiry])` — ticks every 1s, clears expiry when reaches 0
  - Ship-sync `useEffect([ship])` — resets pending/error/flightMode + re-initialises cooldown from `ship.cooldown.remainingSeconds`; leaves `lastResult` untouched (toast survives refresh)
  - `runExtraction` helper — like `run` but also sets `lastResult` and `cooldownExpiry` from action return
  - DOCKED section: Orbit always; Refuel only when `canRefuel(ship, wp)`
  - IN_ORBIT section: Dock always; Extract/Siphon/Survey shown when hardware+waypoint qualifies; disabled also when `isCooldown`
  - Jump/Warp/Scan: shown-but-disabled ("dim" variant) when hardware qualifies — signals capability without implementing
  - `ResultToast` component: dismissable green banner, formats extract/siphon (symbol + units) and survey (count + sizes)
  - `CooldownIndicator` component: yellow countdown text, hidden when 0

**Key decisions:**
- `cooldownExpiry` calculated as `Date.now() + remainingSeconds * 1000` — always from `remainingSeconds`, never from optional `expiration` field
- `lastResult` NOT cleared on ship sync — ensures toast persists across `router.refresh()` calls
- "Shown but disabled" buttons for Jump/Warp/Scan — communicates capability without requiring full implementation
- Refuel moved behind `canRefuel` gate — no longer shown for ships at non-marketplace waypoints or already full

**Build:** `✓ Compiled successfully` — no type errors, all routes still PPR.

