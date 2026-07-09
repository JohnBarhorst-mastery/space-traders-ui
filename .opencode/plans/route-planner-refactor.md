# Route Planner Refactor

_Started: 2026-07-09 (follow-on to `stalled-ships-diagnosis.md`)_

## Context

The stall-diagnosis fix session (Fix 1 + Fix 2, `stalled-ships-diagnosis.md`)
resolved the ship-level route-replan loop and idle-tracking hygiene. On the
next dev-server restart, users saw the UI unresponsive for ~6 minutes.

**Root cause of the freeze:** post-rescue, ~10 trader ships all became idle
simultaneously. `assignTradeRoutes` iterates idle traders synchronously; for
each ship it runs `rankTradeRoutes`, which evaluates 28 × 28 = 784 buy/sell
pairs. Each `evaluateRoundTrip` calls `planRoute` up to 3 times, and
`planRoute` runs Dijkstra with `frontier.sort((a,b) => a.cost - b.cost)` on
every pop. Net workload for one tick after rescue: **~7,800 planner calls,
each running many O(n log n) sorts** — all synchronous, blocking the Node
event loop.

CPU-sample profile (PID 28010) confirmed the process was pinned at 97%
inside `Builtins_ArrayPrototypeSort → Builtins_SortCompareUserFn` for
several minutes before recovering on its own.

## Algorithm menu

Considered alternatives to plain Dijkstra:

| Algorithm | Best for | Verdict for us |
|---|---|---|
| **Dijkstra + sort-on-pop** (current) | Any weighted graph | Slow priority queue is a hot spot |
| **Dijkstra + binary heap** | Sparse graphs | Better constants; still no goal-direction |
| **A\*** with Euclidean-time heuristic | Point-to-point on graphs with coordinates | **Chosen** — 10–50× fewer node expansions |
| **Floyd-Warshall** | All-pairs on dense graphs | Excellent for `rankTradeRoutes` (deferred to L2 cache) |
| **Bidirectional / contraction hierarchies** | Millions of nodes | Overkill for 91 waypoints |
| **Two-tier (fuel-source meta-graph)** | Constrained resource problems | Elegant but complex — deferred |

We have (x, y) coordinates for every waypoint, which unlocks A*.
`h(v, dest) = euclideanDistance(v, dest) / max_speed_in_allowedModes` is
admissible (no route can beat straight-line at max mode speed).

## Three-layer cache architecture (planned)

The full plan splits caching into three layers:

- **Layer 1 — Universal** (persistence tier: reset_date-keyed): waypoint
  coordinates and pairwise Euclidean distances. Never changes within a
  reset. ~330 KB per system.
- **Layer 2 — Per (fuelCapacity, allowedModes) class** (persistence tier:
  `graph_hash`-keyed): precomputed all-pairs shortest-path structure per
  ship class. ~40 MB per `graph_hash`. Populated by background job when
  hash flips. Read as an O(1) SELECT + arithmetic.
- **Layer 3 — Runtime** (in-memory only): apply `engineSpeed` as a scalar
  to L2's path structure; per-tick approach queries via live A*.

Layers 1 and 2 are **deferred** until Slice 3 (A*) is proven insufficient.
Entry criteria: rank-storm total tick > 60s after A* is in.

## Stress-test attacks and defenses

Eight attacks levelled at the design; all defended:

1. **`engineSpeed` isn't a pure scalar with additive DRIFT penalty** —
   defended by switching to a multiplicative DRIFT penalty. Both DRIFT time
   and detour time then scale as 1/speed, preserving the choice ratio.
2. **`graph_hash` invalidates too aggressively** — accepted; full L2
   recompute takes ~1 s per class per graph change, run in background.
3. **Multi-system fleet** — `system` in L1 PK, per-system `graph_hash` in
   L2. No cross-contamination.
4. **Fuel-state dimension missing from L2** — L2 covers passes 2 & 3 of
   `evaluateRoundTrip` (both start at full tank when buy/sell sell fuel).
   Pass 1 (approach) always uses live A*.
5. **Unbounded L2 storage growth** — cleanup on write:
   `DELETE WHERE graph_hash NOT IN (current, previous)`.
