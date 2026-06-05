import "server-only";

import { cacheLife, cacheTag } from "next/cache";
import { createApiClient } from "../client";

export interface ShipsPage {
  data: import("../types").components["schemas"]["Ship"][];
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
