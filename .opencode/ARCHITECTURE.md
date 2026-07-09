# Space Traders UI — Architecture Reference

> Quick-access reference for AI agents. Covers fetching, caching, retry, database, and
> component patterns. For session history and completed work, see `plans/progress.md`.

---

## What This App Is

A Next.js 16.2.7 dashboard for playing [SpaceTraders.io](https://spacetraders.io). It wraps
the public SpaceTraders REST API (v2.3.0) with a sci-fi themed management UI for ships,
contracts, and star systems.

**Stack:** Next.js 16 · React 19 · TypeScript · Tailwind v4 · `openapi-fetch` · Drizzle ORM +
`better-sqlite3`

**All routes build as `◐` Partial Prerender (PPR):**

```
◐ /                          dashboard (agent / contracts / fleet tabs)
◐ /ships/[shipSymbol]        ship detail + navigation controls
◐ /systems/[systemSymbol]    system map + waypoint browser
◐ /markets/[waypointSymbol]  market prices + trade + ship routing
```

The static shell (header, tab bar, back-nav) streams immediately. Async data panels stream
in behind `<Suspense>`.

**There is no client-side data fetching.** No React Query, no SWR. All reads are async
Server Components. All writes are Server Actions.

---

## Project Structure

```
space-traders-ui/
├── app/
│   ├── layout.tsx                  # shared header (title + back-link)
│   ├── page.tsx                    # ◐ dashboard; tab routing via ?tab= search param
│   ├── error.tsx                   # route-level error boundary fallback
│   ├── ships/[shipSymbol]/
│   │   ├── page.tsx                # ◐ PPR; static back-nav; ShipDetailContent in <Suspense>
│   │   ├── loading.tsx             # Next.js file-convention skeleton
│   │   └── error.tsx
│   ├── systems/[systemSymbol]/
│   │   ├── page.tsx                # ◐ PPR; SystemContent in <Suspense>
│   │   ├── loading.tsx
│   │   └── error.tsx
│   └── markets/[waypointSymbol]/
│       ├── page.tsx                # ◐ PPR; MarketView in <Suspense>
│       ├── loading.tsx
│       └── error.tsx
├── components/
│   ├── dashboard/                  # AgentPanel/Data/Skeleton, ContractsPanel/Data/List/Skeleton, FleetPanel/Data/Skeleton
│   ├── ships/                      # ShipDetail, NavControls, ETABanner, ShipDetailSkeleton
│   ├── systems/                    # SystemView, SystemMap, SystemMapClient
│   ├── markets/
│   │   ├── MarketView.tsx          # async RSC; rich/sparse mode; embeds ShipRoutingSection
│   │   ├── MarketViewSkeleton.tsx
│   │   ├── TradePanel.tsx          # 'use client'; buy/sell inputs per trade good row
│   │   ├── ShipRoutingSection.tsx  # async RSC; runs findRoute per ship; renders SendShipPanel
│   │   └── SendShipPanel.tsx       # 'use client'; ship list + route summaries + Send buttons
│   └── ui/
│       └── PanelErrorBoundary.tsx  # reusable inline error boundary
├── lib/
│   ├── api/
│   │   ├── types.ts                # AUTO-GENERATED — do not edit (npm run codegen)
│   │   ├── client.ts               # createApiClient(token?) factory
│   │   ├── rate-limit.ts           # retryingFetch — queue + 429 retry
│   │   ├── error.ts                # formatApiError() helper
│   │   └── queries/                # server-only query functions
│   │       ├── agent.ts            # getMyAgent, getMyAgentEvents, getMyAccount
│   │       ├── contracts.ts        # getMyContracts
│   │       ├── fleet.ts            # getMyShips
│   │       ├── ships.ts            # getMyShip, getShipCooldown
│   │       ├── systems.ts          # getSystemWaypoints (SQLite-backed), getSystem (SQLite-backed)
│   │       ├── market.ts           # getMarket ('use cache' + SQLite snapshot on each fetch)
│   │       ├── shipyard.ts         # getShipyard ('use cache' wrapper), getLiveShipyard (background-safe)
│   │       └── jump-gate.ts        # getJumpGate (SQLite-backed)
│   ├── dal.ts                      # React.cache wrappers; token resolution; server-only
│   ├── actions/
│   │   ├── contracts.ts            # acceptContract, fulfillContract, negotiateContract, loadMoreContracts
│   │   ├── ships.ts                # orbitShip, dockShip, navigateShip, patchShipNav, refuelShip,
│   │   │                           #   extractResources, siphonResources, createSurvey,
│   │   │                           #   warpShip, jumpShip, sendShipToWaypoint
│   │   ├── market.ts               # purchaseCargo, sellCargo
│   │   └── mining.ts               # startMiningJob, stopMiningJob, recordExtraction
│   ├── db/
│   │   ├── schema.ts               # Drizzle table definitions
│   │   ├── client.ts               # SQLite singleton (globalThis pattern)
│   │   ├── waypoints.ts            # getCachedSystemWaypoints, setCachedSystemWaypoints
│   │   ├── market.ts               # saveMarketSnapshot, getLatestMarketSnapshot
│   │   ├── systems.ts              # getCachedSystem, setCachedSystem
│   │   ├── jump-gates.ts           # getCachedJumpGate, setCachedJumpGate
│   │   └── mining-jobs.ts          # getActiveMiningJob, createMiningJob, stopMiningJobById, incrementJobExtractions
│   ├── routing.ts                  # findRoute() — Dijkstra routing engine (server-only)
│   ├── nav-estimates.ts            # pure: calcDistance, calcFuelCost, calcTravelTime, formatDuration
│   ├── ship-capabilities.ts        # pure functions: canExtract, canWarp, canJump, etc.
│   └── automation/                 # background fleet automation (server-only)
│       ├── automation-loop.ts      # 5-second tick driver; calls FleetOrchestrator.tick()
│       ├── logger.ts               # shared structured logger (createAutomationLogger)
│       ├── types.ts                # all shared types: TradeTaskMeta, TaskRouteState, TradeLeg, TickContext, …
│       ├── market-intelligence.ts  # snapshot-backed helpers: getBestFuelPrice, estimateFuelBetween,
│       │                           #   getFuelSourcesInSystem, getBestNetSellMarketForCargo, …
│       ├── navigation/
│       │   ├── route-planner.ts    # planSameSystemRoute() — 4-tier route planner
│       │   └── route-policy.ts     # decideRouteStep() — pure state machine for route execution
│       ├── tasks/
│       │   ├── trade-route-policy.ts  # rankTradeRoutes(), enrichRouteWithSupplementals()
│       │   ├── circuit-planner.ts     # planTradingCircuit() — multi-stop circuit trade planner
│       │   ├── refuel-policy.ts       # decideRefuelStep() — REFUEL task state machine
│       │   ├── sell-policy.ts         # decideSellStep()
│       │   ├── repair-policy.ts       # decideRepairStep()
│       │   └── …                      # other task policies
│       ├── fleet-orchestrator/
│       │   ├── index.ts            # FleetOrchestrator — tick(), assignTradeRoutes()
│       │   ├── trader-assignment.ts# assignTradeRoutes() — per-system route→task assignment
│       │   ├── maintenance.ts      # checkMaintenance() — fuel/condition preemption
│       │   ├── task-assigners.ts   # helpers: createSellTask, createRefuelTask, …
│       │   └── tick-ships.ts       # tickShips() — iterates ships, dispatches tickShip()
│       └── ship-state-machine/
│           ├── index.ts            # tickShip() — routes task type to per-task handler
│           ├── shared/
│           │   ├── navigation.ts   # executeTaskRouteStep(), ensureShipStatusAtWaypoint()
│           │   ├── route-state.ts  # updateTaskRouteState(), clearTaskRouteStateIfPresent()
│           │   └── waypoints.ts    # estimateFuelToWaypoint()
│           └── tasks/
│               ├── trade.ts        # tickTrade() — main TRADE task executor (1000+ lines)
│               ├── refuel.ts       # tickRefuel()
│               ├── sell.ts         # tickSell()
│               └── …              # other task executors
├── data/
│   └── cache.db                    # SQLite file (gitignored)
└── space-traders-oas.json          # OpenAPI 3.0.1 spec — source of truth for types
```

---

## Data Fetching

### Type generation

All API types are generated from `space-traders-oas.json`:

```bash
npm run codegen   # → lib/api/types.ts (openapi-typescript)
```

`lib/api/types.ts` exports `paths`, `components`, and `operations`. **Never hand-write API
types** — always derive from generated types:

```ts
import type { components } from "@/lib/api/types";

type Ship          = components["schemas"]["Ship"];
type WaypointType  = components["schemas"]["WaypointType"];
type ShipNavStatus = components["schemas"]["ShipNavStatus"];
```

For operation-level query/path param shapes use `operations`:

```ts
import type { operations } from "@/lib/api/types";
type QueryParams = operations["get-system-waypoints"]["parameters"]["query"];
```

---

### HTTP client — `lib/api/client.ts`

```ts
export function createApiClient(token?: string) {
  return createClient<paths>({
    baseUrl: "https://api.spacetraders.io/v2",
    fetch: retryingFetch,        // ← rate limiting + 429 retry (see below)
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
}
```

> **GOTCHA — never set `Content-Type` globally.** `openapi-fetch` sets it per-request
> only when the request carries a body. A global `Content-Type: application/json` causes
> the SpaceTraders API to reject empty-body POSTs (e.g. accept/fulfill contract, orbit,
> dock) with **API error 3001**.

`createApiClient` is `server-only`. It is called inside query functions and Server Actions —
never in Client Components.

---

### Query functions — `lib/api/queries/*.ts`

All query files are `server-only`. They contain the actual `openapi-fetch` calls.

For endpoints that need both UI caching and background-loop safety, use a split pattern:

- `getXxx(...)` — cached wrapper (`"use cache"` + `cacheTag`/`cacheLife`) for RSC/UI reads
- `getLiveXxx(...)` — uncached live fetch for automation/background code

Do not call `cacheTag`/`cacheLife` from automation paths (`lib/automation/**`,
`instrumentation.ts`) because those paths can execute outside a React `"use cache"`
work-unit context.

```ts
// lib/api/queries/fleet.ts
export async function getMyShips(token: string, opts = {}): Promise<ShipsPage> {
  "use cache";
  cacheTag("my-ships");
  cacheLife("minutes");

  const { page = 1, limit = 20 } = opts;
  const client = createApiClient(token);
  const { data, error } = await client.GET("/my/ships", {
    params: { query: { page, limit } },
  });
  if (error) throw new Error(`Failed to fetch ships: ${JSON.stringify(error)}`);
  return { data: data.data, meta: data.meta };
}
```

**Cache strategy per query:**

| Query | Strategy | Tag | Life |
|---|---|---|---|
| `getMyAgent` | `'use cache'` | `my-agent` | `minutes` |
| `getMyAgentEvents` | `'use cache'` | _(none)_ | `seconds` |
| `getMyAccount` | `'use cache'` | `my-account` | `hours` |
| `getMyContracts` | `'use cache'` | `my-contracts` | `minutes` |
| `getMyShips` | `'use cache'` | `my-ships` | `minutes` |
| `getMyShip` | `'use cache'` | `my-ships` | `minutes` |
| `getMarket` | `'use cache'` + **SQLite snapshot** | `market-{symbol}` | `minutes` |
| `getShipyard` | `'use cache'` wrapper over `getLiveShipyard` | `shipyard-{symbol}` | `minutes` |
| `getSystemWaypoints` | **SQLite 7-day TTL** | _(none)_ | — |
| `getSystem` | **SQLite 1-day TTL** | _(none)_ | — |
| `getJumpGate` | **SQLite 1-day TTL** | _(none)_ | — |
| `getShipCooldown` | **uncached** | _(none)_ | — |

`getSystemWaypoints`, `getSystem`, and `getJumpGate` use SQLite instead of `'use cache'`
because their data must survive process restarts (waypoints/system coords/jump connections are
static within a weekly server reset cycle). `getMarket` uses both: `'use cache'` is the hot
path (sub-minute revalidation); SQLite snapshots are the persistent history used by the
routing engine for fuel-source detection. `getShipyard` follows the split wrapper pattern:
`getShipyard` for RSC/UI reads and `getLiveShipyard` for automation/background scans.
`getShipCooldown` is uncached because it's real-time.

---

### DAL — `lib/dal.ts`

The Data Access Layer wraps every query function in `React.cache`. This deduplicates
concurrent calls within a single render pass (e.g. `ShipDetail` and `NavControls` both
calling `getMyShip` for the same symbol only results in one API call).

The DAL also owns token resolution — `getToken()` is itself wrapped in `React.cache` so
the env read and validation happen exactly once per request.

```ts
import "server-only";
import { cache } from "react";

const getToken = cache((): string => {
  const token = process.env.SPACETRADERS_TOKEN;
  if (!token) throw new Error("SPACETRADERS_TOKEN is not set. Add it to .env.local.");
  return token;
});

export const getMyShips = cache(async (opts = {}) => {
  return queryGetMyShips(getToken(), opts);
});

export const getSystemWaypoints = cache(
  async (systemSymbol: string, opts: GetSystemWaypointsOpts = {}) => {
    return queryGetSystemWaypoints(getToken(), systemSymbol, opts);
  }
);
```

**Server Components must call DAL functions, not query functions directly.** The query
functions accept a raw token string (needed for `'use cache'` keying); the DAL hides that
detail and prevents token logic from spreading through the codebase.

---

### Server Actions — `lib/actions/*.ts`

All mutations are Next.js Server Actions (`"use server"`). They always return
`{ error?: string }` — an empty object on success, or `{ error: "human readable message" }`
on failure (formatted via `formatApiError` in `lib/api/error.ts`).

On success, every action calls `updateTag(...)` to invalidate the relevant `'use cache'`
entries:

```ts
// lib/actions/ships.ts
export async function orbitShip(shipSymbol: string): Promise<{ error?: string }> {
  const { error } = await client.POST("/my/ships/{shipSymbol}/orbit", {
    params: { path: { shipSymbol } },
  });
  if (error) return { error: formatApiError(error) };

  updateTag("my-ships");
  return {};
}

// lib/actions/contracts.ts — refuel busts two tags (credits change)
export async function refuelShip(shipSymbol: string): Promise<{ error?: string }> {
  // ...
  updateTag("my-ships");
  updateTag("my-agent");  // ← credit balance changed
  return {};
}
```

**Data-returning Server Actions** are used for client-side "load more" pagination. They
return data directly instead of just `{ error? }` — no `updateTag` needed since they're
read-only:

```ts
// lib/actions/contracts.ts
export async function loadMoreContracts(
  page: number,
  limit: number
): Promise<{ data: Contract[]; meta: Meta }> {
  return queryGetMyContracts(getToken(), { page, limit });
}
```

Called from a client component via `useTransition`, results are appended to local state.

---

### Full mutation cycle

```
1. User interaction in Client Component
        ↓
2. Server Action runs
   • calls openapi-fetch (goes through retryingFetch → rate-limit queue)
   • on success: updateTag("my-ships")    ← expires 'use cache' on server
        ↓
3. Client component calls: router.refresh()
   • triggers RSC re-fetch with the now-expired cache
   • fresh data arrives as updated props
        ↓
4. useEffect([propFromServer]) fires in Client Component
   • syncs fresh server data to local state
   • resets pending/error state
```

> **`updateTag` alone does not push changes to the client.** The cache is expired on the
> server, but the client still shows stale data until `router.refresh()` causes a re-fetch.

---

## Rate Limiting & Retry — `lib/api/rate-limit.ts`

`retryingFetch` is the custom `fetch` function wired into every `createApiClient` call. It
operates at two levels.

### Level 1 — Proactive queue (prevents 429s)

A global promise-chain serializes all outgoing API requests to ≤1.5 req/sec (667ms minimum
gap). This prevents the thundering-herd problem when many Server Components race to fetch
on a cold cache.

```ts
const globalForQueue = globalThis as unknown as {
  _apiRequestChain: Promise<void> | undefined;
};

function withQueue<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const minIntervalMs = getMinIntervalMs(); // 1000 / rps, default 667ms
  const prev = globalForQueue._apiRequestChain ?? Promise.resolve();

  let resolve!, reject!;
  const result = new Promise<T>((res, rej) => { resolve = res; reject = rej; });

  globalForQueue._apiRequestChain = prev.then(async () => {
    try { resolve(await fn()); } catch (err) { reject(err); }
    await sleep(minIntervalMs); // hold chain: gap before next request fires
  });

  return result;
}
```

The chain lives on `globalThis` so it survives Next.js HMR module re-execution — the Node
process persists across hot reloads but modules re-run, which would otherwise reset the chain
and lose track of in-flight requests.

Configure throughput: `SPACETRADERS_RATE_LIMIT_RPS=2` (default `1.5`).

### Level 2 — Reactive 429 retry (handles edge cases)

Inside each queue slot, if the API responds with HTTP 429, the request retries up to
`MAX_RETRIES=3` times. The retry waits inside the queue slot — it does not re-enter the
queue, so retries cannot cause re-ordering or add extra back-pressure.

```ts
export async function retryingFetch(input: Request): Promise<Response> {
  const label = `${input.method} ${new URL(input.url).pathname}`;

  return withQueue(label, async () => {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const isLastAttempt = attempt === MAX_RETRIES;
      // Clone to preserve the body stream for replay; use original on last attempt.
      const req = isLastAttempt ? input : input.clone();

      const response = await fetch(req);

      if (response.status !== 429 || isLastAttempt) return response;

      const waitMs = await parseRetryDelayMs(response); // reads body.error.data.retryAfter
      await sleep(waitMs); // holds queue slot during wait
    }
    return fetch(input); // unreachable; satisfies TypeScript
  });
}
```

**`retryAfter` parsing:** The SpaceTraders 429 body is
`{ "error": { "data": { "retryAfter": 0.206 } } }` where `retryAfter` is seconds (float).
The wait is `ceil(retryAfter * 1000) + 50ms`, minimum 100ms. Falls back to 1000ms if the
body is malformed.

**Constants:**

```
MAX_RETRIES  = 3
MIN_WAIT_MS  = 100   minimum retry wait regardless of retryAfter
BUFFER_MS    = 50    added on top of retryAfter to absorb clock skew
default RPS  = 1.5   → 667ms min gap between dispatched requests
```

**Dev logging** (all gated on `NODE_ENV === 'development'`):
- `[rate-limit] dispatching METHOD /path` — every dispatched request
- `[rate-limit] 429 on ... — waiting Xms` — every 429 retry
- `[rate-limit] ... succeeded after N retries` — retry recovery

**SQLite bypass:** `getSystemWaypoints` reads from SQLite on cache hits and never calls
`createApiClient` at all — it completely bypasses `retryingFetch` for cached systems.

---

## Database — `lib/db/`

Server-side only. No client-side DB, no localStorage, no IndexedDB.

### Singleton — `lib/db/client.ts`

```ts
const globalForDb = globalThis as unknown as {
  _spaceTradersDb?: BetterSQLite3Database<typeof schema>;
};

export const db =
  globalForDb._spaceTradersDb ?? (globalForDb._spaceTradersDb = createDb());
```

Same `globalThis` pattern as the rate-limit queue — prevents duplicate connections across
HMR cycles.

On `createDb()`:
- Ensures the parent directory exists (`mkdirSync(..., { recursive: true })`)
- Enables WAL mode (`PRAGMA journal_mode = WAL`) for read/write concurrency
- Creates all tables via raw `CREATE TABLE IF NOT EXISTS` SQL — **no `drizzle-kit push`
  required in production** (tables are always ready after the first request)

**File path:** `SQLITE_DB_PATH` env var → default `./data/cache.db` (gitignored).
For Docker/VPS deployments, set `SQLITE_DB_PATH=/data/cache.db` pointed at a persistent
volume mount.

### Schema — `lib/db/schema.ts`

**`waypoints`** — Cached waypoint data. Waypoints are static within a server reset cycle.
The full API response is stored as a JSON blob in `data` so schema additions don't lose
fidelity. Queryable fields are stored as proper columns for indexing.

```
symbol        TEXT  PRIMARY KEY        e.g. "X1-ABCD-1234"
system_symbol TEXT  NOT NULL (indexed) e.g. "X1-ABCD"
type          TEXT  NOT NULL (indexed) WaypointType enum
x             INT   NOT NULL
y             INT   NOT NULL
data          TEXT  NOT NULL           full serialized Waypoint JSON
cached_at     INT   NOT NULL           unix ms — used for TTL checks
```

TTL: **7 days** (aligns with SpaceTraders weekly server reset cycle).

**`market_snapshots`** — Append-only market price snapshots. Written every time `getMarket`
fetches live data from the API. Used by the routing engine for fuel-source detection (no live
API calls needed during route planning).

```
id               INT  PRIMARY KEY AUTOINCREMENT
waypoint_symbol  TEXT NOT NULL (indexed)
snapshot_at      INT  NOT NULL (unix ms)
data             TEXT NOT NULL (full serialized Market JSON)
```

No TTL — rows are never deleted. The routing engine queries the latest snapshot per waypoint
via `ORDER BY snapshot_at DESC LIMIT 1`.

**`systems`** — Cached star system data, primarily for galactic `x/y` coordinates used in
warp distance calculations.

```
symbol        TEXT  PRIMARY KEY        e.g. "X1-ABCD"
sector_symbol TEXT  NOT NULL           e.g. "X1"
type          TEXT  NOT NULL           SystemType enum
x             INT   NOT NULL           galactic x coordinate
y             INT   NOT NULL           galactic y coordinate
data          TEXT  NOT NULL           full serialized System JSON
cached_at     INT   NOT NULL           unix ms
```

TTL: **1 day**.

**`jump_gates`** — Cached jump gate connection lists. Each row maps a JUMP_GATE waypoint
symbol to its array of connected waypoint symbols (in other systems).

```
symbol      TEXT  PRIMARY KEY   e.g. "X1-ABCD-JG01" (the local gate waypoint)
connections TEXT  NOT NULL      JSON-serialized string[] of connected waypoint symbols
cached_at   INT   NOT NULL      unix ms
```

TTL: **1 day**.

**`mining_jobs`** — Persistent auto-extract job state. Survives browser reloads and server
restarts. At most one `running` row per `ship_symbol` (enforced in `startMiningJob` action).

```
id             INT  PRIMARY KEY AUTOINCREMENT
ship_symbol    TEXT NOT NULL (indexed with status)
contract_id    TEXT nullable
deliver_symbol TEXT nullable           trade symbol to accumulate
status         TEXT NOT NULL           'running' | 'stopped'
extractions    INT  NOT NULL           running count; incremented atomically
created_at     INT  NOT NULL           unix ms
updated_at     INT  NOT NULL           unix ms
```

**`app_meta`** — Arbitrary key-value pairs (e.g. last known server reset timestamp).

```
key    TEXT PRIMARY KEY
value  TEXT NOT NULL
```

### Cache helpers

| File | Functions |
|---|---|
| `lib/db/waypoints.ts` | `getCachedSystemWaypoints(symbol, ttlMs?)`, `setCachedSystemWaypoints(waypoints[])` |
| `lib/db/market.ts` | `saveMarketSnapshot(market)`, `getLatestMarketSnapshot(waypointSymbol)` |
| `lib/db/systems.ts` | `getCachedSystem(symbol, ttlMs?)`, `setCachedSystem(system)` |
| `lib/db/jump-gates.ts` | `getCachedJumpGate(symbol, ttlMs?)`, `setCachedJumpGate(symbol, connections[])` |
| `lib/db/mining-jobs.ts` | `getActiveMiningJob(shipSymbol)`, `createMiningJob(params)`, `stopMiningJobById(id)`, `incrementJobExtractions(id)` |

All helpers are synchronous (`better-sqlite3` is sync-only). Upserts use Drizzle's
`onConflictDoUpdate` with `sql\`excluded.*\`` references.

### SQLite-backed query flow

All SQLite-backed queries follow the same pattern (shown here for `getSystemWaypoints`):

```
1. getCachedSystemWaypoints(systemSymbol)
        ↓ fresh rows found?
   YES → return cached data (bypasses retryingFetch entirely)
        ↓ null (miss or expired)
2. fetchAllSystemWaypoints()
   • loops API pages (max 20 per page) until fetched >= meta.total
   • each page goes through retryingFetch → rate-limit queue
3. setCachedSystemWaypoints(allWaypoints)
   • full system written to SQLite regardless of any filters
        ↓
4. Apply opts.type and opts.traits filters in-memory
   (full system is always cached; per-filter caching would be wasteful)
        ↓
5. Apply opts.page / opts.limit in-memory
        ↓
return { data: paginated, meta: { total: filtered.length, page, limit } }
```

`getSystem` and `getJumpGate` follow the same DB-first pattern (single-row lookups, 1-day TTL).

`getMarket` uses a hybrid approach: `'use cache'` for the hot path (minutes TTL, in-memory)
plus `saveMarketSnapshot(market)` on every live fetch to keep SQLite up-to-date. The routing
engine reads from SQLite directly (via `getLatestMarketSnapshot`) to detect fuel sources
without triggering live API calls during route planning.

---

## Routing Engine — `lib/routing.ts`

Server-only. Computes the fastest route from a ship's current position to a destination
waypoint, accounting for fuel stops, cross-system travel, and available ship hardware.

### Public API

```ts
export type LegType = "navigate" | "warp" | "jump";

export type RouteLeg = {
  waypointSymbol: string;      // destination of this leg
  legType: LegType;
  flightMode: ShipNavFlightMode; // effective mode (CRUISE, DRIFT, etc.)
  fuelCost: number;
  travelSecs: number;
};

export type RouteResult = {
  legs: RouteLeg[];
  viable: boolean;             // false = no path found
  totalSecs: number;
  totalFuelCost: number;
};

// Entry point — called from ShipRoutingSection for each ship
export async function findRoute(
  token: string,
  ship: Ship,
  destinationWaypointSymbol: string
): Promise<RouteResult>
```

### Same-system routing — Dijkstra

State: `{ waypointSymbol, fuelLevel }` (both stored as-is; no quantization needed for
typical SpaceTraders system sizes of 10–50 waypoints).

- **Cost metric**: minimize total travel seconds
- **Edges**: navigate legs between every pair of waypoints in the system
- **Per edge**: try ship's current flight mode first; DRIFT (1 fuel) is always available as
  fallback (the unconditional escape hatch for low-fuel situations)
- **At fuel-source waypoints**: `fuelLevel` resets to `ship.fuel.capacity`
- Returns `viable: false` if no path exists (e.g. stranded with 0 fuel, no FUEL_STATION
  reachable even via DRIFT)

### Fuel source detection

Done entirely from SQLite — no live API calls during routing:

```ts
isFuelSource(waypoint) =
  waypoint.type === "FUEL_STATION"
  || (waypoint has MARKETPLACE trait
      && getLatestMarketSnapshot(waypoint.symbol)?.tradeGoods
           ?.some(g => g.symbol === "FUEL" && (g.type === "EXPORT" || g.type === "EXCHANGE")))
```

If no market snapshot exists for a MARKETPLACE waypoint, it is not counted as a fuel source
(conservative). Snapshots are written every time `getMarket` fetches live data.

### Cross-system routing

Tried in priority order:

**1. Jump (preferred — instantaneous travel)**
- Find all `JUMP_GATE` waypoints in origin system
- For each gate, fetch connections via `getJumpGate` (SQLite-backed)
- If a connected waypoint is in the destination system:
  - Navigate to gate (same-system Dijkstra from current position)
  - Jump leg: `fuelCost=0`, `travelSecs = round(15 + 0.3 × galacticDist)` (cooldown, not transit)
  - Navigate within destination system (same-system Dijkstra from the destination gate)
- Only **direct** connections supported (one hop). Multi-hop BFS deferred.

**2. Warp (fallback — requires `MODULE_WARP_DRIVE_*` installed)**
- Fetch both system objects for galactic `x/y` coordinates (SQLite-backed)
- `galacticDist = sqrt((sx2-sx1)² + (sy2-sy1)²)`
- Warp time: `round(round(max(1,d)) × (warpMultiplier / engineSpeed) + 15)`
- Warp multipliers differ from navigate multipliers:

| Mode | Navigate | Warp |
|---|---|---|
| CRUISE | 25 | 50 |
| DRIFT | 250 | 300 |
| BURN | 12.5 | 25 |
| STEALTH | 30 | 60 |

- Warp fuel: same formula as navigate (`max(1, round(d))` for CRUISE/STEALTH)
- Warp goes directly to the destination waypoint — no navigate leg needed after

If neither jump nor warp is viable: `RouteResult.viable = false`.

### Data fetched during routing

| Data | Source | API calls? |
|---|---|---|
| Origin system waypoints | SQLite (7-day TTL) | Only on miss |
| Dest system waypoints | SQLite (7-day TTL) | Only on miss |
| Fuel-source detection | SQLite market snapshots | Never |
| Jump gate connections | SQLite (1-day TTL) | Only on miss |
| System galactic coords | SQLite (1-day TTL) | Only on miss |

On a warm SQLite cache (normal after first market visit), `findRoute` makes zero API calls.

---

## Component Patterns

### Three-layer panel pattern

Every data panel follows this structure:

```
XxxPanel.tsx       sync Server Component
  └─ <PanelErrorBoundary label="Xxx">
       └─ <Suspense fallback={<XxxPanelSkeleton />}>
            └─ XxxData.tsx     async Server Component — awaits DAL; passes data as props
                 └─ XxxList.tsx / XxxView.tsx    "use client" if interactive
```

**Real examples:**
- `ContractsPanel` → `ContractsData` (parallel fetch contracts + ships) → `ContractsList`
  (`"use client"`, handles accept/fulfill/negotiate/load-more)
- `FleetPanel` → `FleetData` → ship cards (static, no client component needed)
- `AgentPanel` → `AgentData` (parallel fetch agent + account) → stat cards (static)

---

### Streaming within an async RSC — `MarketView` + `ShipRoutingSection`

An async Server Component can contain its own `<Suspense>` boundary wrapping another async
Server Component. This lets part of the response render immediately while a slower section
streams in.

```
MarketView.tsx          async RSC — fetches market + ships (fast, 'use cache' hot path)
  ├─ <PriceTable>       renders immediately with market data
  └─ <Suspense fallback={<SendShipPanelSkeleton />}>
       └─ ShipRoutingSection.tsx   async RSC — runs findRoute() per ship (may hit SQLite/API)
            └─ <SendShipPanel>     'use client' — Send buttons
```

When the user visits a market page, the trade table and header appear instantly. The "Send a
Ship Here" panel streams in once route planning completes (typically fast from SQLite cache,
slower on first visit per system when jump gate / system coords need fetching).

