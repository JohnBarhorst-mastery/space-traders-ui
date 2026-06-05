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
- `lib/api/queries/systems.ts` — `getSystemWaypoints` (cached by `system-{symbol}`, `hours` life)
- `lib/dal.ts` — added `getMyShip`, `getSystemWaypoints` wrappers
- `lib/actions/ships.ts` — `orbitShip`, `dockShip`, `navigateShip`, `patchShipNav`, `refuelShip`
  - All return `{ error?: string }` and call `updateTag('my-ships')`; refuel also busts `my-agent`
- `components/ships/ShipDetail.tsx` — async Server Component; fetches ship then system waypoints; renders:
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

## Architecture decisions

**Next.js 16 cacheComponents pattern:**
With `cacheComponents: true`, `await searchParams` / `await params` are dynamic accesses that MUST live inside a local `<Suspense>`. Both `page.tsx` and `app/ships/[shipSymbol]/page.tsx` follow this pattern.

**Shared layout:**
`app/layout.tsx` now holds the `<header>` (title + v2.3.0 badge; title is a home Link). All routes inherit it. The `min-h-screen bg-zinc-950 flex flex-col` wrapper also lives in layout.

**Cache strategy:**
| Query | cacheLife | cacheTag | Notes |
|---|---|---|---|
| getMyAgent | minutes | my-agent | bust after trades |
| getMyAgentEvents | seconds | — | near real-time |
| getMyAccount | hours | my-account | email/ID rarely change |
| getMyContracts | minutes | my-contracts | bust on accept/fulfill/negotiate |
| getMyShips | minutes | my-ships | bust after all fleet mutations |
| getMyShip | minutes | my-ships | same tag; single ship fetch |
| getSystemWaypoints | hours | system-{symbol} | systems don't change often |
| getShipCooldown | none | — | uncached; real-time |

**Key patterns:**
- `router.refresh()` is required after `updateTag` — cache bust alone doesn't push to client
- `useEffect([ship])` in NavControls syncs fresh server data and resets pending state
- Server Components cannot be rendered inside Client Components — panels rendered server-side and passed as `children`
- `Content-Type` must NOT be set globally — empty-body POSTs cause API error 3001
- `useTransition` + data-returning Server Action for "load more" (appends to client state)
- `params` in dynamic routes is a `Promise<{...}>` — must be awaited inside `<Suspense>`
- `PageProps<'/ships/[shipSymbol]'>` helper provides strong typed params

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
      systems.ts            ← getSystemWaypoints
  dal.ts                    ← server-only React.cache wrappers
  actions/
    contracts.ts            ← acceptContract, fulfillContract, loadMoreContracts, negotiateContract
    ships.ts                ← orbitShip, dockShip, navigateShip, patchShipNav, refuelShip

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
  ShipDetail.tsx            ← async Server Component; full ship detail layout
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

## Next steps (prioritized)

- [ ] P1 — System/waypoint browser (`/systems/[systemSymbol]`)
- [ ] P2 — Market view + buy/sell cargo
- [ ] P3 — Contract delivery action (ship docked at destination with goods)
- [ ] P4 — Mining / resource extraction (extract, survey, siphon)
- [ ] P5 — Shipyard + ship purchase
- [ ] P6 — Ship outfitting (install/remove mounts & modules)
- [ ] Agent events display in Agent tab
- [ ] Error boundaries (`app/error.tsx`, per-panel error states)
