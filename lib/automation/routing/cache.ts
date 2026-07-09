import "server-only";

import type { Route, RouteRequest } from "./types";

/**
 * Cache key components — chosen so two requests that differ only in
 * irrelevant fields produce the same key and share a cached result.
 *
 * Order-sensitive: change the format only alongside a full cache purge.
 */
function requestKey(request: RouteRequest): string {
  const modeMask = [...request.ship.allowedModes].sort().join(",");
  return [
    request.graph.hash,
    request.ship.originSymbol,
    request.destinationSymbol,
    request.ship.fuelCurrent,
    request.ship.fuelCapacity,
    request.ship.engineSpeed,
    modeMask,
    request.driftPenaltyMultiplier ?? "",
    request.plausibleFuelCostMultiplier ?? "",
    request.allowZeroFuelDrift ? "1" : "0",
  ].join("|");
}

/**
 * Simple LRU cache. Uses `Map` insertion-order as the LRU signal — reading a
 * key deletes and re-inserts it to move it to the "most recent" slot.
 *
 * Not persisted across process restarts; that's fine — the planner is cheap
 * enough to recompute on cold start.
 */
class RouteCache {
  private store = new Map<string, Route>();

  constructor(private maxEntries: number) {}

  get(request: RouteRequest): Route | undefined {
    const key = requestKey(request);
    const hit = this.store.get(key);
    if (!hit) return undefined;
    // LRU touch — delete + re-insert to reset ordering.
    this.store.delete(key);
    this.store.set(key, hit);
    return hit;
  }

  set(request: RouteRequest, route: Route): void {
    const key = requestKey(request);
    // Re-insert to be the newest entry.
    this.store.delete(key);
    this.store.set(key, route);
    // Evict oldest when we exceed the size limit.
    while (this.store.size > this.maxEntries) {
      const firstKey = this.store.keys().next().value;
      if (!firstKey) break;
      this.store.delete(firstKey);
    }
  }

  setMaxEntries(max: number): void {
    this.maxEntries = Math.max(1, max);
    while (this.store.size > this.maxEntries) {
      const firstKey = this.store.keys().next().value;
      if (!firstKey) break;
      this.store.delete(firstKey);
    }
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}

// Singleton — shared across all planner calls. Survives HMR in dev via
// globalThis, matching the pattern used by other in-process caches
// (rate-limit queue, SQLite client).
declare global {
  // eslint-disable-next-line no-var
  var _unifiedRoutePlannerCache: RouteCache | undefined;
}

const DEFAULT_MAX_ENTRIES = 512;

export function getRouteCache(): RouteCache {
  if (!globalThis._unifiedRoutePlannerCache) {
    globalThis._unifiedRoutePlannerCache = new RouteCache(DEFAULT_MAX_ENTRIES);
  }
  return globalThis._unifiedRoutePlannerCache;
}

/** Test helper — resets the singleton so tests can start from a clean state. */
export function __resetRouteCacheForTests(): void {
  globalThis._unifiedRoutePlannerCache = new RouteCache(DEFAULT_MAX_ENTRIES);
}