This pattern is distinct from the three-layer panel pattern — there is no `PanelErrorBoundary`
wrapping `ShipRoutingSection` because routing errors are silent (a ship just shows
"No route found" instead of a full error card). The outer `MarketView` `PanelErrorBoundary`
still catches any error from the top-level page.

---

### Error boundary hierarchy

```
app/error.tsx                            ← last resort: full page replaced
  └─ PanelErrorBoundary                  ← inline: only that panel replaced; tab bar intact
       └─ <Suspense>
            └─ XxxData (async RSC)

app/ships/[shipSymbol]/error.tsx         ← last resort: full page replaced (includes ← Fleet link)
  └─ PanelErrorBoundary                  ← inline: back-nav preserved
       └─ <Suspense>
            └─ ShipDetailContent (async RSC)
```

`PanelErrorBoundary` is a hybrid: a class component (`PanelErrorBoundaryBase`) wrapped by a
functional component that provides hooks (`useRouter`, `useTransition`, `useRef`). The
functional wrapper is the public API.

**"Try Again" mechanics:**

```ts
function handleReset() {
  startTransition(() => {
    router.refresh();       // invalidate RSC cache; fetch fresh data
    ref.current?.reset();   // remount child tree (deferred until transition commits)
  });
}
```

`isPending` stays `true` for the full duration of the transition, giving a natural loading
state on the "Retrying…" button with no extra wiring.

