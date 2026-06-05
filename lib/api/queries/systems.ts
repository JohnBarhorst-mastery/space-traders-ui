import "server-only";

import { createApiClient } from "../client";
import type { components, operations } from "../types";
import {
  getCachedSystemWaypoints,
  setCachedSystemWaypoints,
} from "@/lib/db/waypoints";
import { getCachedSystem, setCachedSystem } from "@/lib/db/systems";
import { getServerResetDate } from "./server-status";

type Waypoint = components["schemas"]["Waypoint"];
type WaypointType = components["schemas"]["WaypointType"];
type WaypointTraitSymbol = components["schemas"]["WaypointTraitSymbol"];
type Meta = components["schemas"]["Meta"];
type System = components["schemas"]["System"];

export interface WaypointsPage {
  data: Waypoint[];
  meta: Meta;
}

export type GetSystemWaypointsOpts = {
  page?: number;
  limit?: number;
  type?: WaypointType;
  traits?: WaypointTraitSymbol | WaypointTraitSymbol[];
};

/** Max waypoints per API page (API hard cap is 20) */
const API_PAGE_LIMIT = 20;

/**
 * Fetch a single page of waypoints from the API (no caching).
 * Used internally by fetchAllSystemWaypoints.
 */
async function fetchWaypointsPage(
  token: string,
  systemSymbol: string,
  page: number
): Promise<WaypointsPage> {
  const client = createApiClient(token);

  const { data, error } = await client.GET(
    "/systems/{systemSymbol}/waypoints",
    {
      params: {
        path: { systemSymbol },
        query: {
          page,
          limit: API_PAGE_LIMIT,
        } as operations["get-system-waypoints"]["parameters"]["query"],
      },
    }
  );

  if (error) {
    throw new Error(
      `Failed to fetch waypoints for ${systemSymbol} (page ${page}): ${JSON.stringify(error)}`
    );
  }

  return { data: data.data, meta: data.meta };
}

/**
 * Fetch ALL waypoints for a system from the API, paginating until complete.
 *
 * The API hard-caps each page at 20 waypoints. This function loops through
 * all pages and returns the combined result. Results are written to SQLite
 * before returning so subsequent calls are served from cache.
 *
 * The completion marker is written by setCachedSystemWaypoints after all pages
 * are collected — this is what prevents partial-cache hits on future requests.
 */
async function fetchAllSystemWaypoints(
  token: string,
  systemSymbol: string
): Promise<Waypoint[]> {
  const all: Waypoint[] = [];
  let page = 1;

  while (true) {
    const { data, meta } = await fetchWaypointsPage(token, systemSymbol, page);
    all.push(...data);

    const fetched = (page - 1) * API_PAGE_LIMIT + data.length;
    if (fetched >= meta.total) break;

    page++;
  }

  // Persist to SQLite and write completion marker for subsequent requests
  setCachedSystemWaypoints(all);

  return all;
}

/**
 * Get waypoints for a star system.
 *
 * Cache strategy (SQLite-backed, server-reset-aware):
 *   1. Check server reset date — used as freshness boundary for all SQLite reads
 *   2. Check SQLite — return immediately if data is complete and from current cycle
 *   3. On miss: fetch ALL pages from the API, store in SQLite, return result
 *
 * The opts.type and opts.traits filters are applied in-memory after retrieval.
 * The full system is always cached regardless of filter — filtering is cheap
 * and caching per-filter combination would be wasteful.
 *
 * opts.page and opts.limit are kept for API compatibility with callers that
 * page through results, but are applied after the DB/API fetch.
 */
export async function getSystemWaypoints(
  token: string,
  systemSymbol: string,
  opts: GetSystemWaypointsOpts = {}
): Promise<WaypointsPage> {
  const { page = 1, limit, type, traits } = opts;

  // 1. Get reset date — used as freshness boundary
  const { resetDate } = await getServerResetDate();

  // 2. Try SQLite cache (checks completion marker + reset boundary)
  let allWaypoints = getCachedSystemWaypoints(systemSymbol, resetDate);

  // 3. Cache miss — fetch everything from the API
  if (allWaypoints === null) {
    allWaypoints = await fetchAllSystemWaypoints(token, systemSymbol);
  }

  // 4. Apply filters in-memory
  let filtered = allWaypoints;

  if (type) {
    filtered = filtered.filter((wp) => wp.type === type);
  }

  if (traits) {
    const traitList = Array.isArray(traits) ? traits : [traits];
    filtered = filtered.filter((wp) =>
      traitList.every((t) => wp.traits.some((wt) => wt.symbol === t))
    );
  }

  // 5. Apply pagination only when limit is explicitly provided.
  //    Callers that omit limit receive all matching waypoints.
  const paginated =
    limit !== undefined
      ? filtered.slice((page - 1) * limit, (page - 1) * limit + limit)
      : filtered;

  return {
    data: paginated,
    meta: {
      total: filtered.length,
      page,
      limit: limit ?? filtered.length,
    },
  };
}

/**
 * Get a single star system by symbol.
 *
 * Cache strategy (SQLite-backed, server-reset-aware):
 *   1. Check server reset date — used as freshness boundary
 *   2. Check SQLite — return immediately if fresh (from current reset cycle)
 *   3. On miss: fetch from API, store in SQLite, return result
 *
 * System data includes galactic x/y coordinates needed for warp distance
 * calculations in the routing engine.
 */
export async function getSystem(
  token: string,
  systemSymbol: string
): Promise<System> {
  // 1. Get reset date — used as freshness boundary
  const { resetDate } = await getServerResetDate();

  // 2. Try SQLite cache
  const cached = getCachedSystem(systemSymbol, resetDate);
  if (cached) return cached;

  // 3. Cache miss — fetch from API
  const client = createApiClient(token);
  const { data, error } = await client.GET("/systems/{systemSymbol}", {
    params: { path: { systemSymbol } },
  });

  if (error) {
    throw new Error(
      `Failed to fetch system ${systemSymbol}: ${JSON.stringify(error)}`
    );
  }

  const system = data.data;

  // 4. Persist to SQLite
  setCachedSystem(system);

  return system;
}
