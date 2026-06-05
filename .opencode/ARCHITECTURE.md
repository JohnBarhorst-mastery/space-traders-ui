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

**All three routes build as `◐` Partial Prerender (PPR):**

```
◐ /                        dashboard (agent / contracts / fleet tabs)
◐ /ships/[shipSymbol]      ship detail + navigation controls
◐ /systems/[systemSymbol]  system map + waypoint browser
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
│   └── systems/[systemSymbol]/
│       ├── page.tsx                # ◐ PPR; SystemContent in <Suspense>
│       ├── loading.tsx
│       └── error.tsx
├── components/
│   ├── dashboard/                  # AgentPanel/Data/Skeleton, ContractsPanel/Data/List/Skeleton, FleetPanel/Data/Skeleton
│   ├── ships/                      # ShipDetail, NavControls, ETABanner, ShipDetailSkeleton
│   ├── systems/                    # SystemView, SystemMap, SystemMapClient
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
│   │       └── systems.ts          # getSystemWaypoints (SQLite-backed)
│   ├── dal.ts                      # React.cache wrappers; token resolution; server-only
│   ├── actions/
│   │   ├── contracts.ts            # acceptContract, fulfillContract, negotiateContract, loadMoreContracts
│   │   └── ships.ts                # orbitShip, dockShip, navigateShip, patchShipNav, refuelShip
│   ├── db/
│   │   ├── schema.ts               # Drizzle table definitions
│   │   ├── client.ts               # SQLite singleton (globalThis pattern)
│   │   └── waypoints.ts            # getCachedSystemWaypoints, setCachedSystemWaypoints
│   └── nav-estimates.ts            # pure client-safe travel time + fuel math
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

All query files are `server-only`. They contain the actual `openapi-fetch` calls and own the
caching configuration via Next.js 16's `'use cache'` directive.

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
| `getSystemWaypoints` | **SQLite 7-day TTL** | _(none)_ | — |
| `getShipCooldown` | **uncached** | _(none)_ | — |

`getSystemWaypoints` uses SQLite instead of `'use cache'` because waypoint data must survive
process restarts. `getShipCooldown` is uncached because it's real-time.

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

**`market_snapshots`** — Market price snapshots. **Stubbed — not yet implemented (P2).**
Schema is defined so the table exists when `waypoints` is first created.

```
id               INT  PRIMARY KEY AUTOINCREMENT
waypoint_symbol  TEXT NOT NULL (indexed)
snapshot_at      INT  NOT NULL (unix ms)
data             TEXT NOT NULL (full serialized Market JSON)
```

**`app_meta`** — Arbitrary key-value pairs (e.g. last known server reset timestamp).

```
key    TEXT PRIMARY KEY
value  TEXT NOT NULL
```

### Cache helpers — `lib/db/waypoints.ts`

```ts
// Returns Waypoint[] if cache is fresh, null on miss or TTL expiry
getCachedSystemWaypoints(systemSymbol: string, ttlMs?: number): Waypoint[] | null

// Upsert a batch — single prepared statement, onConflictDoUpdate
setCachedSystemWaypoints(waypoints: Waypoint[]): void
```

- Default TTL: **7 days** — aligns with the SpaceTraders weekly server reset cycle
- Upsert uses `onConflictDoUpdate` with `sql\`excluded.*\`` references (Drizzle pattern for
  SQLite upserts)

### Waypoints cache flow — `lib/api/queries/systems.ts`

```
1. getCachedSystemWaypoints(systemSymbol)
        ↓ fresh rows found?
   YES → return cached data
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
| Async RSCs (data fetching) | `AgentData`, `ContractsData`, `FleetData`, `ShipDetail`, `SystemView` |
| Skeleton fallbacks | `AgentPanelSkeleton`, `ContractsPanelSkeleton`, `ShipDetailSkeleton` |
| Client components | `NavControls`, `ContractsList`, `ETABanner`, `SystemMapClient` |
| Query functions | `getMyAgent`, `getMyShips`, `getSystemWaypoints` |
| Server Actions | `orbitShip`, `acceptContract`, `refuelShip` |
| Cache tags | `"my-agent"`, `"my-ships"`, `"my-contracts"` |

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

8. **`getSystemWaypoints` bypasses the rate-limit queue on cache hits.** It reads directly
   from SQLite and never calls `createApiClient` for cached systems. Only a cache miss
   triggers API calls (which do go through the queue).

9. **Symbols in URL params should be uppercased.** `app/systems/[systemSymbol]/page.tsx`
   calls `.toUpperCase()` on the symbol before passing it to the DAL, as URL params may
   arrive lowercase from links.