---

### Dynamic route params — Next.js 16

In Next.js 16, `params` is a `Promise<{...}>`, not a plain object. It must be awaited inside
`<Suspense>` (accessing it outside is a dynamic access that opts out of PPR).

The pattern used throughout this codebase:

```ts
// app/ships/[shipSymbol]/page.tsx
async function ShipDetailContent({
  paramsPromise,
}: {
  paramsPromise: Promise<{ shipSymbol: string }>;
}) {
  const { shipSymbol } = await paramsPromise; // dynamic access inside Suspense
  return <ShipDetail shipSymbol={shipSymbol} />;
}

export default function Page({ params }: PageProps<"/ships/[shipSymbol]">) {
  return (
    <Suspense fallback={<ShipDetailSkeleton />}>
      <ShipDetailContent paramsPromise={params} />
    </Suspense>
  );
}
```

`PageProps<'/route/[param]'>` is a Next.js 16 generic that provides typed params. It is
available via the `.next/types/routes.d.ts` reference in `next-env.d.ts` — no manual import
required.

---

### Naming conventions

| Pattern | Examples |
|---|---|
| Panel wrappers | `AgentPanel`, `ContractsPanel`, `FleetPanel` |
| Async RSCs (data fetching) | `AgentData`, `ContractsData`, `FleetData`, `ShipDetail`, `SystemView`, `MarketView`, `ShipRoutingSection` |
| Skeleton fallbacks | `AgentPanelSkeleton`, `ContractsPanelSkeleton`, `ShipDetailSkeleton`, `MarketViewSkeleton` |
| Client components | `NavControls`, `ContractsList`, `ETABanner`, `SystemMapClient`, `TradePanel`, `SendShipPanel` |
| Query functions | `getMyAgent`, `getMyShips`, `getSystemWaypoints`, `getMarket`, `getSystem`, `getJumpGate` |
| Server Actions | `orbitShip`, `acceptContract`, `refuelShip`, `warpShip`, `jumpShip`, `sendShipToWaypoint` |
| Cache tags | `"my-agent"`, `"my-ships"`, `"my-contracts"`, `"market-{waypointSymbol}"` |

