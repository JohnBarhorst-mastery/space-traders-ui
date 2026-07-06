import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";

type Ship = import("../types").components["schemas"]["Ship"];

export interface ShipsPage {
  data: Ship[];
  meta: import("../types").components["schemas"]["Meta"];
}

/**
 * Fetch a page of the authenticated agent's ships.
 * Cached per (token, page, limit) tuple.
 * Tagged so mutations can immediately expire via updateTag('my-ships').
 */
export async function getMyShips(
  token: string,
  opts: { page?: number; limit?: number } = {}
): Promise<ShipsPage> {
  "use cache";
  cacheTag("my-ships");
  cacheLife("minutes");

  const { page = 1, limit = 20 } = opts;
  const client = createApiClient(token);

  const { data, error } = await client.GET("/my/ships", {
    params: { query: { page, limit } },
  });

  if (error) {
    throw new Error(`Failed to fetch ships: ${JSON.stringify(error)}`);
  }

  return { data: data.data, meta: data.meta };
}

/**
 * Fetch all ships across every page.
 *
 * Loops the /my/ships endpoint in 20-ship pages until meta.total is reached,
 * then returns the complete flat array. The result is cached as a single unit
 * (tagged "my-ships") so call sites don't need to manage pagination themselves.
 *
 * Use this everywhere a complete fleet view is needed (routing, probes, docked
 * ship detection, system overlays, etc.). Use getMyShips when you explicitly
 * need page-level meta (e.g. a paginated UI that controls the page itself).
 */
export async function getAllMyShips(token: string): Promise<Ship[]> {
  "use cache";
  cacheTag("my-ships");
  cacheLife("minutes");

  const LIMIT = 20;
  const client = createApiClient(token);
  let page = 1;
  const allShips: Ship[] = [];

  while (true) {
    const { data, error } = await client.GET("/my/ships", {
      params: { query: { page, limit: LIMIT } },
    });
    if (error) {
      throw new Error(`Failed to fetch ships (page ${page}): ${JSON.stringify(error)}`);
    }
    allShips.push(...data.data);
    if (allShips.length >= data.meta.total) break;
    page++;
  }

  return allShips;
}