6. **Background precompute starves the event loop** — mandatory
   `await new Promise(r => setImmediate(r))` between pathfinding calls in
   the warm job.
7. **A* heuristic isn't tight for fuel-poor states** — admissibility
   preserved, so answers are still optimal; efficiency degrades gracefully.
8. **Race on reset boundary** — reset detection via first API 4xx after
   transition; L1/L2 rows keyed by `reset_date` are harmlessly stale.

## Decisions

- **DRIFT penalty:** switch from `driftPenaltySeconds` (additive) to
  `driftPenaltyMultiplier` (multiplicative, default 10).
- **A* implementation:** hand-rolled, with a hand-rolled binary heap. No
  new dependencies. Dijkstra kept in the codebase as a fallback path.
- **First slice:** DRIFT migration → yielding (D) → A* + heap (C2). Defer
  caching (L1/L2) until we see if algorithm change alone is enough.

## Execution plan

### Slice 1 — DRIFT penalty migration

Prerequisite for A* being able to treat `engineSpeed` as a scalar for
future L2 caching.

- `lib/settings/sections/routing.ts` — rename field, update default
- `lib/automation/routing/dijkstra.ts` — change cost function
- Test fixtures: 5 files updated

### Slice 2 — Fix D (event-loop yield in rank loop)

- `lib/automation/fleet-orchestrator/trader-assignment.ts` — add
  `await new Promise(r => setImmediate(r))` between idle-trader iterations
- Audit `assignIdleShips`, `checkMaintenance`, `task-assigners.ts` for
  similar loops that need yields

### Slice 3 — A* + binary heap

New files:
- `lib/automation/routing/binary-heap.ts` — generic min-heap
- `lib/automation/routing/astar.ts` — A* with Euclidean-time heuristic
- `__tests__/lib/automation/routing/binary-heap.test.ts`
- `__tests__/lib/automation/routing/astar.test.ts`

Modified:
- `lib/automation/routing/planner.ts` — route through A* by default when
  graph has coordinates; Dijkstra reachable via internal flag as fallback

## Success criteria

1. `yarn test` passes (currently 259/259, expect ~275+ after new tests)
2. `yarn tsc --noEmit` clean
3. Manual smoke test after restart:
   - UI reachable within 2 seconds during automation
   - State-machine per-leg plan latency drops meaningfully
   - Rank storm on rescue: total tick time drops from ~6 min to under
     ~1 min AND event loop stays responsive throughout

## Progress log

- [x] Consolidated doc written
- [x] Slice 1: DRIFT penalty migration (additive `driftPenaltySeconds` →
      multiplicative `driftPenaltyMultiplier`, default 10). Migrated 5
      source files, 4 test fixtures, 2 UI files.
- [x] Slice 2: Event-loop yielding
      - `assignTradeRoutes` — `await setImmediate` between idle traders
        (converted the function to async; awaited by its callers)
      - `assignIdleShips` — `await setImmediate` between processed ships
      - `checkMaintenance` — `await setImmediate` between processed ships
- [x] Slice 3: Binary heap (`lib/automation/routing/binary-heap.ts`,
      generic `MinHeap<T>`, 9 unit tests including fuzz)
- [x] Slice 3: A* (`lib/automation/routing/astar.ts`, hand-rolled with
      Euclidean-time heuristic, `TRAVEL_MULTIPLIERS` exported from
      `nav-estimates.ts` for exact coefficients)
- [x] Slice 3: Dijkstra refactored to use `MinHeap` and shared
      `search-common.ts` primitives — replaces `frontier.sort()` on
      every pop, benefits both solvers
- [x] Slice 3: `planner.ts` dispatches to A* by default;
      `USE_DIJKSTRA_FALLBACK=1` env var reverts to Dijkstra
- [x] Full test run + type check — **284/284 pass** (up from 259;
      +25 new tests), `tsc --noEmit` clean
- [ ] Manual smoke test with running dev server

## Deferred work

L1 (universal distance matrix) and L2 (per-class all-pairs) caching. Will
only be scheduled if slices 2 + 3 don't meet success criteria (rank-storm
total tick > 60s or state-machine plan latency remains high).