---

## Key Gotchas

1. **Never set `Content-Type` globally on `createApiClient`.** `openapi-fetch` sets it
   automatically per-request when a body is present. Setting it globally causes the API to
   reject all empty-body POSTs (orbit, dock, accept/fulfill contract, etc.) with **error
   3001**.

2. **`updateTag` alone does not update the client.** It expires the server-side `'use cache'`
   entry, but the client still shows stale props until `router.refresh()` triggers a fresh RSC
   fetch.

3. **`params` in dynamic routes is a `Promise` in Next.js 16.** Always await it inside a
   component that is wrapped in `<Suspense>`. Accessing it outside Suspense opts the entire
   route out of PPR.

4. **Use `globalThis` singletons for anything that must survive HMR.** The DB connection
   (`globalThis._spaceTradersDb`) and rate-limit queue chain
   (`globalThis._apiRequestChain`) both use this pattern. The Node process persists across
   hot reloads, but module-level variables are reset when the module re-executes.

5. **All `lib/` modules that must not reach the client use `import "server-only"`.** This
   causes a build-time error if they are accidentally imported in a Client Component. Do not
   remove it — it is a safety boundary, not dead code.

6. **Cooldown 204 type cast.** `openapi-fetch` unions 200 and 204 response bodies into `{}`.
   After a `response.status === 204` guard, cast the data:
   ```ts
   data as { data: Cooldown } | undefined
   ```

7. **`useEffect([serverProp])` for mutation sync in Client Components.** Components like
   `NavControls` derive local state from server props. After `router.refresh()`, the RSC
   re-runs and delivers fresh props — `useEffect([ship])` fires, syncs the new data into
   local state, and resets any pending/error state. Without this, the UI can show stale
   pending state after a successful mutation.

8. **`getSystemWaypoints`, `getSystem`, and `getJumpGate` bypass the rate-limit queue on
   cache hits.** They read directly from SQLite and never call `createApiClient` for cached
   data. Only a cache miss triggers API calls (which do go through the queue).

9. **Symbols in URL params should be uppercased.** `app/systems/[systemSymbol]/page.tsx`
   calls `.toUpperCase()` on the symbol before passing it to the DAL, as URL params may
   arrive lowercase from links.

10. **`sendShipToWaypoint` dispatches the first leg only.** For multi-hop routes (e.g.
    navigate to jump gate → jump → navigate in destination system), the UI shows the full
    route plan but the Send button only dispatches the next immediate leg. The user re-triggers
    subsequent legs manually after each arrival. Full automation is deferred.

11. **Fuel-source detection during routing never makes live API calls.** It reads only from
    SQLite market snapshots written by previous `getMarket` fetches. If no snapshot exists
    for a MARKETPLACE waypoint, it is conservatively excluded from fuel sources. Visiting any
    market page populates its snapshot; `FUEL_STATION` type waypoints are always included
    regardless of snapshot availability.

12. **Automation/background code must not call query helpers that use
    `cacheTag`/`cacheLife`.** Those helpers require a React `"use cache"` context and can
    throw `cacheTag() can only be called inside a "use cache" function.` when executed from
    the automation loop. Use the corresponding `getLive*` helper (for shipyards:
    `getLiveShipyard`).

13. **`tradeVolume` is a per-transaction cap, not a cumulative daily limit.** The SpaceTraders
    API rejects (does not partially fill) any buy or sell that exceeds `tradeVolume` for that
    good. A ship with 15 units of SHIP_PLATING and a market `tradeVolume` of 6 must sell in
    three transactions of 6, 6, and 3 units across separate ticks. `executeSellAction` handles
    this automatically by fetching live market data before each sell and only removing the SELL
    action from the leg once `cargoItem.units` reaches zero. Do not try to sell all cargo in a
    single call — the API will return a "trade volume" error. Rerouting is appropriate when the
    market does not list the good as IMPORT or EXCHANGE; it is **not** the right response to a
    trade volume error.

---

## Automation System

The fleet automation system runs in the background as a persistent 5-second ticker started
from `instrumentation.ts`. It is entirely `server-only` and never touches React rendering.

### Tick loop — `lib/automation/automation-loop.ts`

The tick loop follows a strict **Snapshot → Plan → Execute** discipline. See
`.opencode/plans/phase-separated-tick-refactor.md` for the full rationale.

```
Every 5s:
  1. SNAPSHOT
     - GET /my/ships (all pages)
     - GET /my/agent
     - Record which ships had a currentTaskId at top-of-tick
     - Build immutable `TickSnapshot { ships, agent, topOfTickBusyShips }`
     - Wrap in a `PlanContext` (no `canMutate` marker) and pass to orchestrator

  2. PLAN — orchestrator runs read/decision phases, DB writes only, NO API mutations
     - checkMaintenance()      — preempt tasks below fuel/condition thresholds
     - deployProbes()          — assign uncovered market probes
     - assignIdleShips()       — SELL / DELIVER_CONTRACT / JETTISON / MARKET_SCAN tasks
     - tryPurchaseNextShip()   — decide whether to queue a PURCHASE task
     - tryLaunchConstruction() — jump-gate construction (expansion-gated)
     - assignTradeRoutes()     — TRADE tasks to idle TRADER ships
     - tryLaunchExpansion()    — ESTABLISH_SYSTEM (expansion-gated)
     - planContractOps()       — decide accept/reject/fulfill, queue rows to contract_intents

  3. EXECUTE — API mutations happen here; ExecuteContext required
     - tickShips()             — advance each ship's assigned task by one step
     - executeContractOps()    — process rows from contract_intents (accept/fulfill POSTs)

  4. Sleep until next tick
```

**Why this ordering matters:** any Plan phase that reads ship state must see the top-of-tick
snapshot, never state mutated during Execute. Ships whose tasks complete during Execute do
NOT get reassigned in the same tick — they are picked up on the next tick's fresh Snapshot.
This ~5s latency per task transition is the trade for eliminating an entire class of
stale-state bugs.

`nextTickAt` on each `ship_roles` row allows individual ships to sleep through ticks when
in-transit. `tickShip` returns early if `Date.now() < nextTickAt`.

### Plan vs Execute — type-level enforcement

Two context types live in `lib/automation/tick-context.ts`:

- **`PlanContext`** — has `token`, `resetDate`, `settings`, `snapshot`. Plan phases accept
  this. GET-only API reads are allowed (contracts snapshot, waypoints, etc.); POST/PATCH/
  DELETE are not.
- **`ExecuteContext extends PlanContext`** — adds a `canMutate: true` marker. Execute phases
  accept this. Only functions typed with `ExecuteContext` can call `getMutatingApiClient(ctx)`
  — the choke point for all mutating API access.

Because `ExecuteContext` is a strict subtype of `PlanContext`, Execute code can call any
Plan-typed helper freely. The reverse is NOT true: Plan-typed code cannot obtain an
`ExecuteContext` and therefore cannot reach mutating helpers. This is the compile-time
enforcement of the phase boundary.

The single grep-able mutation choke point:

```bash
git grep getMutatingApiClient   # lists every API-mutating call site in automation code
```

---

### Task lifecycle

Tasks live in the `fleet_tasks` SQLite table:

```
PENDING → ASSIGNED → IN_PROGRESS → COMPLETE
                              ↘ FAILED
```

Each task has a `type` (e.g. `TRADE`, `SELL`, `REFUEL`) and a JSON `metadata` blob. The
structure of metadata is type-specific and defined in `lib/automation/types.ts`.

**One task per ship at a time.** The ship's `current_task_id` FK points to the active task.

Contract accept/fulfill intents live in a separate `contract_intents` table, written by
`planContractOps` and consumed/deleted by `executeContractOps` on the same tick. Retries
on failure are automatic — a failed Execute leaves the row for the next tick.

---

### Trade assignment pipeline — `lib/automation/fleet-orchestrator/trader-assignment.ts`

For each system with idle TRADER-eligible ships:

```
1. buildActiveRouteKeys()           — one ship per (buy|sell|good) triplet
2. rankTradeRoutes()                — score every EXPORT→IMPORT pair
3. enrichRouteWithSupplementals()   — fill spare cargo with same-destination goods
4. (if circuitModeEnabled) planTradingCircuit()  — extend to multi-stop circuit
5. Credit budget check              — skip if estimated purchase cost > remaining budget
6. createFleetTask("TRADE", meta)   — persist task with leg array + flight mode
```

---

### Route ranking — `lib/automation/tasks/trade-route-policy.ts`

`rankTradeRoutes` evaluates every EXPORT→IMPORT market pairing in the system.

**Filters applied in order:**
1. Buy snapshot missing or older than 2 hours → skip
2. Sell snapshot missing or older than 2 hours → skip
3. No IMPORT at sell market for this good → skip
4. `sellPrice ≤ purchasePrice` → skip
5. Fuel feasibility (`canShipCompleteRoundTrip`) — three scenarios:
   - Scenario 1: ship has fuel for full round trip without stopping
   - Scenario 2: buy market sells fuel → only need to reach buy, refuel, then capacity covers buy→sell + sell→buy
   - Scenario 3: sell market sells fuel → need fuel for current→buy→sell, refuel at sell, then capacity covers sell→buy
6. Margin below `minProfitMarginPercent` → skip
7. `confidence ≤ 0` → skip (data older than 2 hours)
8. Route key already active → skip

**Scoring:**
```
confidence = max(0, 1 - snapshotAgeMs / 2hr)     — linear decay over 2 hours
score = (netProfit / estimatedRoundTripSeconds) × confidence
```

`netProfit = grossProfit - roundTripFuelCostCredits`
`estimatedRoundTripSeconds` uses `calcTravelTime(dist, CRUISE, ship.engine.speed)` for all legs.

Scoring by credits/second (rather than absolute net profit) normalises routes across the
system: a 5-minute trade earning 500 cr beats a 30-minute trade earning 800 cr because it
produces more income per unit of time.

**BURN mode (settings-gated):**
When `settings.trading.burnModeEnabled = true`, each route is also evaluated in BURN mode.
BURN uses 2× fuel but travels at 2× speed. If the BURN version has a higher `creditsPerSecond`
AND the BURN fuel cost fraction stays below `burnModeMaxFuelCostFraction`, the BURN variant
replaces the CRUISE one. The route's `flightMode` field propagates to the task so navigation
uses the correct mode end-to-end.

---

### Route planner — `lib/automation/navigation/route-planner.ts`

`planSameSystemRoute` plans a same-system route. It proceeds through four tiers:

| Tier | Strategy | When used |
|------|----------|-----------|
| 1 | Direct preferred mode | Current fuel covers `ship → destination` |
| 2 | Refuel at current waypoint | Ship is already at a fuel source |
| 3 | Single intermediate fuel stop | Scan all known fuel sources; pick lowest total fuel cost |
| 3b | Two fuel stops | Single stop couldn't bridge the gap; try all F² pairs |
| 4 | Direct DRIFT | Last resort when no CRUISE path exists (DRIFT costs 1 fuel unit) |
| — | BLOCKED | Even DRIFT is impossible (ship has 0 fuel, no sources known) |

**Re-plan trigger:** `decideRouteStep` (`route-policy.ts`) re-plans a DRIFT route if
`ship.fuel.current > routeState.fuelAtPlanTime` — the ship has gained fuel since planning
and may now be able to CRUISE.

**Zero-fuel ships** (probes, `fuelCapacity = 0`) skip the tier logic entirely and always
plan a single DRIFT leg.

---

### Fuel management

#### Proactive refuel (at trade stops)
Every time a TRADE task ship docks at a waypoint, before buy/sell actions:
- If `ship.fuel.current / ship.fuel.capacity < settings.maintenance.proactiveRefuelMinFuelPercent`
  AND the market sells FUEL → issue a refuel API call.
- Non-fatal: if the call fails, navigation will insert a refuel stop as needed.
- Default threshold: **40%** — scales correctly for all ship sizes. A 400-capacity ship
  refuels below 160 fuel units; a 100-capacity ship refuels below 40 units. Both stay
  well above the 20% maintenance threshold that would preempt the task.

#### Emergency maintenance refuel
`checkMaintenance()` runs at the top of every orchestrator tick. If
`fuel.current / fuel.capacity < settings.maintenance.fuelLowThreshold` (default 0.2):
- The current task is `failFleetTask()`-ed.
- A high-priority `REFUEL` task is created targeting the nearest reachable fuel source
  (by Euclidean distance from current position).
- If no fuel source is reachable AND the ship carries FUEL in cargo, the ship's current
  waypoint is used (cargo refuel fallback).

#### REFUEL task
`tickRefuel()` in `lib/automation/ship-state-machine/tasks/refuel.ts`:
1. Navigate to the refuel target using `decideRefuelStep` (not the shared route planner).
   Falls back to DRIFT mode if insufficient fuel for the current mode.
2. Attempts `fromCargo: true` refuel first (consume FUEL barrels in cargo).
3. Falls back to standard market refuel.
4. After successful refuel, if ship was in DRIFT, restores CRUISE flight mode.

---

### Flight mode ladder

| Mode | Fuel cost (per unit distance) | Speed multiplier | When selected |
|------|-------------------------------|------------------|---------------|
| BURN | `max(2, 2 × round(dist))` | 12.5 (2× faster than CRUISE) | If `burnModeEnabled` and fuel cost fraction is below threshold |
| CRUISE | `max(1, round(dist))` | 25 | Default for all tasks |
| STEALTH | same as CRUISE | 30 | Not used in automation |
| DRIFT | 1 (always) | 250 (10× slower than CRUISE) | Last resort: low fuel, unknown fuel sources, bootstrap mode |

**DRIFT is a significant performance penalty.** A 100-unit route takes ~35s in CRUISE but
~350s in DRIFT. The proactive refuel threshold (40%) and multi-hop route planner (tier 3b)
exist specifically to reduce incidence of unintentional DRIFT travel.

---

### Settings reference

| Setting | Default | Description |
|---------|---------|-------------|
| `maintenance.fuelLowThreshold` | `0.2` | Fuel fraction below which a REFUEL task preempts work |
| `maintenance.proactiveRefuelMinFuelPercent` | `0.4` | Fuel fraction below which proactive top-up fires at trade stops |
| `maintenance.conditionLowThreshold` | `0.5` | Component condition below which REPAIR is scheduled |
| `trading.minProfitMarginPercent` | `20` | Minimum net margin % for a route to be considered |
| `trading.supplementalCargoEnabled` | `true` | Fill spare cargo with same-route secondary goods |
| `trading.maxDetourRatio` | `0.25` | Max extra distance fraction allowed for a supplemental detour stop |
| `trading.circuitModeEnabled` | `false` | Enable multi-stop circuit trading for large ships |
| `trading.circuitModeCargoThreshold` | `60` | Min cargo capacity (units) required for circuit mode |
| `trading.burnModeEnabled` | `false` | Enable BURN flight mode for high-margin short routes |
| `trading.burnModeMaxFuelCostFraction` | `0.15` | BURN only used when BURN fuel cost < 15% of gross profit |
| `credits.tradeCreditFloor` | `10000` | Credits below which no new trade purchases are made |

---

### Key automation gotchas

1. **`proactiveRefuelMinFuelPercent` must be above `fuelLowThreshold`.** If proactive refueling
   never fires, ships routinely arrive at non-fuel waypoints below the 20% threshold, triggering
   maintenance preemption and DRIFT refuel tasks.

2. **`canShipCompleteRoundTrip` is evaluated at assignment time, not execution time.** By the
   time the ship executes the trade, fuel may be lower than when assigned. Proactive refueling
   at each trade stop compensates.

3. **DRIFT re-plan on fuel improvement.** `decideRouteStep` forces a re-plan when
   `ship.fuel.current > routeState.fuelAtPlanTime`. If a ship acquires fuel between ticks
   (e.g. via proactive refuel at a prior stop), a DRIFT route is discarded and replanned
   — potentially upgrading to CRUISE.

4. **`flightMode` on `TradeTaskMeta`.** Set to `"BURN"` when the route was scored in BURN
   mode, `"DRIFT"` for bootstrap credit-recovery mode, absent/undefined for normal CRUISE.
   Passed as `preferredFlightMode` into `executeTaskRouteStep` which hands it to the route
   planner. After DRIFT task completion, `tickTrade` restores CRUISE mode before returning
   `"complete"`.

5. **Snapshot confidence now decays over 2 hours** (changed from 30 minutes). Data aged
   0–2 hours participates in route ranking at linearly reduced weight. The hard exclusion
   gate (`MAX_SNAPSHOT_AGE_MS = 2 hours`) is now the meaningful cut-off.

6. **Route scoring is credits/second, not absolute profit.** `score = creditsPerSecond × confidence`.
   This prevents ships from being sent to distant markets when nearby routes yield comparable
   hourly income.

7. **Two fuel stops in route planner (tier 3b).** After the single-stop scan fails, the planner
   tries all pairs of fuel sources for a two-stop route. This allows CRUISE on legs so long
   that no single refuel stop bridges the gap.

8. **Do not call `cacheTag`/`cacheLife` from automation code.** These require a React `"use cache"`
   context. Use `getLive*` variants (e.g. `getLiveShipyard`) from automation paths.
